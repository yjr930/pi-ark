import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { IdleEvictionState } from "../apps/server/src/agents.ts";
import { defaultModelPresetSettings } from "../apps/server/src/model-presets.ts";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

// agents.ts reads the override while it loads, so the check sets it before the dynamic import.
const IDLE_TIMEOUT_MS = 40;
process.env.PI_ARK_SESSION_IDLE_TIMEOUT_MS = String(IDLE_TIMEOUT_MS);
const directory = await mkdtemp(join(tmpdir(), "pi-ark-agent-idle-"));
const home = join(directory, "home");
const agentDir = join(home, "pi-agent");
const temp = join(directory, "temp");
Object.assign(process.env, {
  PI_ARK_HOME: home, PI_ARK_AGENT_DIR: agentDir, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
  HOME: home, USERPROFILE: home, TMPDIR: temp, TMP: temp, TEMP: temp,
});

const { AgentService, DEFAULT_SESSION_IDLE_TIMEOUT_MS, SESSION_IDLE_TIMEOUT_ENV, SESSION_IDLE_TIMEOUT_MS, shouldEvictIdleSession } = await import("../apps/server/src/agents.ts");
const { WorkspaceService } = await import("../apps/server/src/workspaces.ts");

/** A loaded handle as the sweep sees it. */
interface HandleView {
  session: AgentSession;
  clients: Map<unknown, unknown>;
  closing?: boolean;
  lastUsedAt: number;
  runtimeState: string;
}

function idleState(overrides: Partial<IdleEvictionState> = {}): IdleEvictionState {
  return {
    clients: 0, idle: true, bashRunning: false, activeOperations: 0, pendingQuestions: 0, pendingApprovals: 0,
    queueLength: 0, pendingMessages: 0, rebuildingQueue: false, runtimeRunning: false, subagentActive: false,
    closing: false, resourceReloading: false, reopenable: true,
    lastUsedAt: 1_000, now: 1_000 + IDLE_TIMEOUT_MS + 1, timeoutMs: IDLE_TIMEOUT_MS,
    ...overrides,
  };
}

assert.equal(SESSION_IDLE_TIMEOUT_ENV, "PI_ARK_SESSION_IDLE_TIMEOUT_MS");
assert.equal(DEFAULT_SESSION_IDLE_TIMEOUT_MS, 600_000);
assert.equal(SESSION_IDLE_TIMEOUT_MS, IDLE_TIMEOUT_MS, "The environment override replaces the default timeout");

assert.equal(shouldEvictIdleSession(idleState()), true);
assert.equal(shouldEvictIdleSession(idleState({ now: 1_000 + IDLE_TIMEOUT_MS })), false, "A Session at the timeout boundary stays loaded");
assert.equal(shouldEvictIdleSession(idleState({ clients: 1 })), false, "A connected client blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ idle: false })), false, "Agent work in progress blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ bashRunning: true })), false, "A running bash command blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ activeOperations: 1 })), false, "An active operation blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ pendingQuestions: 1 })), false, "A pending question blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ pendingApprovals: 1 })), false, "A pending approval blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ queueLength: 1 })), false, "A queued message blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ pendingMessages: 1 })), false, "A pending Session message blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ rebuildingQueue: true })), false, "A queue rebuild blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ runtimeRunning: true })), false, "A running runtime status blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ subagentActive: true })), false, "Subagent work blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ closing: true })), false, "A closing handle is not evicted twice");
assert.equal(shouldEvictIdleSession(idleState({ resourceReloading: true })), false, "A resource reload blocks eviction");
assert.equal(shouldEvictIdleSession(idleState({ reopenable: false })), false, "A Session that cannot be opened again stays loaded");
assert.equal(shouldEvictIdleSession(idleState({ lastUsedAt: 1_000, now: 1_000 + IDLE_TIMEOUT_MS * 4 })), true);

