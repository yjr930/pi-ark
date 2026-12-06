import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { SubagentConfiguration } from "../apps/server/src/subagents.ts";
import type { SubagentRun } from "../apps/server/src/subagent-types.ts";
import { defaultModelPresetSettings } from "../apps/server/src/model-presets.ts";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-subagent-message-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
process.env.PI_CODING_AGENT_DIR = process.env.PI_ARK_AGENT_DIR;
const workspace = { id: "subagent-message", name: "Subagent message checks", path: join(directory, "workspace") };
const { AgentService } = await import("../apps/server/src/agents.ts");
const { WorkspaceService } = await import("../apps/server/src/workspaces.ts");
const { buildSessionDisplayMessages } = await import("../apps/server/src/session-display.ts");
const model: Model<"openai-completions"> = { provider: "openai", id: "subagent-message-fixture", name: "Subagent message fixture", api: "openai-completions", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 10000 };
const usage = { input: 9, output: 4, cacheRead: 1, cacheWrite: 0, totalTokens: 14, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const presets = defaultModelPresetSettings();
const taskInput = (title: string) => ({ title, task: `Report the status for ${title}.`, expectedResult: `A short report for ${title}.`, tier: "inherit" });
function messageText(message: { content: unknown }): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content.filter((block: any) => block?.type === "text").map((block: any) => String(block.text ?? "")).join("");
}
async function waitFor(predicate: () => boolean, description: string) {
  const deadline = Date.now() + 15000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const settings = {
  getSessionModelConfiguration: async () => ({ model, scopedModels: [] }),
  getModelContextWindow: () => model.contextWindow,
  resolveModel: async () => model,
  getModelPresets: async () => presets,
  resolveModelTier: async ({ presetId, tierName, parentModel, parentThinkingLevel }: { presetId?: string; tierName?: string; parentModel: Model<"openai-completions">; parentThinkingLevel: string }) => {
    const preset = presets.presets.find((candidate) => candidate.id === presetId) || presets.presets.find((candidate) => candidate.id === presets.defaultPresetId)!;
    const tier = preset.tiers.find((candidate) => candidate.name === tierName);
    if (!tier) throw new Error(`Unknown model tier. Use one of: ${preset.tiers.map((candidate) => candidate.name).join(", ")}`);
    return { preset, tier, model: tier.model ? model : parentModel, thinkingLevel: tier.thinkingLevel || parentThinkingLevel };
  },
};
const registry = new WorkspaceService([workspace]);
const agents = new AgentService(settings as never, registry);
const internal = agents as unknown as { handles: Map<string, { session: AgentSession }>; getOrOpen(workspace: typeof workspace, sessionId: string): Promise<{ session: AgentSession }> };
const session = (id: string) => internal.handles.get(`${workspace.id}:${id}`)!.session;
const configuration: SubagentConfiguration = { model, thinkingLevel: "off", tools: ["read", "read_pi_ark_link"], systemPromptAppend: "Shared subagent message fixture instructions" };
const gates = new Map<string, () => void>();
const turns = new Map<string, number>();
const prompts = new Map<string, string[]>();
let created = 0;
const runtimeFactory = agents.subagents as unknown as { createSession(workspace: typeof workspace, manager: SessionManager, config: SubagentConfiguration): Promise<AgentSession> };
const createSession = runtimeFactory.createSession.bind(runtimeFactory);
async function prepareChild(child: AgentSession) {
  await child.modelRuntime.setRuntimeApiKey("openai", "local-fixture-key");
  child.agent.streamFunction = (_model, context, options) => {
    const stream = createAssistantMessageEventStream();
    void (async () => {
      const title = child.sessionName!;
      const last = context.messages.at(-1);
      prompts.set(title, [...(prompts.get(title) ?? []), last ? messageText(last) : ""]);
      turns.set(title, (turns.get(title) ?? 0) + 1);
      // Every child turn is gated, so the check decides when a round ends.
      await new Promise<void>((resolve) => {
        const done = () => { options?.signal?.removeEventListener("abort", done); gates.delete(title); resolve(); };
        gates.set(title, done);
        options?.signal?.addEventListener("abort", done, { once: true });
        if (options?.signal?.aborted) done();
      });
      const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [{ type: "text", text: `Result for ${title}` }], usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now() };
      if (options?.signal?.aborted) {
        message.stopReason = "aborted";
        message.errorMessage = "Fixture aborted";
        stream.push({ type: "error", reason: "aborted", error: message });
      } else stream.push({ type: "done", reason: "stop", message });
      stream.end();
    })().catch((error) => {
      const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], usage: structuredClone(usage), stopReason: "error", errorMessage: String(error), timestamp: Date.now() };
      stream.push({ type: "error", reason: "error", error: message }); stream.end();
    });
    return stream;
  };
}
runtimeFactory.createSession = async (target, manager, config) => {
  const child = await createSession(target, manager, config);
  created += 1;
  await prepareChild(child);
  return child;
};
function releaseAll() { for (const release of [...gates.values()]) release(); }
function runFor(parentId: string, callId: string): SubagentRun { return agents.subagents.store.state(workspace, parentId).runs.find((run) => run.toolCallId === callId)!; }
/** Releases child turns until every task of the run reached a terminal state. */
async function finishRun(callId: string): Promise<SubagentRun> {
  const deadline = Date.now() + 20000;
  while (true) {
    releaseAll();
    const run = runFor(parentId, callId);
    if (run && run.tasks.every((task) => task.state !== "queued" && task.state !== "running")) return run;
    if (Date.now() > deadline) throw new Error(`Timed out: run ${callId} did not finish`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
const payload = (result: { content: Array<{ type: string; text?: string }> }) => JSON.parse(result.content[0].type === "text" ? result.content[0].text || "{}" : "{}");
let parentId = "";

try {
  await mkdir(process.env.PI_ARK_AGENT_DIR!, { recursive: true }); await mkdir(workspace.path);
  await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [workspace], preferences: { agent: { tools: ["read"], systemPrompt: { append: configuration.systemPromptAppend } } } }));
  await writeFile(join(process.env.PI_ARK_AGENT_DIR!, "settings.json"), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }));
  await writeFile(join(process.env.PI_ARK_AGENT_DIR!, "models.json"), JSON.stringify({ providers: { openai: { baseUrl: model.baseUrl, api: model.api, apiKey: "local-fixture-key", models: [model] } } }));
  const parent = await agents.create(workspace);
  parentId = parent.id;
  const parentSession = session(parent.id);
  parentSession.sessionManager.appendMessage({ role: "user", content: "Parent request: coordinate the delegated work.", timestamp: Date.now() });
  const messageTool = parentSession.agent.state.tools.find((tool) => tool.name === "subagent_message")!;
  assert.ok(messageTool, "the parent Session offers the subagent_message tool");

  // steer mode: the text waits in the child steering queue and the delegation keeps its one run record.
  const steerOperation = agents.subagents.run(workspace, parentSession, configuration, "steer-run", [taskInput("steer-child")]);
  await waitFor(() => gates.has("steer-child"), "the steered child is running");
  const steerRun = runFor(parent.id, "steer-run");
  const steerChildId = steerRun.tasks[0].sessionId;
  const runsBeforeSteer = agents.subagents.store.state(workspace, parent.id).runs.length;
  const createdBeforeSteer = created;
  const steerText = "Add the release date to the report.";
  const steerResult = await messageTool.execute("message-steer", { message: steerText, sessionIds: [steerChildId] });
  assert.deepEqual(payload(steerResult).results, [{ sessionId: steerChildId, status: "queued" }]);
  assert.equal(steerResult.isError, false);
  assert.equal(session(steerChildId).getSteeringMessages().includes(steerText), true, "the text waits as a steering message of the child");
  assert.equal(runFor(parent.id, "steer-run").tasks[0].state, "running", "the steered child keeps running");
  assert.equal(agents.subagents.store.state(workspace, parent.id).runs.length, runsBeforeSteer, "steering adds no delegation run");
  assert.equal(created, createdBeforeSteer, "steering opens no child Session");
  const steerFinished = await finishRun("steer-run");
  assert.equal(steerFinished.tasks[0].state, "completed");
  assert.equal(turns.get("steer-child")! >= 2, true, "the child read the steering message in a later turn");
  assert.equal(prompts.get("steer-child")!.some((prompt) => prompt.includes(steerText)), true, "the steering text reached the child context");
  assert.equal(buildSessionDisplayMessages(session(steerChildId).sessionManager).some((message) => message.role === "user" && messageText(message).includes(steerText)), true, "the child transcript contains the steering message");
  assert.equal((await steerOperation).status, "settled");

  // interrupt mode: the current round is aborted and the same task continues with an update prompt.
  const interruptOperation = agents.subagents.run(workspace, parentSession, configuration, "interrupt-run", [taskInput("interrupt-child")]);
  await waitFor(() => gates.has("interrupt-child"), "the interrupted child is running");
  const interruptRun = runFor(parent.id, "interrupt-run");
  const interruptChildId = interruptRun.tasks[0].sessionId;
  const runsBeforeInterrupt = agents.subagents.store.state(workspace, parent.id).runs.length;
  const createdBeforeInterrupt = created;
  const interruptText = "Use the finance report instead of the draft.";
  const interruptResult = await messageTool.execute("message-interrupt", { message: interruptText, sessionIds: [interruptChildId], mode: "interrupt" });
  assert.deepEqual(payload(interruptResult).results, [{ sessionId: interruptChildId, status: "interrupted" }]);
  assert.equal(interruptResult.isError, false);
  await waitFor(() => (turns.get("interrupt-child") ?? 0) >= 2 && gates.has("interrupt-child"), "the child restarted with the update prompt");
  const updatePrompt = prompts.get("interrupt-child")!.find((prompt) => prompt.startsWith("[Delegated task update]"));
  assert.ok(updatePrompt, "the child received a delegated task update prompt");
  assert.equal(updatePrompt!.includes(interruptText), true);
  assert.match(updatePrompt!, /Report the status for interrupt-child/);
  assert.equal(buildSessionDisplayMessages(session(interruptChildId).sessionManager).filter((message) => message.role === "assistant" && message.stopReason === "aborted").length, 1, "the interrupted round is aborted");
  const interruptedTask = runFor(parent.id, "interrupt-run").tasks.find((task) => task.sessionId === interruptChildId)!;
  assert.equal(runFor(parent.id, "interrupt-run").tasks.length, 1, "the interrupt keeps one task record");
  assert.equal(interruptedTask.sessionId, interruptChildId, "the interrupt keeps the child Session");
  assert.equal(interruptedTask.state, "running", "the interrupted task returns to running");
  assert.equal(agents.subagents.store.state(workspace, parent.id).runs.length, runsBeforeInterrupt, "the interrupt adds no delegation run");
  assert.equal(created, createdBeforeInterrupt, "the interrupt opens no child Session");
  const interruptFinished = await finishRun("interrupt-run");
  assert.equal(interruptFinished.tasks[0].state, "completed");
  assert.equal(interruptFinished.tasks[0].sessionId, interruptChildId);
  assert.equal((await interruptOperation).status, "settled");

  // Rejections: queued, unknown and finished targets answer with a reason.
  const queuedOperation = agents.subagents.run(workspace, parentSession, configuration, "queued-run", Array.from({ length: 5 }, (_, index) => taskInput(`queued-child-${index}`)));
  await waitFor(() => gates.size === 4 && runFor(parent.id, "queued-run").tasks.some((task) => task.state === "queued"), "four running tasks and one queued task");
  const queuedRun = runFor(parent.id, "queued-run");
  const queuedTarget = queuedRun.tasks.find((task) => task.state === "queued")!;
  const queuedRejection = await messageTool.execute("message-queued", { message: "Start with the summary.", sessionIds: [queuedTarget.sessionId] });
  assert.deepEqual(payload(queuedRejection).results, [{ sessionId: queuedTarget.sessionId, status: "rejected", reason: "queued" }]);
  assert.equal(queuedRejection.isError, true);
  assert.equal(queuedRun.tasks.find((task) => task.sessionId === queuedTarget.sessionId)!.state, "queued", "the rejected queued target stays queued");
  const unknownRejection = await messageTool.execute("message-unknown", { message: "Where are you?", sessionIds: ["unknown-child"] });
  assert.deepEqual(payload(unknownRejection).results, [{ sessionId: "unknown-child", status: "rejected", reason: "unknown" }]);
  assert.equal(unknownRejection.isError, true);
  const finishedRejection = await messageTool.execute("message-finished", { message: "Anything else?", sessionIds: [steerChildId] });
  assert.deepEqual(payload(finishedRejection).results, [{ sessionId: steerChildId, status: "rejected", reason: "finished" }]);
  assert.equal(finishedRejection.isError, true);
  const allRejected = await messageTool.execute("message-all-rejected", { message: "Nobody takes this.", sessionIds: [queuedTarget.sessionId, "unknown-child"] });
  assert.equal(payload(allRejected).results.every((result: any) => result.status === "rejected"), true);
  assert.equal(allRejected.isError, true, "every rejected target makes the tool result an error");
  const runningTarget = runFor(parent.id, "queued-run").tasks.find((task) => task.state === "running")!;
  const mixedText = "Send this to the running child only.";
  const mixed = await messageTool.execute("message-mixed", { message: mixedText, sessionIds: [runningTarget.sessionId, steerChildId] });
  const mixedResults = payload(mixed).results;
  assert.deepEqual(mixedResults[0], { sessionId: runningTarget.sessionId, status: "queued" });
  assert.deepEqual(mixedResults[1], { sessionId: steerChildId, status: "rejected", reason: "finished" });
  assert.equal(mixed.isError, false, "one accepted target keeps the tool result successful");
  releaseAll();
  const queuedFinished = await finishRun("queued-run");
  assert.equal(queuedFinished.tasks.every((task) => task.state === "completed"), true, JSON.stringify(queuedFinished.tasks.map((task) => ({ state: task.state, error: task.error }))));
  assert.equal(buildSessionDisplayMessages(session(runningTarget.sessionId).sessionManager).some((message) => message.role === "user" && messageText(message).includes(mixedText)), true, "the mixed message reached its running target");
  assert.equal((await queuedOperation).status, "settled");
  console.log("subagent message checks passed");
} finally { releaseAll(); await agents.dispose(); await cleanupTmpDirectory(directory); }
