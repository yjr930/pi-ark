import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { MODEL_SPEED_WINDOW, ModelSpeedTracker } from "../apps/server/src/model-speed.ts";
import { defaultModelPresetSettings } from "../apps/server/src/model-presets.ts";
import type { AgentSnapshot } from "../apps/web/src/types.ts";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

function assistant(timestamp: number, output = 0, content: AssistantMessage["content"] = [], durationMs?: number): AssistantMessage {
  return {
    role: "assistant", api: "openai-completions", provider: "openai", model: "speed-fixture", content,
    usage: { input: 10, output, cacheRead: 0, cacheWrite: 0, totalTokens: 10 + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop", timestamp, ...(durationMs === undefined ? {} : { durationMs }),
  };
}

// Window: the tracker keeps the newest requests, and the displayed latency is their median.
{
  const tracker = new ModelSpeedTracker();
  for (let index = 1; index <= 7; index += 1) {
    const startedAt = 1000 * index;
    tracker.start(assistant(startedAt));
    tracker.update(assistant(startedAt, 0, [{ type: "text", text: "x" }]), true, startedAt + index * 10);
    tracker.update(assistant(startedAt, 0, [{ type: "text", text: "xy" }]), true, startedAt + index * 10 + 1000);
    tracker.finish(assistant(startedAt, 10, [{ type: "text", text: "xy" }], 1000), startedAt + index * 10 + 1000);
  }
  const view = tracker.view();
  assert.equal(view.requests, MODEL_SPEED_WINDOW, "the window keeps only the newest model requests");
  assert.equal(view.ttftMs, 50, "the shown latency is the median of the window");
  assert.equal(view.live, false);
  const totalTokens = MODEL_SPEED_WINDOW * 10;
  assert.equal(Math.round(view.tokensPerSecond!), Math.round(totalTokens / MODEL_SPEED_WINDOW), "the rate divides summed tokens by summed generation time");
  assert.equal(view.inputMs, 7 * 10 + 6 * 10 + 5 * 10 + 4 * 10 + 3 * 10 + 2 * 10 + 1 * 10, "every request adds its first-token wait to the input time");
  assert.equal(view.outputMs, 7 * 1000 - 280, "every request adds the rest of its duration to the output time");
}

// Streaming requests: latency appears with the first fragment and the rate uses estimated tokens.
{
  const tracker = new ModelSpeedTracker();
  tracker.start(assistant(5000));
  const partial = assistant(5000, 0, [{ type: "text", text: "abcdefgh" }]);
  tracker.update(partial, true, 5300);
  const view = tracker.view(5800);
  assert.equal(view.live, true, "the streaming request is measured");
  assert.equal(view.ttftMs, 300, "the first fragment ends the first-token wait");
  assert.equal(Math.round(view.tokensPerSecond!), Math.round(2 / 0.5), "the live rate uses estimated output tokens");
  assert.equal(view.inputMs, 300, "the running request counts the wait for its first token");
  assert.equal(view.outputMs, 500, "the running request counts the time after its first token");
}

// A request that never produced output still spent model time but adds no rate sample.
{
  const tracker = new ModelSpeedTracker();
  tracker.start(assistant(9000));
  tracker.finish(assistant(9000, 0), 9400);
  const view = tracker.view(10_000);
  assert.equal(view.requests, 0, "a request without output does not enter the rate window");
  assert.equal(view.ttftMs, undefined);
  assert.equal(view.tokensPerSecond, undefined);
  assert.equal(view.inputMs, 400, "a failed request still counts as input time");
  assert.equal(view.outputMs, 0, "a request without output adds no output time");
}

// SDK durations win over wall clock measurements when the finished message carries one.
{
  const tracker = new ModelSpeedTracker();
  tracker.start(assistant(20_000));
  tracker.update(assistant(20_000, 0, [{ type: "text", text: "x" }]), true, 20_100);
  tracker.finish(assistant(20_000, 5, [{ type: "text", text: "x" }], 250), 21_500);
  assert.equal(tracker.view(21_500).inputMs, 100, "the first-token wait is the input phase");
  assert.equal(tracker.view(21_500).outputMs, 150, "the rest of the message duration is the output phase");
}

const directory = await mkdtemp(join(tmpdir(), "pi-ark-model-speed-"));
const workspace = { id: "model-speed", name: "Model speed checks", path: join(directory, "workspace") };
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
process.env.PI_CODING_AGENT_DIR = process.env.PI_ARK_AGENT_DIR;
const { AgentService } = await import("../apps/server/src/agents.ts");
const { WorkspaceService } = await import("../apps/server/src/workspaces.ts");

const model: Model<"openai-completions"> = { provider: "openai", id: "speed-fixture", name: "Speed fixture", api: "openai-completions", baseUrl: "http://127.0.0.1:1", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 10000 };
const settings = { getSessionModelConfiguration: async () => ({ model, scopedModels: [] }), getModelContextWindow: () => model.contextWindow, resolveModel: async () => model, getModelPresets: async () => defaultModelPresetSettings() };
const agents = new AgentService(settings as never, new WorkspaceService([workspace]));
const internal = agents as unknown as { handles: Map<string, { session: AgentSession }> };

async function waitFor(predicate: () => boolean, description: string) {
  const deadline = Date.now() + 20000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error(`Timed out: ${description}`); await new Promise((resolve) => setTimeout(resolve, 10)); }
}