const workspace = { id: "agent-idle", name: "Agent idle", path: join(directory, "workspace") };
const shutdownLog = join(directory, "shutdowns.jsonl");
const mcpConfigPath = join(agentDir, "mcp.json");
const mcpFixture = join(directory, "mcp-fixture.mjs");
const mcpPidFile = join(directory, "mcp.pid");
const extensionDir = join(agentDir, "extensions");
const model: Model<"openai-completions"> = {
  provider: "openai", id: "idle-fixture", name: "Idle fixture", api: "openai-completions",
  baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 10_000,
};
const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
await Promise.all([mkdir(extensionDir, { recursive: true }), mkdir(temp, { recursive: true }), mkdir(workspace.path, { recursive: true })]);
await Promise.all([
  writeFile(join(home, "config.json"), JSON.stringify({
    tls: { keyPath: "fixture-key", certPath: "fixture-cert" }, auth: { username: "fixture", passwordHash: "fixture" }, workspaces: [workspace],
    preferences: { sessionAutomation: { autoName: { enabled: false }, autoGroup: { enabled: false } } },
  })),
  writeFile(join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } })),
  writeFile(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: {} })),
  // Minimal stdio MCP server: it records its process ID and answers the handshake and the tool list.
  writeFile(mcpFixture, `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(mcpPidFile)}, String(process.pid));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const reply = { jsonrpc: "2.0", id };
  if (method === "initialize") reply.result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "idle-check", version: "1.0.0" } };
  else if (method === "tools/list") reply.result = { tools: [{ name: "static_text", description: "Returns fixture text.", inputSchema: { type: "object", properties: {}, additionalProperties: false } }] };
  else if (method === "tools/call") reply.result = { content: [{ type: "text", text: "fixture" }] };
  else reply.error = { code: -32601, message: "Unexpected fixture request" };
  process.stdout.write(JSON.stringify(reply) + "\\n");
}
`),
  // The extension reports every `session_shutdown` of a Session runtime to a file.
  writeFile(join(extensionDir, "shutdown.ts"), `import { appendFileSync } from "node:fs";
export default function (pi: any) {
  pi.on("session_shutdown", (event: any) => { appendFileSync(${JSON.stringify(shutdownLog)}, JSON.stringify({ reason: event.reason }) + "\\n"); });
}
`),
]);

