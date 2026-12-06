import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { SubagentConfiguration } from "../apps/server/src/subagents.ts";
import type { SubagentRun } from "../apps/server/src/subagent-types.ts";
import type { ModelPresetSettings } from "../apps/server/src/model-presets.ts";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-subagents-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
process.env.PI_CODING_AGENT_DIR = process.env.PI_ARK_AGENT_DIR;
const workspace = { id: "subagents", name: "Subagent checks", path: join(directory, "workspace") };
const { AgentService } = await import("../apps/server/src/agents.ts");
const { WorkspaceService } = await import("../apps/server/src/workspaces.ts");
const { SubagentStore } = await import("../apps/server/src/subagent-store.ts");
const { SessionReader } = await import("../apps/server/src/session-reader.ts");
const { buildSessionDisplayMessages, STEERING_MESSAGE_TYPE } = await import("../apps/server/src/session-display.ts");
const model: Model<"openai-completions"> = { provider: "openai", id: "subagent-fixture", name: "Subagent fixture", api: "openai-completions", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 10000 };
const tierModel: Model<"openai-completions"> = { ...model, id: "subagent-tier-model", name: "Subagent tier fixture", reasoning: true };
const presets: ModelPresetSettings = { defaultPresetId: "inherit", presets: [{ id: "inherit", name: "Inherit main Session", tiers: [{ id: "inherit", name: "inherit", description: "Use the main Session model and thinking level." }, { id: "deep", name: "deep", description: "Use the tier model with high thinking.", model: { provider: tierModel.provider, id: tierModel.id }, thinkingLevel: "high" }] }] };
const usage = { input: 12, output: 7, cacheRead: 3, cacheWrite: 0, totalTokens: 22, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const taskInput = (title: string) => ({ title, task: `Read the parent request and report the result for ${title}.`, expectedResult: `A self-contained report for ${title}.`, tier: "inherit" });
async function waitFor(predicate: () => boolean, description: string) {
  const deadline = Date.now() + 15000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error(`Timed out: ${description}`); await new Promise((resolve) => setTimeout(resolve, 10)); }
}
const modelsByReference = new Map([[`${model.provider}/${model.id}`, model], [`${tierModel.provider}/${tierModel.id}`, tierModel]]);
const settings = {
  getSessionModelConfiguration: async () => ({ model, scopedModels: [] }),
  getModelContextWindow: () => model.contextWindow,
  resolveModel: async (provider: string, id: string) => {
    const selected = modelsByReference.get(`${provider}/${id}`);
    if (!selected) throw new Error("Model is not enabled or available");
    return selected;
  },
  getModelPresets: async () => presets,
  resolveModelTier: async ({ presetId, tierName, parentModel, parentThinkingLevel }: { presetId?: string; tierName?: string; parentModel: Model<"openai-completions">; parentThinkingLevel: string }) => {
    const preset = presets.presets.find((candidate) => candidate.id === presetId) || presets.presets.find((candidate) => candidate.id === presets.defaultPresetId)!;
    const tier = preset.tiers.find((candidate) => candidate.name === tierName);
    if (!tier) throw new Error(`Unknown model tier. Use one of: ${preset.tiers.map((candidate) => candidate.name).join(", ")}`);
    const selected = tier.model ? modelsByReference.get(`${tier.model.provider}/${tier.model.id}`)! : parentModel;
    return { preset, tier, model: selected, thinkingLevel: tier.thinkingLevel || parentThinkingLevel };
  },
};
const registry = new WorkspaceService([workspace]);
const agents = new AgentService(settings as never, registry);
const internal = agents as unknown as { handles: Map<string, { session: AgentSession; queue: Array<{ id: string; mode: string; text: string }> }>; getOrOpen(workspace: typeof workspace, sessionId: string): Promise<{ session: AgentSession }> };
const session = (id: string) => internal.handles.get(`${workspace.id}:${id}`)!.session;
const configuration: SubagentConfiguration = { model, thinkingLevel: "off", tools: ["read", "bash", "edit", "write", "read_pi_ark_link"], systemPromptAppend: "Shared subagent fixture instructions" };
const gates = new Map<string, () => void>();
const seenImages = new Map<string, number>();
const seenReferences = new Set<string>();
const seenContexts = new Map<string, string>();
const seenModels = new Map<string, string>();
let active = 0;
let maximumActive = 0;
let created = 0;
const runtimeFactory = agents.subagents as unknown as { createSession(workspace: typeof workspace, manager: SessionManager, config: SubagentConfiguration): Promise<AgentSession> };
const createSession = runtimeFactory.createSession.bind(runtimeFactory);
async function prepareChild(child: AgentSession, service = agents) {
  await child.modelRuntime.setRuntimeApiKey("openai", "local-fixture-key");
  child.agent.streamFunction = (_model, context, options) => {
    const stream = createAssistantMessageEventStream();
    void (async () => {
      const title = child.sessionName!;
      const toolResult = context.messages.at(-1)?.role === "toolResult";
      const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now() };
      if (!toolResult) {
        active += 1; maximumActive = Math.max(maximumActive, active);
        seenContexts.set(title, JSON.stringify(context.messages));
        seenModels.set(title, _model.id);
        seenImages.set(title, context.messages.flatMap((item) => "content" in item && Array.isArray(item.content) ? item.content : []).filter((block) => block.type === "image").length);
        await new Promise<void>((resolve) => {
          const done = () => { options?.signal?.removeEventListener("abort", done); gates.delete(title); resolve(); };
          gates.set(title, done);
          options?.signal?.addEventListener("abort", done, { once: true });
          if (options?.signal?.aborted) done();
        });
        active -= 1;
      }
      if (options?.signal?.aborted || title.includes("failure")) {
        message.stopReason = options?.signal?.aborted ? "aborted" : "error";
        message.errorMessage = options?.signal?.aborted ? "Fixture aborted" : "Fixture provider error";
        stream.push({ type: "error", reason: message.stopReason, error: message });
      } else if (!toolResult) {
        const source = service.subagents.store.findTask(workspace, child.sessionId)!.task.references[0];
        message.content = [{ type: "toolCall", id: `read-${child.sessionId}`, name: "read_pi_ark_link", arguments: { link: source.link, leafEntryId: source.leafEntryId } }];
        message.stopReason = "toolUse";
        stream.push({ type: "done", reason: "toolUse", message });
      } else {
        const result = context.messages.at(-1)!;
        assert.equal(result.role, "toolResult");
        assert.equal(result.isError, false);
        const text = result.content.filter((block) => block.type === "text").map((block) => block.text).join("");
        assert.match(text, /Parent request/);
        seenReferences.add(title);
        message.content = [{ type: "text", text: `Result for ${title}: ${"中文报告".repeat(title.includes("long") ? 2000 : 2)}` }];
        stream.push({ type: "done", reason: "stop", message });
      }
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
function runFor(parentId: string, callId: string) { return agents.subagents.store.state(workspace, parentId).runs.find((run) => run.toolCallId === callId)!; }
const socketMessages: Array<Record<string, any>> = [];
const socket = { readyState: 1, OPEN: 1, send: (payload: string) => socketMessages.push(JSON.parse(payload)) };

try {
  await mkdir(process.env.PI_ARK_AGENT_DIR!, { recursive: true }); await mkdir(workspace.path);
  await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [workspace], preferences: { agent: { tools: ["read"], systemPrompt: { append: configuration.systemPromptAppend } } } }));
  await writeFile(join(process.env.PI_ARK_AGENT_DIR!, "settings.json"), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }));
  await writeFile(join(process.env.PI_ARK_AGENT_DIR!, "models.json"), JSON.stringify({ providers: { openai: { baseUrl: model.baseUrl, api: model.api, apiKey: "local-fixture-key", models: [model, tierModel] } } }));
  const parent = await agents.create(workspace);
  await agents.setModelPreset(workspace, parent.id, "inherit");
  await assert.rejects(agents.setModelPreset(workspace, parent.id, "missing"), /Unknown model preset/);
  const parentSession = session(parent.id);
  parentSession.sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "Parent request: inspect independently." }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }], timestamp: Date.now() });
  const disconnect = await agents.connect(workspace, parent.id, socket as never);
  assert.equal(socketMessages.some((payload) => payload.type === "snapshot" && payload.session.modelPresetId === "inherit"), true, "the snapshot reports the Session model preset");
  const inputs = Array.from({ length: 6 }, (_, index) => ({ ...taskInput(`parallel-${index}`), ...(index === 0 ? { references: [{ link: `pi-ark://workspace/${workspace.id}/session/${parent.id}/message/${buildSessionDisplayMessages(parentSession.sessionManager).at(-1)!.messageId}`, purpose: "Explicitly reference the same source image" }] } : {}) }));
  const operation = agents.subagents.run(workspace, parentSession, configuration, "parallel", inputs);
  assert.equal(agents.subagents.run(workspace, parentSession, configuration, "parallel", inputs), operation);
  await waitFor(() => active === 4 && created === 6, "four active and two queued tasks");
  const running = runFor(parent.id, "parallel");
  assert.equal(running.tasks.filter((task) => task.state === "queued").length, 2);
  assert.equal((await agents.list(workspace)).filter((item) => item.subagentOrigin?.parentSessionId === parent.id).length, 6);
  const queued = running.tasks.find((task) => task.state === "queued")!;
  const queuedConnection: Array<any> = [];
  const closeQueued = await agents.connect(workspace, queued.sessionId, { ...socket, send: (payload: string) => queuedConnection.push(JSON.parse(payload)) } as never);
  assert.equal(queuedConnection[0].session.subagents.origin.state, "queued");
  closeQueued();
  const child = running.tasks.find((task) => task.state === "running")!;
  assert.deepEqual(session(child.sessionId).model, model);
  assert.equal(session(child.sessionId).thinkingLevel, configuration.thinkingLevel);
  const childTools = ["read", "bash", "edit", "write", "ls", "grep", "find", "read_pi_ark_link", "webfetch"].sort();
  assert.deepEqual(parentSession.getActiveToolNames().sort(), [...childTools, "subagent", "subagent_message", "question", "question_background"].sort());
  assert.deepEqual(session(child.sessionId).getActiveToolNames().sort(), childTools);
  assert.deepEqual(running.tools, configuration.tools);
  assert.match(session(child.sessionId).systemPrompt, /Shared subagent fixture instructions/);
  assert.match(session(child.sessionId).systemPrompt, /First check that the delegated task is complete/);
  assert.equal(session(child.sessionId).getActiveToolNames().includes("subagent"), false);
  assert.equal(session(child.sessionId).getActiveToolNames().includes("subagent_message"), false);
  await assert.rejects(agents.prompt(workspace, child.sessionId, "interfere"), /managed by its parent/);
  await assert.rejects(agents.setThinkingLevel(workspace, child.sessionId, "off"), /managed by its parent/);
  await assert.rejects(agents.setModelPreset(workspace, child.sessionId, "inherit"), /chosen in the parent Session/);
  const [openedA, openedB] = await Promise.all([internal.getOrOpen(workspace, child.sessionId), internal.getOrOpen(workspace, child.sessionId)]);
  assert.equal(openedA.session, openedB.session);
  disconnect();
  releaseAll();
  await waitFor(() => gates.size === 2, "remaining queued tasks start after browser disconnect");
  releaseAll();
  const settled = await operation;
  assert.equal(settled.status, "settled");
  const completed = settled.run;
  assert.equal(maximumActive, 4);
  assert.equal(completed.tasks.every((task) => task.state === "completed"), true, JSON.stringify(completed.tasks.map((task) => ({ state: task.state, error: task.error }))));
  assert.equal(completed.tasks.every((task) => seenImages.get(task.title) === 1 && seenReferences.has(task.title)), true, JSON.stringify({ images: [...seenImages], references: [...seenReferences] }));
  assert.equal(socketMessages.some((payload) => payload.type === "subagent-state"), true);
  const reader = new SessionReader(registry, (_workspace, id) => internal.handles.get(`${workspace.id}:${id}`)?.session.sessionManager);
  const first = completed.tasks[0];
  const resultBefore = await reader.read({ link: first.resultLink! });
  assert.match(resultBefore.messages![0].content, /Result for parallel-0/);
  const manager = session(first.sessionId).sessionManager;
  const historicalLeaf = manager.getLeafId(); manager.resetLeaf();
  assert.equal((await reader.read({ link: first.resultLink! })).target!.entryId, first.resultEntryId);
  const historicalMessages: Array<any> = [];
  const historicalSocket = { readyState: 1, OPEN: 1, send: (payload: string) => historicalMessages.push(JSON.parse(payload)) };
  const closeHistory = await agents.connect(workspace, first.sessionId, historicalSocket as never, { leafEntryId: first.resultLeafEntryId });
  assert.equal(historicalMessages[0].session.isIdle, true);
  assert.equal(historicalMessages[0].session.messages.at(-1).entryId, first.resultEntryId);
  assert.equal(manager.getLeafId(), null); closeHistory(); manager.branch(historicalLeaf!);
  const parentLeaf = parentSession.sessionManager.getLeafId(); parentSession.sessionManager.resetLeaf();
  assert.match((await reader.read({ link: completed.parentLink })).messages![0].content, /Parent request/);
  parentSession.sessionManager.branch(parentLeaf!);
  const disk = JSON.parse(await readFile(join(workspace.path, ".pi-ark", "subagent-runs", `${completed.id}.json`), "utf8"));
  assert.equal(disk.tasks.every((task: any) => task.state === "completed"), true);
  assert.deepEqual(disk.tools, configuration.tools);
  assert.equal(completed.tasks.every((task) => Boolean(task.updatedAt) && task.updatedAt === task.finishedAt), true);
  await assert.rejects(agents.prompt(workspace, first.sessionId, "interfere after completion"), /managed by its parent/);
  assert.equal(agents.subagents.store.state(workspace, first.sessionId).managed, false);

  const originalFirst = structuredClone(first);
  const originalRuntime = session(first.sessionId);
  const preservedChildTools = ["read", "read_pi_ark_link"];
  originalRuntime.setActiveToolsByName(preservedChildTools);
  const originalCreated = created;
  const siblingMessages: Array<Record<string, any>> = [];
  const siblingSocket = { readyState: 1, OPEN: 1, send: (payload: string) => siblingMessages.push(JSON.parse(payload)) };
  const disconnectSibling = await agents.connect(workspace, completed.tasks[1].sessionId, siblingSocket as never);
  const progress: SubagentRun[] = [];
  const changedParentConfiguration = { ...configuration, model: { ...model, id: "different-parent-model" }, tools: ["read_pi_ark_link"], systemPromptAppend: "Different parent instructions" };
  const repeatInput = { ...taskInput("repeat-child"), sessionId: first.sessionId, tier: "deep" };
  await assert.rejects(agents.subagents.run(workspace, parentSession, configuration, "duplicate-target", [repeatInput, repeatInput]), /same child Session twice/);
  await assert.rejects(agents.subagents.run(workspace, parentSession, configuration, "unknown-target", [{ ...repeatInput, sessionId: crypto.randomUUID() }]), /omit sessionId to create a new child Session/);
  await assert.rejects(agents.subagents.run(workspace, parentSession, configuration, "placeholder-target", [{ ...repeatInput, sessionId: "none" }]), /Unknown child Session "none"; omit sessionId to create a new child Session/);
  const repeated = agents.subagents.run(workspace, parentSession, changedParentConfiguration, "repeat-child", [repeatInput], undefined, (run) => progress.push(structuredClone(run)));
  await waitFor(() => gates.has("repeat-child"), "existing child receives another delegation");
  assert.equal(session(first.sessionId), originalRuntime);
  assert.equal(created, originalCreated);
  assert.equal(agents.subagents.store.findTask(workspace, first.sessionId)!.run.toolCallId, "repeat-child");
  const latestState = agents.subagents.store.state(workspace, first.sessionId);
  assert.equal(latestState.origin?.state, "running");
  assert.equal(latestState.origin?.title, "repeat-child");
  assert.equal(latestState.managed, true);
  assert.equal(latestState.parentRuns?.length, 2);
  assert.equal(new Set(latestState.parentRuns?.flatMap((run) => run.tasks.map((task) => task.sessionId))).size, 6);
  assert.equal(latestState.runs.length, 0);
  assert.match(seenContexts.get("repeat-child")!, /Result for parallel-0/);
  assert.match(seenContexts.get("repeat-child")!, /Read the parent request and report the result for repeat-child/);
  assert.equal(seenModels.get("repeat-child"), tierModel.id);
  assert.equal(originalRuntime.thinkingLevel, "high");
  assert.deepEqual(originalRuntime.getActiveToolNames().sort(), preservedChildTools.slice().sort());
  assert.match(originalRuntime.systemPrompt, /Shared subagent fixture instructions/);
  assert.equal(originalRuntime.systemPrompt.includes("Different parent instructions"), false);
  assert.deepEqual(runFor(parent.id, "repeat-child").tasks[0].configuration, { model: { provider: tierModel.provider, id: tierModel.id }, thinkingLevel: "high", tools: originalRuntime.getActiveToolNames(), systemPromptAppend: configuration.systemPromptAppend, tier: { presetId: "inherit", presetName: "Inherit main Session", tierName: "deep" } });
  assert.equal(progress[0].tasks[0].state, "queued");
  assert.ok(progress[0].tasks[0].updatedAt! > originalFirst.updatedAt!);
  assert.equal(siblingMessages.some((payload) => payload.type === "subagent-state" && payload.subagents.parentRuns.length === 2 && payload.subagents.parentRuns.some((run: SubagentRun) => run.toolCallId === "repeat-child" && run.tasks[0].state === "queued")), true);
  const overlapping = await Promise.allSettled(["active-target-a", "active-target-b"].map((call) => agents.subagents.run(workspace, parentSession, configuration, call, [repeatInput])));
  assert.equal(overlapping.every((result) => result.status === "rejected" && /active delegation/.test(String(result.reason))), true);
  await assert.rejects(agents.prompt(workspace, first.sessionId, "interfere while repeating"), /managed by its parent/);
  releaseAll();
  const repeatedOutcome = await repeated;
  assert.equal(repeatedOutcome.status, "settled");
  const repeatedRun = repeatedOutcome.run;
  assert.notEqual(repeatedRun.id, completed.id);
  assert.equal(repeatedRun.tasks[0].sessionId, first.sessionId);
  assert.equal(repeatedRun.tasks[0].state, "completed");
  assert.deepEqual(repeatedRun.tasks[0].usage, originalFirst.usage);
  assert.equal(repeatedRun.tasks[0].updatedAt, repeatedRun.tasks[0].finishedAt);
  assert.equal(progress.some((run) => run.tasks[0].currentTool === "read_pi_ark_link" && Boolean(run.tasks[0].updatedAt)), true);
  assert.deepEqual(first, originalFirst);
  assert.equal((await reader.read({ link: originalFirst.resultLink! })).target!.entryId, originalFirst.resultEntryId);
  assert.match((await reader.read({ link: repeatedRun.tasks[0].resultLink! })).messages![0].content, /Result for repeat-child/);
  assert.equal(agents.subagents.store.state(workspace, first.sessionId).origin?.runId, repeatedRun.id);
  assert.equal(agents.subagents.store.state(workspace, first.sessionId).origin?.state, "completed");
  await assert.rejects(agents.prompt(workspace, first.sessionId, "interfere after repeat"), /managed by its parent/);
  disconnectSibling();

  const racedResults: Array<{ run?: SubagentRun; error?: unknown }> = [];
  const raced = ["race-child-a", "race-child-b"].map((title) => agents.subagents.run(workspace, parentSession, configuration, title, [{ ...taskInput(title), sessionId: first.sessionId }]).then((outcome) => { const result = { run: outcome.run }; racedResults.push(result); return result; }, (error: unknown) => { const result = { error }; racedResults.push(result); return result; }));
  await waitFor(() => racedResults.length === 1 && (gates.has("race-child-a") || gates.has("race-child-b")), "one concurrent delegation owns the existing child");
  assert.match(String(racedResults[0].error), /active delegation/);
  releaseAll();
  await Promise.all(raced);
  assert.equal(racedResults.filter((result) => result.run?.tasks[0].state === "completed").length, 1);
  assert.equal(racedResults.filter((result) => result.error).length, 1);

  const repeatStop = agents.subagents.run(workspace, parentSession, configuration, "repeat-stop-child", [{ ...taskInput("repeat-stop-child"), sessionId: first.sessionId }]);
  await waitFor(() => gates.has("repeat-stop-child"), "repeated child before child Stop");
  await agents.abort(workspace, first.sessionId);
  assert.equal((await repeatStop).run.tasks[0].state, "cancelled");
  assert.equal(agents.subagents.store.state(workspace, first.sessionId).origin?.state, "cancelled");
  await assert.rejects(agents.prompt(workspace, first.sessionId, "interfere after Stop"), /managed by its parent/);
  const repeatParentStop = agents.subagents.run(workspace, parentSession, configuration, "repeat-stop-parent", [{ ...taskInput("repeat-stop-parent"), sessionId: first.sessionId }]);
  await waitFor(() => gates.has("repeat-stop-parent"), "repeated child before parent Stop");
  await agents.abort(workspace, parent.id);
  assert.equal((await repeatParentStop).run.tasks[0].state, "cancelled");
  const repeatSignal = new AbortController();
  const repeatSignalRun = agents.subagents.run(workspace, parentSession, configuration, "repeat-signal", [{ ...taskInput("repeat-signal"), sessionId: first.sessionId }], repeatSignal.signal);
  await waitFor(() => gates.has("repeat-signal"), "repeated child before AbortSignal");
  repeatSignal.abort();
  assert.equal((await repeatSignalRun).run.tasks[0].state, "cancelled");

  const stopping = agents.subagents.run(workspace, parentSession, configuration, "stop-one", [taskInput("stop-one"), taskInput("continue-one")]);
  await waitFor(() => gates.size === 2, "tasks before stopping one child");
  const stopRun = runFor(parent.id, "stop-one");
  await agents.abort(workspace, stopRun.tasks[0].sessionId);
  assert.equal(stopRun.tasks[0].state, "cancelled");
  assert.equal(stopRun.tasks[1].state, "running");
  const stopAgain = agents.subagents.run(workspace, parentSession, configuration, "stop-one-again", [{ ...taskInput("stop-one-again"), sessionId: stopRun.tasks[0].sessionId }]);
  await waitFor(() => gates.has("stop-one-again"), "a finished child is available while an earlier sibling is running");
  gates.get("continue-one")!();
  assert.equal((await stopping).run.tasks[1].state, "completed");
  await agents.abort(workspace, stopRun.tasks[0].sessionId);
  assert.equal((await stopAgain).run.tasks[0].state, "cancelled");

  const parentStop = agents.subagents.run(workspace, parentSession, configuration, "stop-parent", Array.from({ length: 6 }, (_, index) => taskInput(`stop-parent-${index}`)));
  await waitFor(() => gates.size === 4, "parent stop with queued tasks");
  await agents.abort(workspace, parent.id);
  assert.equal((await parentStop).run.tasks.every((task) => task.state === "cancelled"), true);
  const signal = new AbortController();
  const cancelled = agents.subagents.run(workspace, parentSession, configuration, "signal", [taskInput("signal")], signal.signal);
  await waitFor(() => gates.has("signal"), "abort signal task start"); signal.abort();
  assert.equal((await cancelled).run.tasks[0].state, "cancelled");

  const registered = parentSession.agent.state.tools.find((tool) => tool.name === "subagent")!;
  const longOperation = registered.execute("tool-long", { tasks: [{ ...taskInput("long-result"), tier: "deep" }] });
  await waitFor(() => gates.has("long-result"), "registered subagent tool"); releaseAll();
  const toolResult = await longOperation;
  const longRun = runFor(parent.id, "tool-long");
  assert.equal(longRun.tasks[0].truncated, true);
  assert.equal(longRun.tasks[0].configuration?.model.id, tierModel.id);
  assert.equal(session(longRun.tasks[0].sessionId).thinkingLevel, "high");
  assert.ok(Buffer.byteLength(longRun.tasks[0].result!) <= 4096);
  assert.ok((await reader.read({ link: longRun.tasks[0].resultLink! })).messages![0].content.length > longRun.tasks[0].result!.length);
  assert.equal(toolResult.content[0].type, "text");
  const toolPayload = JSON.parse(toolResult.content[0].type === "text" ? toolResult.content[0].text : "{}");
  assert.equal(toolPayload.status, "settled");
  assert.equal(toolPayload.tasks[0].sessionId, longRun.tasks[0].sessionId);
  assert.equal(toolResult.isError, false);
  const failed = agents.subagents.run(workspace, parentSession, configuration, "failure", [taskInput("failure")]);
  await waitFor(() => gates.has("failure"), "provider failure task start"); releaseAll();
  assert.equal((await failed).run.tasks[0].state, "failed");
  assert.match(runFor(parent.id, "failure").tasks[0].error!, /Fixture provider error/);

  const invalidReference = (await agents.subagents.run(workspace, parentSession, configuration, "invalid-reference", [{ ...taskInput("invalid-reference"), references: [{ link: "pi-ark://workspace/unregistered/session/missing", purpose: "Missing source fixture" }] }])).run;
  const invalidChild = invalidReference.tasks[0];
  assert.equal(invalidChild.state, "failed");
  assert.equal(internal.handles.has(`${workspace.id}:${invalidChild.sessionId}`), false);
  const failedMessages: Array<any> = [];
  const closeFailed = await agents.connect(workspace, invalidChild.sessionId, { ...socket, send: (payload: string) => failedMessages.push(JSON.parse(payload)) } as never);
  assert.equal(failedMessages[0].session.subagents.origin.state, "failed");
  assert.equal(failedMessages[0].session.messages.filter((message: any) => !message.instructions).length, 0, "the failed child Session never received a prompt");
  assert.equal(session(invalidChild.sessionId).model?.id, model.id);
  closeFailed();
  await assert.rejects(agents.prompt(workspace, invalidChild.sessionId, "interfere after reference failure"), /managed by its parent/);

  const parentB = await agents.create(workspace); const parentC = await agents.create(workspace);
  await assert.rejects(agents.subagents.run(workspace, session(parentB.id), configuration, "wrong-parent", [repeatInput]), /omit sessionId to create a new child Session/);
  const otherWorkspace = { id: "other-workspace", name: "Other Workspace", path: join(directory, "other-workspace") };
  await assert.rejects(agents.subagents.run(otherWorkspace, parentSession, configuration, "wrong-workspace", [repeatInput]), /omit sessionId to create a new child Session/);
  for (const id of [parentB.id, parentC.id]) session(id).sessionManager.appendMessage({ role: "user", content: "Parent request for global parallelism", timestamp: Date.now() });
  maximumActive = 0;
  const globalRuns = [parent.id, parentB.id, parentC.id].map((id, index) => agents.subagents.run(workspace, session(id), configuration, `global-${index}`, Array.from({ length: 4 }, (_, taskIndex) => taskInput(`global-${index}-${taskIndex}`))));
  await waitFor(() => gates.size === 8, "global concurrency limit");
  assert.equal(active, 8); releaseAll(); await waitFor(() => gates.size === 4, "globally queued tasks start"); releaseAll();
  await Promise.all(globalRuns); assert.equal(maximumActive, 8);

  const queuedDeletion = agents.subagents.run(workspace, parentSession, configuration, "delete-queued", Array.from({ length: 6 }, (_, index) => taskInput(`delete-queued-${index}`)));
  await waitFor(() => gates.size === 4 && runFor(parent.id, "delete-queued").tasks.every((task) => internal.handles.has(`${workspace.id}:${task.sessionId}`)), "queued child ready for deletion");
  const queuedChild = runFor(parent.id, "delete-queued").tasks.find((task) => task.state === "queued")!;
  await agents.delete(workspace, queuedChild.sessionId);
  assert.equal(queuedChild.deleted, true); assert.equal(queuedChild.state, "cancelled");
  await agents.abort(workspace, parent.id); await queuedDeletion;
  assert.equal(internal.handles.has(`${workspace.id}:${queuedChild.sessionId}`), false);
  await assert.rejects(agents.subagents.run(workspace, parentSession, configuration, "deleted-target", [{ ...repeatInput, sessionId: queuedChild.sessionId }]), /deleted Session/);

  const restoredAgents = new AgentService(settings as never, registry);
  try {
    const restoredInternal = restoredAgents as unknown as typeof internal;
    const firstOpen = restoredInternal.getOrOpen(workspace, completed.tasks[1].sessionId);
    const secondOpen = restoredInternal.getOrOpen(workspace, completed.tasks[1].sessionId);
    assert.equal(firstOpen, secondOpen);
    const [firstHandle, secondHandle] = await Promise.all([firstOpen, secondOpen]);
    assert.equal(firstHandle.session, secondHandle.session); assert.equal(restoredInternal.handles.size, 1);
    const recoveredFailed = await restoredInternal.getOrOpen(workspace, invalidChild.sessionId);
    assert.equal(recoveredFailed.session.sessionId, invalidChild.sessionId);
    assert.equal(recoveredFailed.session.model?.id, model.id);
    assert.equal(restoredAgents.subagents.store.state(workspace, invalidChild.sessionId).origin?.state, "failed");
    await assert.rejects(restoredAgents.prompt(workspace, invalidChild.sessionId, "interfere after failed child recovery"), /managed by its parent/);
    assert.deepEqual(firstHandle.session.getActiveToolNames().sort(), childTools);
    assert.match(firstHandle.session.systemPrompt, /Shared subagent fixture instructions/);
    assert.deepEqual(restoredAgents.subagents.store.state(workspace, parent.id).runs.find((run) => run.id === completed.id)!.tools, configuration.tools);
    assert.equal(restoredAgents.subagents.store.state(workspace, completed.tasks[1].sessionId).origin?.parentSessionId, parent.id);
    await assert.rejects(restoredAgents.prompt(workspace, completed.tasks[1].sessionId, "interfere after restart"), /managed by its parent/);
    const restoredRepeat = await restoredInternal.getOrOpen(workspace, first.sessionId);
    assert.equal(restoredAgents.subagents.store.state(workspace, first.sessionId).origin?.state, "cancelled");
    assert.match(restoredRepeat.session.systemPrompt, /Shared subagent fixture instructions/);
    assert.equal(restoredRepeat.session.systemPrompt.includes("Different parent instructions"), false);
    assert.deepEqual(restoredRepeat.session.getActiveToolNames().sort(), childTools);
    assert.equal(restoredRepeat.session.model?.id, model.id);
    await prepareChild(restoredRepeat.session, restoredAgents);
    const reopenedRun = restoredAgents.subagents.run(workspace, parentSession, changedParentConfiguration, "repeat-after-restart", [{ ...taskInput("repeat-after-restart"), sessionId: first.sessionId }]);
    await waitFor(() => gates.has("repeat-after-restart"), "existing child resumes after service restart");
    assert.match(seenContexts.get("repeat-after-restart")!, /Result for repeat-child/);
    releaseAll();
    assert.equal((await reopenedRun).run.tasks[0].state, "completed");
    const latestDiskStore = new SubagentStore(); await latestDiskStore.load(workspace);
    assert.equal(latestDiskStore.findTask(workspace, first.sessionId)!.run.toolCallId, "repeat-after-restart");
    assert.equal(latestDiskStore.state(workspace, first.sessionId).origin?.state, "completed");
  } finally { await restoredAgents.dispose(); }

  const recoveredStore = new SubagentStore();
  const recovered = await recoveredStore.load(workspace);
  assert.equal(recovered.get(completed.id)!.tasks[0].state, "completed");
  const interrupted: SubagentRun = structuredClone(completed); interrupted.id = crypto.randomUUID(); interrupted.toolCallId = "interrupted";
  interrupted.createdAt = new Date(Date.now() + 1).toISOString();
  interrupted.tasks[0].state = "running"; interrupted.tasks[1].state = "queued";
  delete interrupted.tasks[2].updatedAt;
  await recoveredStore.save(workspace, interrupted);
  const restartStore = new SubagentStore(); const restarted = await restartStore.load(workspace);
  assert.deepEqual(restarted.get(interrupted.id)!.tasks.slice(0, 2).map((task) => task.state), ["interrupted", "interrupted"]);
  assert.equal(restarted.get(interrupted.id)!.tasks.slice(0, 2).every((task) => task.updatedAt === task.finishedAt && task.updatedAt! > completed.createdAt), true);
  assert.equal(restartStore.findTask(workspace, first.sessionId)!.run.id, interrupted.id);
  assert.equal(restartStore.state(workspace, first.sessionId).origin?.state, "interrupted");
  assert.equal(restartStore.state(workspace, first.sessionId).managed, false);
  assert.equal(restarted.get(interrupted.id)!.tasks[2].updatedAt, undefined);
  assert.equal(restartStore.state(workspace, interrupted.tasks[2].sessionId).origin?.state, "completed");
  const countBefore = created;
  assert.equal((await agents.subagents.run(workspace, parentSession, configuration, "parallel", inputs)).run.id, completed.id);
  assert.equal(created, countBefore);
  await agents.subagents.deleted(workspace, completed.tasks[0].sessionId);
  assert.equal(agents.subagents.store.state(workspace, parent.id).runs[0].tasks[0].deleted, true);
  await agents.subagents.deleted(workspace, parent.id);
  assert.equal(agents.subagents.store.state(workspace, completed.tasks[1].sessionId).origin?.parentDeleted, true);
  assert.equal(buildSessionDisplayMessages(session(completed.tasks[1].sessionId).sessionManager).some((message) => message.role === "user"), true);
  await assert.rejects(agents.subagents.run(workspace, parentSession, configuration, "empty", []), /between 1 and 8/);

  // A steering message for the parent ends the subagent call early; the finished children report back once.
  const parentHandle = internal.handles.get(`${workspace.id}:${parent.id}`)!;
  const parentReleases = new Set<() => void>();
  await parentSession.modelRuntime.setRuntimeApiKey("openai", "local-fixture-key");
  parentSession.agent.streamFunction = (_model, _context, options) => {
    const stream = createAssistantMessageEventStream();
    void (async () => {
      // Hold every parent turn until the check releases it, so a steering message arrives while the Session streams.
      await new Promise<void>((resolve) => {
        const done = () => { options?.signal?.removeEventListener("abort", done); parentReleases.delete(done); resolve(); };
        parentReleases.add(done);
        options?.signal?.addEventListener("abort", done, { once: true });
        if (options?.signal?.aborted) done();
      });
      const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [{ type: "text", text: "The parent Session handled the turn." }], usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now() };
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
  const releaseParentTurns = () => { const releases = [...parentReleases]; parentReleases.clear(); for (const release of releases) release(); };
  const messageText = (message: { content: unknown }) => typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.filter((block: any) => block?.type === "text").map((block: any) => String(block.text ?? "")).join("") : "";
  const delegationResults = () => buildSessionDisplayMessages(parentSession.sessionManager).filter((message) => message.role === "user" && messageText(message).startsWith("[Delegation result]"));
  const steerParent = async (text: string) => {
    await agents.prompt(workspace, parent.id, text);
    await waitFor(() => parentHandle.queue.length === 1, `the parent message is queued: ${text}`);
    await agents.updateQueue(workspace, parent.id, parentHandle.queue[0].id, { mode: "steering" });
  };
  void agents.prompt(workspace, parent.id, "Parent request: start the detached delegation.").catch((error) => { console.error(error); process.exit(1); });
  await waitFor(() => parentReleases.size === 1, "the parent turn is streaming");
  const detachedCall = registered.execute("tool-detached", { tasks: [taskInput("detached-child-a"), taskInput("detached-child-b")] });
  await waitFor(() => gates.has("detached-child-a") && gates.has("detached-child-b"), "both detached children are running");
  const detachedRun = runFor(parent.id, "tool-detached");
  assert.equal(detachedRun.tasks.every((task) => task.state === "running"), true);
  await steerParent("Steer the parent while the detached children run.");
  let detachedOutcome: any; let detachedError: unknown; let detachedDone = false;
  void detachedCall.then((value) => { detachedOutcome = value; detachedDone = true; }, (error) => { detachedError = error; detachedDone = true; });
  await waitFor(() => detachedDone, "the subagent call returns after the parent steering message");
  assert.equal(detachedError, undefined);
  const detachedPayload = JSON.parse(detachedOutcome.content[0].type === "text" ? detachedOutcome.content[0].text : "{}");
  assert.equal(detachedPayload.status, "running");
  assert.equal(detachedOutcome.isError, false);
  assert.equal(detachedPayload.tasks.every((task: any) => task.state === "running"), true, JSON.stringify(detachedPayload.tasks));
  assert.equal(runFor(parent.id, "tool-detached").tasks.every((task) => task.state === "running"), true, "the detached children keep running");
  assert.equal(gates.has("detached-child-a") && gates.has("detached-child-b"), true, "the detached children are still inside their gated turn");
  assert.equal(agents.subagents.hasDetached(workspace, parent.id), true, "the detached result is armed");
  assert.equal(delegationResults().length, 0, "no delegation result before the children finish");
  await assert.rejects(agents.subagents.run(workspace, parentSession, configuration, "detached-second", [{ ...taskInput("detached-second"), sessionId: detachedRun.tasks[0].sessionId }]), /active delegation/);
  releaseParentTurns();
  await waitFor(() => parentReleases.size === 1, "the parent starts the steering turn");
  releaseParentTurns();
  await waitFor(() => parentSession.isIdle && parentHandle.queue.length === 0, "the parent is idle after the steering turn");
  assert.equal(buildSessionDisplayMessages(parentSession.sessionManager).some((message) => message.role === "user" && messageText(message).includes("Steer the parent while the detached children run.")), true);
  assert.equal(delegationResults().length, 0, "no delegation result while the children are gated");
  releaseAll();
  await waitFor(() => runFor(parent.id, "tool-detached").tasks.every((task) => task.state === "completed"), "the detached children complete");
  await waitFor(() => delegationResults().length === 1, "the delegation result arrives once");
  const deliveredResult = delegationResults()[0];
  const deliveredText = messageText(deliveredResult);
  assert.equal(deliveredText.includes(detachedRun.tasks[0].sessionId), true);
  assert.equal(deliveredText.includes(detachedRun.tasks[1].sessionId), true);
  assert.equal(deliveredText.includes(detachedRun.id), true);
  assert.equal(deliveredText.includes('"status": "settled"'), true);
  await waitFor(() => delegationResults().some((message) => message.steering === true), "the delegation result is marked as steering");
  assert.equal(parentSession.sessionManager.getBranch().some((entry) => entry.type === "custom" && entry.customType === STEERING_MESSAGE_TYPE && (entry.data as { entryId?: string } | undefined)?.entryId === deliveredResult.entryId), true);
  assert.equal(agents.subagents.hasDetached(workspace, parent.id), false, "the delivery disarms the detached result");
  releaseParentTurns();
  await waitFor(() => parentSession.isIdle, "the parent is idle after the delivered result");
  assert.equal(delegationResults().length, 1, "the delivered result stays the only one for that run");

  // A result that arrives while a parent turn is still streaming becomes a steering message of that turn.
  void agents.prompt(workspace, parent.id, "Parent request: start the streaming delegation.").catch((error) => { console.error(error); process.exit(1); });
  await waitFor(() => parentReleases.size === 1, "the parent turn is streaming for the streaming delivery");
  const streamingCall = registered.execute("tool-detached-streaming", { tasks: [taskInput("detached-streaming-child")] });
  await waitFor(() => gates.has("detached-streaming-child"), "the streaming delivery child is running");
  const streamingRun = runFor(parent.id, "tool-detached-streaming");
  await steerParent("Steer the parent before the streaming delivery.");
  let streamingOutcome: any; let streamingError: unknown; let streamingDone = false;
  void streamingCall.then((value) => { streamingOutcome = value; streamingDone = true; }, (error) => { streamingError = error; streamingDone = true; });
  await waitFor(() => streamingDone, "the streaming delivery subagent call returns detached");
  assert.equal(streamingError, undefined);
  assert.equal(JSON.parse(streamingOutcome.content[0].type === "text" ? streamingOutcome.content[0].text : "{}").status, "running");
  assert.equal(agents.subagents.hasDetached(workspace, parent.id), true);
  releaseParentTurns();
  await waitFor(() => parentReleases.size === 1, "the parent keeps streaming after its steering turn");
  assert.equal(parentSession.isStreaming, true);
  releaseAll();
  await waitFor(() => runFor(parent.id, "tool-detached-streaming").tasks.every((task) => task.state === "completed"), "the streaming delivery child completes");
  assert.equal(delegationResults().length, 1, "no streamed result before the parent turn boundary");
  releaseParentTurns();
  await waitFor(() => delegationResults().length === 2, "the streaming delegation result arrives once");
  await waitFor(() => delegationResults().some((message) => messageText(message).includes(streamingRun.tasks[0].sessionId) && message.steering === true), "the streaming delegation result is marked as steering");
  assert.equal(parentSession.sessionManager.getBranch().some((entry) => entry.type === "custom" && entry.customType === STEERING_MESSAGE_TYPE && (entry.data as { entryId?: string } | undefined)?.entryId === delegationResults().find((message) => messageText(message).includes(streamingRun.tasks[0].sessionId))!.entryId), true);
  assert.equal(agents.subagents.hasDetached(workspace, parent.id), false);
  await waitFor(() => parentReleases.size === 1, "the parent starts the turn with the streamed result");
  releaseParentTurns();
  await waitFor(() => parentSession.isIdle, "the parent is idle after the streamed result");

  // Stopping the parent while its delegation is detached cancels the children and drops the result.
  void agents.prompt(workspace, parent.id, "Parent request: start the stopped delegation.").catch((error) => { console.error(error); process.exit(1); });
  await waitFor(() => parentReleases.size === 1, "the parent turn is streaming for the stop case");
  const stoppedCall = registered.execute("tool-detached-stop", { tasks: [taskInput("detached-stop-child")] });
  await waitFor(() => gates.has("detached-stop-child"), "the stopped child is running");
  const stoppedRun = runFor(parent.id, "tool-detached-stop");
  assert.equal(stoppedRun.tasks[0].state, "running");
  await steerParent("Steer the parent before stopping the detached delegation.");
  let stoppedOutcome: any; let stoppedError: unknown; let stoppedDone = false;
  void stoppedCall.then((value) => { stoppedOutcome = value; stoppedDone = true; }, (error) => { stoppedError = error; stoppedDone = true; });
  await waitFor(() => stoppedDone, "the stop case subagent call returns detached");
  assert.equal(stoppedError, undefined);
  assert.equal(JSON.parse(stoppedOutcome.content[0].type === "text" ? stoppedOutcome.content[0].text : "{}").status, "running");
  assert.equal(agents.subagents.hasDetached(workspace, parent.id), true);
  await agents.abort(workspace, parent.id);
  await waitFor(() => runFor(parent.id, "tool-detached-stop").tasks[0].state === "cancelled", "the stopped child is cancelled");
  assert.equal(agents.subagents.hasDetached(workspace, parent.id), false);
  await waitFor(() => session(stoppedRun.tasks[0].sessionId).isIdle, "the stopped child Session is idle");
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal(delegationResults().length, 2, "no delegation result after the parent stopped");
  assert.equal(delegationResults().some((message) => messageText(message).includes(stoppedRun.tasks[0].sessionId)), false);
  console.log("subagent checks passed");
} finally { releaseAll(); await agents.dispose(); await cleanupTmpDirectory(directory); }
