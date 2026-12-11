import assert from "node:assert/strict";
import { installSseEventNameNormalization, normalizeSseResponse } from "../apps/server/src/sse-event-names.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function eventStream(chunks: string[], contentType = "text/event-stream; charset=utf-8"): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), {
    status: 200,
    statusText: "OK",
    headers: { "content-type": contentType, "content-length": "4096", "content-encoding": "gzip", "transfer-encoding": "chunked", "x-relay": "right-code" },
  });
}

const read = async (response: Response): Promise<string> => decoder.decode(await new Response(response.body).arrayBuffer());

const errorFrame = `data: {"type":"error","error":{"type":"upstream_error","message":"Upstream access forbidden, please contact administrator"}}\n\n`;
const errorBody = await read(normalizeSseResponse(eventStream([errorFrame])));
assert.equal(errorBody, `event: error\n${errorFrame}`, "a data-only error frame gets the error event name");
assert.equal(errorBody.includes(`data: {"type":"error","error":{"type":"upstream_error","message":"Upstream access forbidden, please contact administrator"}}`), true, "the error payload stays intact");

const stopFrame = `data: {"type":"message_stop"}\r\n\r\n`;
assert.equal(await read(normalizeSseResponse(eventStream([stopFrame]))), `event: message_stop\n${stopFrame}`, "a data-only message_stop frame gets the message_stop event name with CRLF endings kept");

const wrappedData = `data: {"type":\ndata: "message_delta",\ndata: "delta":{"stop_reason":null}}\r\n\r\n`;
assert.equal(await read(normalizeSseResponse(eventStream([wrappedData]))), `event: message_delta\n${wrappedData}`, "multi-line data fields are joined before parsing");

const namedFrame = `event: content_block_delta\ndata: {"type":"content_block_delta","index":0}\n\n`;
assert.equal(await read(normalizeSseResponse(eventStream([namedFrame]))), namedFrame, "a frame that already carries an event name is unchanged");

const openAiFrame = `data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n`;
const unknownTypeFrame = `data: {"type":"future_event","payload":1}\n\n`;
const commentFrame = `: keep-alive\n\n`;
const mixed = openAiFrame + commentFrame + unknownTypeFrame + errorFrame;
assert.equal(await read(normalizeSseResponse(eventStream([mixed]))), openAiFrame + commentFrame + unknownTypeFrame + `event: error\n` + errorFrame, "frames without a normalized type stay byte-identical");

const splitChunks = ['data: {"type":"err', 'or","error":{"message":"split frame"}}', "\r\n\r", "\n"];
const splitExpected = `event: error\ndata: {"type":"error","error":{"message":"split frame"}}\r\n\r\n`;
assert.equal(await read(normalizeSseResponse(eventStream(splitChunks))), splitExpected, "a frame and its separator split across chunks is normalized");

const trailing = `data: {"type":"message_stop"}`;
assert.equal(await read(normalizeSseResponse(eventStream([trailing]))), trailing, "a trailing partial block is flushed unchanged");

const jsonResponse = new Response(JSON.stringify({ type: "error" }), { status: 500, statusText: "Server Error", headers: { "content-type": "application/json" } });
assert.equal(normalizeSseResponse(jsonResponse), jsonResponse, "a non-SSE response passes through untouched");
assert.equal(await jsonResponse.text(), `{"type":"error"}`);

const normalized = normalizeSseResponse(eventStream([errorFrame]));
assert.equal(normalized.status, 200);
assert.equal(normalized.statusText, "OK");
assert.equal(normalized.headers.get("x-relay"), "right-code", "other headers are copied");
for (const name of ["content-length", "content-encoding", "transfer-encoding"]) {
  assert.equal(normalized.headers.get(name), null, `${name} is dropped because the body length changes`);
}

let sourceCancelled = false;
const source = new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(encoder.encode(errorFrame));
  },
  cancel() {
    sourceCancelled = true;
  },
});
const cancelReader = normalizeSseResponse(new Response(source, { headers: { "content-type": "text/event-stream" } })).body!.getReader();
await cancelReader.read();
await cancelReader.cancel("consumer stopped");
assert.equal(sourceCancelled, true, "cancelling the consumer cancels the source reader");

const realFetch = globalThis.fetch;
const ssePayload = `data: {"type":"error","error":{"type":"upstream_error","message":"install path"}}\n\n`;
let calls = 0;
const stubFetch = async (input: string | URL | Request): Promise<Response> => {
  calls += 1;
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return url.endsWith("/models") ? new Response(`{"ok":true}`, { headers: { "content-type": "application/json" } }) : eventStream([ssePayload]);
};
globalThis.fetch = stubFetch;

installSseEventNameNormalization();
const installed = globalThis.fetch;
installSseEventNameNormalization();
assert.equal(globalThis.fetch, installed, "a second install keeps the first wrapper");

const installedResponse = await installed("https://relay.invalid/v1/messages");
assert.equal(installedResponse.headers.has("content-length"), false, "the installed wrapper normalizes live responses");
assert.equal(await installedResponse.text(), `event: error\n${ssePayload}`, "the wrapped fetch adds the missing event name once");

const passthroughResponse = await installed("https://relay.invalid/v1/models");
assert.equal(await passthroughResponse.text(), `{"ok":true}`, "the installed wrapper leaves non-SSE responses untouched");
assert.equal(calls, 2);

globalThis.fetch = realFetch;
installSseEventNameNormalization();
assert.equal(globalThis.fetch, realFetch, "the install marker keeps a later call from wrapping fetch again");

console.log("sse event name normalization ok");