const settings = {
  getSessionModelConfiguration: async () => ({ model, scopedModels: [] }),
  getModelContextWindow: () => model.contextWindow,
  resolveModel: async () => model,
  getModelPresets: async () => defaultModelPresetSettings(),
};
const agents = new AgentService(settings as never, new WorkspaceService([workspace]));
const internal = agents as unknown as { handles: Map<string, HandleView>; sweepIdleSessions(): Promise<number> };
const key = `${workspace.id}:`;

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`);
    await pause(10);
  }
}

function useReply(session: AgentSession, text: string): void {
  session.agent.streamFunction = (requestModel) => {
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = {
      role: "assistant", api: requestModel.api, provider: requestModel.provider, model: requestModel.id,
      content: [{ type: "text", text }], usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now(),
    };
    stream.push({ type: "done", reason: "stop", message });
    stream.end();
    return stream;
  };
}

interface FakeSocket {
  readyState: number;
  OPEN: number;
  payloads: Array<{ type?: string }>;
  closeCode?: number;
  closeReason?: string;
  send: (payload: string) => void;
  close: (code?: number, reason?: string) => void;
}

function fakeSocket(): FakeSocket {
  const socket: FakeSocket = {
    readyState: 1, OPEN: 1, payloads: [], send: (payload) => { socket.payloads.push(JSON.parse(payload) as { type?: string }); },
    close: (code, reason) => { socket.closeCode = code; socket.closeReason = reason; socket.readyState = 3; },
  };
  return socket;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.flatMap((block) => block && typeof block === "object" && "type" in block && block.type === "text" && "text" in block ? [String(block.text)] : []).join("") : "";
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

async function readShutdowns(): Promise<Array<{ reason: string }>> {
  try { return (await readFile(shutdownLog, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as { reason: string }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function sweep(): Promise<{ count: number; logged: Array<Record<string, unknown>> }> {
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try {
    const count = await internal.sweepIdleSessions();
    return { count, logged: lines.map((line) => JSON.parse(line.replace("[session-eviction] ", "")) as Record<string, unknown>) };
  } finally { console.info = original; }
}

try {
  const created = await agents.create(workspace);
  const sessionId = created.id;
  const first = internal.handles.get(`${key}${sessionId}`);
  assert.ok(first, "A created Session must be in the registry");
  useReply(first.session, "First fixture answer.");
  await first.session.modelRuntime.setRuntimeApiKey(model.provider, "local-fixture-key");
  await agents.prompt(workspace, sessionId, "First fixture prompt.");
  await waitFor(() => first.session.isIdle && first.runtimeState !== "running", "the first turn settles");
  assert.ok(first.session.sessionFile, "The idle eviction needs a Session file to reopen");

  // A connected client keeps the Session loaded past the idle timeout.
  const socket = fakeSocket();
  const disconnect = await agents.connect(workspace, sessionId, socket as never);
  await pause(IDLE_TIMEOUT_MS * 2);
  const connected = await sweep();
  assert.equal(connected.count, 0, "A Session with a connected client stays loaded");
  assert.equal(connected.logged.length, 0);
  assert.equal(internal.handles.get(`${key}${sessionId}`), first);
  disconnect();

  // A running Agent turn keeps the Session loaded past the idle timeout.
  await pause(IDLE_TIMEOUT_MS * 2);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stream = first.session.agent.streamFunction;
  first.session.agent.streamFunction = async (...args) => {
    started.resolve();
    await release.promise;
    return stream(...args);
  };
  const busy = agents.prompt(workspace, sessionId, "Hold this fixture turn.");
  try {
    await Promise.race([started.promise, busy.then(() => assert.fail("The fixture turn did not reach the held stream"))]);
    assert.equal(first.session.isIdle, false);
    const running = await sweep();
    assert.equal(running.count, 0, "A Session with a running turn stays loaded");
    assert.equal(internal.handles.get(`${key}${sessionId}`), first);
  } finally {
    release.resolve();
    await busy;
    first.session.agent.streamFunction = stream;
  }
  await waitFor(() => first.session.isIdle && first.runtimeState !== "running", "the held turn settles");

  // An unused handle is released once the idle timeout passed.
  await pause(IDLE_TIMEOUT_MS * 2);
  const evicted = await sweep();
  assert.equal(evicted.count, 1, "An idle Session is evicted after the timeout");
  assert.equal(internal.handles.get(`${key}${sessionId}`), undefined, "The evicted handle leaves the registry");
  assert.equal(first.closing, true);
  assert.equal(evicted.logged.length, 1, "One eviction writes one structured line");
  assert.equal(evicted.logged[0].sessionId, sessionId);
  assert.equal(evicted.logged[0].workspaceId, workspace.id);
  assert.ok(Number(evicted.logged[0].idleMs) >= IDLE_TIMEOUT_MS, "The log reports the idle duration");
  assert.equal(evicted.logged[0].processes, 0, "The log reports the released MCP server processes");
  assert.deepEqual(await readShutdowns(), [{ reason: "quit" }], "Eviction emits the shutdown sequence once");
  const repeated = await sweep();
  assert.equal(repeated.count, 0, "An evicted Session is not evicted again");
  assert.deepEqual(await readShutdowns(), [{ reason: "quit" }], "A repeated sweep does not repeat the shutdown sequence");

  // Opening the Session again reads it from disk and yields one working handle for concurrent callers.
  const [disconnectA, disconnectB] = await Promise.all([
    agents.connect(workspace, sessionId, fakeSocket() as never),
    agents.connect(workspace, sessionId, fakeSocket() as never),
  ]);
  const reopened = internal.handles.get(`${key}${sessionId}`);
  assert.ok(reopened, "Opening an evicted Session creates a new handle");
  assert.notEqual(reopened, first, "Opening an evicted Session creates a new handle object");
  assert.notEqual(reopened.session, first.session, "Opening an evicted Session creates a new runtime");
  assert.equal(reopened.session.sessionId, sessionId);
  assert.equal(reopened.clients.size, 2, "Concurrent opens share one handle");
  assert.ok(reopened.session.messages.some((message) => message.role === "user" && messageText(message.content).includes("First fixture prompt.")), "The reopened Session reads its history from disk");
  disconnectA();
  disconnectB();

  useReply(reopened.session, "Second fixture answer.");
  await reopened.session.modelRuntime.setRuntimeApiKey(model.provider, "local-fixture-key");
  // A Session opened from disk resolves its stored model through the runtime catalog, so the check
  // selects the fixture model again before the turn.
  await agents.setModel(workspace, sessionId, model.provider, model.id);
  const lastUsedBeforePrompt = reopened.lastUsedAt;
  await pause(5);
  await agents.prompt(workspace, sessionId, "Second fixture prompt.");
  await waitFor(() => reopened.session.isIdle && reopened.runtimeState !== "running", "the second turn settles");
  assert.ok(reopened.lastUsedAt > lastUsedBeforePrompt, "A prompt refreshes the last-used timestamp");
  assert.ok(reopened.session.messages.some((message) => message.role === "assistant" && messageText(message.content).includes("Second fixture answer.")), "The reopened handle runs a turn");

  // The delete path keeps its observable behaviour on top of the shared teardown.
  const deleteSocket = fakeSocket();
  await agents.connect(workspace, sessionId, deleteSocket as never);
  await agents.delete(workspace, sessionId);
  assert.equal(internal.handles.get(`${key}${sessionId}`), undefined, "Delete removes the handle");
  assert.equal(deleteSocket.payloads.some((payload) => payload.type === "session-deleted"), true, "Delete notifies connected clients");
  assert.equal(deleteSocket.closeCode, 1000);
  assert.equal(deleteSocket.closeReason, "Session deleted");
  assert.equal((await readShutdowns()).length, 2, "Delete emits the shutdown sequence once");

  // Workspace close tears down every loaded Session with the same sequence.
  const closing = await agents.create(workspace);
  const closingHandle = internal.handles.get(`${key}${closing.id}`);
  assert.ok(closingHandle, "The Session created before the workspace close is loaded");
  useReply(closingHandle.session, "Closing answer.");
  await closingHandle.session.modelRuntime.setRuntimeApiKey(model.provider, "local-fixture-key");
  await agents.prompt(workspace, closing.id, "Prompt before the workspace close.");
  const closingSocket = fakeSocket();
  await agents.connect(workspace, closing.id, closingSocket as never);
  await agents.closeWorkspace(workspace);
  assert.equal(internal.handles.size, 0, "Workspace close removes its handles");
  assert.equal(closingSocket.closeCode, 1000);
  assert.equal(closingSocket.closeReason, "Workspace closed");
  assert.equal((await readShutdowns()).length, 3, "Workspace close emits the shutdown sequence once per Session");

  // Eviction releases the MCP server child processes of the handle.
  await writeFile(mcpConfigPath, JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [mcpFixture], exposure: "direct", timeout: 5 } } }));
  const withMcp = await agents.create(workspace);
  const mcpHandle = internal.handles.get(`${key}${withMcp.id}`);
  assert.ok(mcpHandle, "The Session with an MCP server is loaded");
  useReply(mcpHandle.session, "MCP answer.");
  await mcpHandle.session.modelRuntime.setRuntimeApiKey(model.provider, "local-fixture-key");
  await waitFor(() => mcpHandle.session.extensionRunner.getAllRegisteredTools().some((tool) => tool.definition.name.startsWith("mcp__probe__")), "the MCP server connects");
  await agents.prompt(workspace, withMcp.id, "Prompt with the MCP server configured.");
  await waitFor(() => mcpHandle.session.isIdle && mcpHandle.runtimeState !== "running", "the MCP turn settles");
  const mcpPid = Number((await readFile(mcpPidFile, "utf8")).trim());
  assert.ok(processAlive(mcpPid), "The MCP server runs before the eviction");
  await pause(IDLE_TIMEOUT_MS * 2);
  const released = await sweep();
  assert.equal(released.count, 1, "The Session with the MCP server is evicted");
  assert.equal(released.logged[0].processes, 1, "The log counts the released MCP server");
  await waitFor(() => !processAlive(mcpPid), "the released MCP server exits");
} finally {
  try { await agents.dispose(); }
  finally { await cleanupTmpDirectory(directory); }
}

console.log("Agent idle eviction checks passed (decision, kept handles, eviction, shutdown event, reopen, delete, workspace close, released MCP server).");
