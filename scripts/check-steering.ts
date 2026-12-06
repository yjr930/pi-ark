import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage, type ContentBlock, type Model } from "@earendil-works/pi-ai";
import { buildConversationSegments } from "../apps/web/src/conversation.ts";
import { STEERING_MESSAGE_TYPE } from "../apps/server/src/session-display.ts";
import { defaultModelPresetSettings } from "../apps/server/src/model-presets.ts";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-steering-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
process.env.PI_CODING_AGENT_DIR = process.env.PI_ARK_AGENT_DIR;
const workspace = { id: "steering-check", name: "Steering checks", path: join(directory, "workspace") };
const { AgentService, buildSessionDisplayMessages } = await import("../apps/server/src/agents.ts");
const { WorkspaceService } = await import("../apps/server/src/workspaces.ts");
const model: Model<"openai-completions"> = { provider: "openai", id: "steering-fixture", name: "Steering fixture", api: "openai-completions", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 10000 };
const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const settings = { getSessionModelConfiguration: async () => ({ model, scopedModels: [] }), getModelContextWindow: () => model.contextWindow, resolveModel: async () => model, getModelPresets: async () => defaultModelPresetSettings() };
const agents = new AgentService(settings as never, new WorkspaceService([workspace]));
const internal = agents as unknown as { handles: Map<string, { session: AgentSession; queue: Array<{ id: string; mode: string; text: string }> }> };

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.filter((block): block is ContentBlock => Boolean(block) && typeof block === "object" && "type" in block && block.type === "text" && "text" in block).map((block) => block.text || "").join("") : "";
}

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 15000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

await mkdir(process.env.PI_ARK_AGENT_DIR!, { recursive: true });
await mkdir(workspace.path);
await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [workspace] }));
await writeFile(join(process.env.PI_ARK_AGENT_DIR!, "settings.json"), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }));

const opened = await agents.create(workspace);
const handle = internal.handles.get(`${workspace.id}:${opened.id}`)!;
const session = handle.session;
await session.modelRuntime.setRuntimeApiKey("openai", "local-fixture-key");
session.agent.streamFunction = () => {
  const stream = createAssistantMessageEventStream();
  void (async () => {
    const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now() };
    const last = session.messages.at(-1);
    if (last?.role === "user" && messageText(last.content).includes("Start the run")) {
      message.content = [{ type: "toolCall", id: "steering-sleep", name: "bash", arguments: { command: "sleep 0.8" } }];
      message.stopReason = "toolUse";
    } else {
      message.content = [{ type: "text", text: "Finished after steering." }];
    }
    stream.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
    stream.end();
  })().catch((error) => {
    const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], usage: structuredClone(usage), stopReason: "error", errorMessage: String(error), timestamp: Date.now() };
    stream.push({ type: "error", reason: "error", error: message });
    stream.end();
  });
  return stream;
};

try {
  void agents.prompt(workspace, opened.id, "Start the run.").catch((error) => { console.error(error); process.exit(1); });
  await waitFor(() => session.isStreaming, "initial run started");
  void agents.prompt(workspace, opened.id, "Steer this run.").catch((error) => { console.error(error); process.exit(1); });
  await waitFor(() => handle.queue.length === 1, "follow-up queued");
  await agents.updateQueue(workspace, opened.id, handle.queue[0].id, { mode: "steering" });
  await waitFor(() => session.getSteeringMessages().includes("Steer this run."), "steering queued");
  await session.waitForIdle();

  const display = buildSessionDisplayMessages(session.sessionManager);
  const steeringMessage = display.find((message) => message.role === "user" && messageText(message.content).includes("Steer this run."));
  assert.ok(steeringMessage);
  assert.equal(steeringMessage.steering, true);
  const marker = session.sessionManager.getBranch().find((entry) => entry.type === "custom" && entry.customType === STEERING_MESSAGE_TYPE);
  assert.equal(marker?.type === "custom" && marker.data && typeof marker.data === "object" && marker.data.entryId, steeringMessage.entryId);
  const segments = buildConversationSegments(display, false);
  assert.equal(segments.some((segment) => segment.type === "warning"), false);
  assert.equal(segments.some((segment) => segment.type === "collapsed" && segment.messages.some((message) => message.steering === true)), true);

  const payloads: Array<{ type: string; session?: { activity?: { kind?: string; status?: string } } }> = [];
  const socket = { readyState: 1, OPEN: 1, send: (payload: string) => payloads.push(JSON.parse(payload)) };
  const disconnect = await agents.connect(workspace, opened.id, socket as never);
  await agents.reloadSessionResources(workspace, opened.id);
  const snapshots = payloads.filter((payload) => payload.type === "snapshot");
  assert.equal(snapshots.some((payload) => payload.session?.activity?.kind === "reload" && payload.session.activity.status === "running"), true);
  await waitFor(() => payloads.some((payload) => payload.type === "snapshot" && payload.session?.activity?.status === "done"), "reload completion snapshot");
  const completed = payloads.filter((payload) => payload.type === "snapshot").at(-1);
  assert.equal(completed?.session?.activity?.kind, "reload");
  assert.equal(completed?.session?.activity?.status, "done");
  disconnect();
  console.log("Steering delivery, conversation segmentation, and reload activity checks passed");
} finally {
  await agents.dispose();
  await cleanupTmpDirectory(directory);
}