try {
  await mkdir(process.env.PI_ARK_AGENT_DIR!, { recursive: true });
  await mkdir(workspace.path, { recursive: true });
  await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [workspace] }));
  await writeFile(join(process.env.PI_ARK_AGENT_DIR!, "settings.json"), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }));
  await writeFile(join(process.env.PI_ARK_AGENT_DIR!, "models.json"), JSON.stringify({ providers: { openai: { baseUrl: model.baseUrl, api: model.api, apiKey: "local-fixture-key", models: [model] } } }));

  const created = await agents.create(workspace);
  const session = internal.handles.get(`${workspace.id}:${created.id}`)!.session;
  await session.modelRuntime.setRuntimeApiKey("openai", "local-fixture-key");
  const answerText = "The answer streams in pieces. ".repeat(40);
  session.agent.streamFunction = () => {
    const stream = createAssistantMessageEventStream();
    void (async () => {
      const output = assistant(Date.now(), 0);
      stream.push({ type: "start", partial: output });
      await new Promise((resolve) => setTimeout(resolve, 120));
      output.content = [{ type: "text", text: "" }];
      stream.push({ type: "text_start", contentIndex: 0, partial: output });
      for (let offset = 0; offset < answerText.length; offset += 40) {
        const delta = answerText.slice(offset, offset + 40);
        (output.content[0] as { text: string }).text += delta;
        stream.push({ type: "text_delta", contentIndex: 0, delta, partial: output });
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      stream.push({ type: "text_end", contentIndex: 0, content: answerText, partial: output });
      output.usage.output = 120;
      output.usage.totalTokens = output.usage.input + output.usage.output;
      stream.push({ type: "done", reason: "stop", message: output });
      stream.end();
    })().catch((error) => {
      const failed = assistant(Date.now());
      failed.stopReason = "error";
      failed.errorMessage = String(error);
      stream.push({ type: "error", reason: "error", error: failed });
      stream.end();
    });
    return stream;
  };

  const messages: Array<Record<string, any>> = [];
  const socket = { readyState: 1, OPEN: 1, send: (payload: string) => messages.push(JSON.parse(payload)) };
  await agents.connect(workspace, created.id, socket as never, { stream: "2" });
  await agents.prompt(workspace, created.id, "Stream the fixture response.");
  await waitFor(() => messages.some((item) => item.type === "agent-event" && item.event?.type === "agent_settled"), "the fixture run settled");
  await waitFor(() => {
    const finished = messages.filter((item) => item.type === "snapshot").at(-1)?.session?.modelSpeed;
    return finished ? finished.live === false && finished.requests === 1 : false;
  }, "the finished model speed snapshot arrives");

  const live = messages.find((item) => item.type === "model-speed");
  assert.ok(live, "a live model speed update reaches the client while the response streams");
  assert.equal(live.modelSpeed.live, true, "the live update marks the streaming measurement");
  assert.equal(live.modelSpeed.ttftMs >= 100, true, `the live update waits for the first fragment (${live.modelSpeed.ttftMs} ms)`);
  assert.equal(live.modelSpeed.tokensPerSecond > 0, true, "the live update reports a rate");
  assert.equal(live.modelSpeed.inputMs >= 100, true, "the live update reports the first-token wait so far");
  assert.equal(live.modelSpeed.outputMs >= 0, true, "the live update keeps the phases apart");

  const snapshots = messages.filter((item) => item.type === "snapshot").map((item) => item.session as AgentSnapshot);
  const final = snapshots.at(-1)!.modelSpeed!;
  assert.equal(final.live, false, "the finished snapshot stops the live measurement");
  assert.equal(final.requests, 1, "the finished request enters the window");
  assert.equal(final.ttftMs! >= 100, true, `the first-token wait includes the fixture delay (${final.ttftMs} ms)`);
  assert.equal(final.inputMs >= 100, true, "the finished request adds its first-token wait to the input time");
  assert.equal(final.outputMs > 0, true, "the finished request adds its generation time to the output time");
  assert.equal(final.tokensPerSecond! > 0, true, "the finished rate stays positive");

  console.log("model speed checks passed");
} finally {
  await agents.dispose().catch(() => undefined);
  await cleanupTmpDirectory(directory);
}
