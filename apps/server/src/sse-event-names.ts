const normalizedEventNames = new Set([
  "message_start",
  "message_delta",
  "message_stop",
  "content_block_start",
  "content_block_delta",
  "content_block_stop",
  "ping",
  "error",
]);

const installMarker = Symbol.for("pi-ark.sse-event-name-normalization");
const lineBreak = /\r\n|\n|\r/;

export function normalizeSseResponse(response: Response): Response {
  if (response.bodyUsed || !response.body) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) return response;
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "content-encoding", "transfer-encoding"]) headers.delete(name);
  return new Response(normalizeSseStream(response.body), { status: response.status, statusText: response.statusText, headers });
}

export function installSseEventNameNormalization(): void {
  const scope = globalThis as unknown as Record<symbol, boolean | undefined>;
  if (scope[installMarker]) return;
  scope[installMarker] = true;
  const original = globalThis.fetch;
  Object.assign(globalThis, {
    fetch: (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => original(input, init).then(normalizeSseResponse),
  });
}

function normalizeSseStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";

  const drain = (): string => {
    let output = "";
    for (;;) {
      const separator = findBlockSeparator(buffer);
      if (!separator) return output;
      const block = buffer.slice(0, separator.index);
      output += normalizeBlock(block) + buffer.slice(separator.index, separator.index + separator.length);
      buffer = buffer.slice(separator.index + separator.length);
    }
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          const tail = buffer + decoder.decode();
          buffer = "";
          if (tail) controller.enqueue(encoder.encode(tail));
          controller.close();
          return;
        }
        buffer += decoder.decode(value, { stream: true });
        const output = drain();
        if (output) {
          controller.enqueue(encoder.encode(output));
          return;
        }
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

// A blank line is two consecutive line terminators; servers mix LF, CRLF and CR inside one stream.
function findBlockSeparator(text: string): { index: number; length: number } | undefined {
  let position = 0;
  while (position < text.length) {
    const first = lineTerminatorLength(text, position);
    if (!first) {
      position += 1;
      continue;
    }
    const second = lineTerminatorLength(text, position + first);
    if (second) return { index: position, length: first + second };
    position += first;
  }
  return undefined;
}

function lineTerminatorLength(text: string, position: number): number {
  if (text[position] === "\r") return text[position + 1] === "\n" ? 2 : 1;
  if (text[position] === "\n") return 1;
  return 0;
}

function normalizeBlock(block: string): string {
  // A leading blank line belongs to the previous separator when the two frame boundaries share a terminator.
  const leading = /^[\r\n]+/.exec(block)?.[0] ?? "";
  const content = block.slice(leading.length);
  if (!content) return block;
  const lines = content.split(lineBreak);
  if (lines.some((line) => line.startsWith("event:"))) return block;
  const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
  if (!data) return block;
  let type: unknown;
  try {
    const parsed: unknown = JSON.parse(data);
    type = typeof parsed === "object" && parsed !== null ? (parsed as { type?: unknown }).type : undefined;
  } catch {
    return block;
  }
  if (typeof type !== "string" || !normalizedEventNames.has(type)) return block;
  return `${leading}event: ${type}\n${content}`;
}
