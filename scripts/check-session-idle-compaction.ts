import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

// config.ts reads the Pi-Ark home while it loads, so the check sets the environment first.
const directory = await mkdtemp(join(tmpdir(), "pi-ark-idle-compaction-"));
const home = join(directory, "home");
const agentDir = join(home, "pi-agent");
const temp = join(directory, "temp");
Object.assign(process.env, {
  PI_ARK_HOME: home, PI_ARK_AGENT_DIR: agentDir, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
  HOME: home, USERPROFILE: home, TMPDIR: temp, TMP: temp, TEMP: temp,
});

const {
  DEFAULT_IDLE_COMPACT_MAX_MINUTES, DEFAULT_IDLE_COMPACT_MINUTES, MAX_IDLE_COMPACT_MINUTES, MIN_IDLE_COMPACT_MINUTES,
  defaultSessionAutomationSettings, normalizeSessionAutomationSettings, validateSessionAutomationSettings,
} = await import("../apps/server/src/session-automation-settings.ts");
const { getSessionMetadata, normalizeIdleCompactActivityAt, setSessionMetadata } = await import("../apps/server/src/session-metadata.ts");
const {
  IDLE_COMPACTION_ERROR_BACKOFF_MS, idleCompactionAttempted, idleCompactionDue, idleCompactionErrorOutcome, isIdleCompactionCandidate, shouldIdleCompactSession,
} = await import("../apps/server/src/session-idle-compaction.ts");
const { readSessionList, resetSessionListCache } = await import("../apps/server/src/session-list.ts");
const { AgentService } = await import("../apps/server/src/agents.ts");
const { WorkspaceService } = await import("../apps/server/src/workspaces.ts");
const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
const { defaultModelPresetSettings } = await import("../apps/server/src/model-presets.ts");

type IdleCompactionState = Parameters<typeof shouldIdleCompactSession>[0];

const MINUTE = 60_000;
const NOW = 1_700_000_000_000;
const workspace = { id: "idle-compaction", name: "Idle compaction", path: join(directory, "workspace") };

// ---- Settings contract -------------------------------------------------------------------

const defaults = defaultSessionAutomationSettings();
assert.equal(DEFAULT_IDLE_COMPACT_MINUTES, 50);
assert.equal(DEFAULT_IDLE_COMPACT_MAX_MINUTES, 59);
assert.equal(MIN_IDLE_COMPACT_MINUTES, 5);
assert.equal(MAX_IDLE_COMPACT_MINUTES, 1440);
assert.deepEqual(defaults.idleCompact, { enabled: false, minutes: 50, maxMinutes: 59 });
assert.deepEqual(normalizeSessionAutomationSettings(undefined).idleCompact, { enabled: false, minutes: 50, maxMinutes: 59 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: 10, maxMinutes: 20 } }).idleCompact, { enabled: true, minutes: 10, maxMinutes: 20 });
// Missing or invalid fields fall back per field.
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: {} }).idleCompact, { enabled: false, minutes: 50, maxMinutes: 59 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: "yes" } }).idleCompact, { enabled: false, minutes: 50, maxMinutes: 59 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: 4, maxMinutes: 120 } }).idleCompact, { enabled: true, minutes: 50, maxMinutes: 120 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: 1441, maxMinutes: 120 } }).idleCompact, { enabled: true, minutes: 50, maxMinutes: 120 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: 50.5, maxMinutes: 120 } }).idleCompact, { enabled: true, minutes: 50, maxMinutes: 120 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: "60", maxMinutes: 120 } }).idleCompact, { enabled: true, minutes: 50, maxMinutes: 120 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: 10, maxMinutes: 4 } }).idleCompact, { enabled: true, minutes: 10, maxMinutes: 59 });
// A window whose upper limit is not above its lower threshold falls back to the default pair.
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: 80, maxMinutes: 70 } }).idleCompact, { enabled: true, minutes: 50, maxMinutes: 59 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: 60, maxMinutes: 60 } }).idleCompact, { enabled: true, minutes: 50, maxMinutes: 59 });
assert.deepEqual(normalizeSessionAutomationSettings({ idleCompact: { enabled: true, minutes: 1440, maxMinutes: 5 } }).idleCompact, { enabled: true, minutes: 50, maxMinutes: 59 });

const validSettings = { autoName: { enabled: true, prompt: "Name this session." }, autoGroup: { enabled: false }, idleCompact: { enabled: true, minutes: 30, maxMinutes: 90 }, utilityModel: null };
assert.deepEqual(validateSessionAutomationSettings(validSettings), validSettings);
function validationError(value: unknown): Error {
  try { validateSessionAutomationSettings(value); }
  catch (error) { return error as Error; }
  throw new Error("Expected a validation error");
}
assert.match(validationError({ ...validSettings, idleCompact: undefined }).message, /inactive sessions must be on or off/);
assert.equal((validationError({ ...validSettings, idleCompact: undefined }) as Error & { statusCode?: number }).statusCode, 400);
assert.match(validationError({ ...validSettings, idleCompact: { enabled: true, minutes: 30 } }).message, /limit must be an integer from 5 to 1440 minutes/);
assert.match(validationError({ ...validSettings, idleCompact: { enabled: true, minutes: 4, maxMinutes: 90 } }).message, /start must be an integer from 5 to 1440 minutes/);
assert.match(validationError({ ...validSettings, idleCompact: { enabled: true, minutes: 30, maxMinutes: 1441 } }).message, /limit must be an integer from 5 to 1440 minutes/);
assert.match(validationError({ ...validSettings, idleCompact: { enabled: true, minutes: 30.5, maxMinutes: 90 } }).message, /start must be an integer/);
assert.match(validationError({ ...validSettings, idleCompact: { enabled: true, minutes: 60, maxMinutes: 60 } }).message, /limit must be greater than its start/);
assert.match(validationError({ ...validSettings, idleCompact: { enabled: true, minutes: 90, maxMinutes: 60 } }).message, /limit must be greater than its start/);
assert.match(validationError({ ...validSettings, idleCompact: { enabled: "yes", minutes: 30, maxMinutes: 90 } }).message, /must be on or off/);

// ---- Window, attempt mark and candidate filter -------------------------------------------

assert.equal(idleCompactionDue(new Date(NOW - 50 * MINUTE - 1), NOW, 50, 59), true, "Just inside the lower bound");
assert.equal(idleCompactionDue(new Date(NOW - 50 * MINUTE), NOW, 50, 59), true, "The lower bound is inclusive");
assert.equal(idleCompactionDue(new Date(NOW - (50 * MINUTE - 1)), NOW, 50, 59), false, "Below the lower bound");
assert.equal(idleCompactionDue(new Date(NOW - (59 * MINUTE - 1)), NOW, 50, 59), true, "Just below the upper bound");
assert.equal(idleCompactionDue(new Date(NOW - 59 * MINUTE), NOW, 50, 59), false, "The upper bound is exclusive");
assert.equal(idleCompactionDue(new Date(NOW - 60 * MINUTE), NOW, 50, 59), false, "An expired prompt cache is left alone");

function compactionState(overrides: Partial<IdleCompactionState> = {}): IdleCompactionState {
  return {
    idle: true, compacting: false, bashRunning: false, runtimeRunning: false, activeOperations: 0, queueLength: 0,
    pendingMessages: 0, pendingQuestions: 0, pendingApprovals: 0, subagentActive: false, closing: false, resourceReloading: false,
    modifiedAt: new Date(NOW - 55 * MINUTE), minutes: 50, maxMinutes: 59, now: NOW,
    ...overrides,
  };
}

assert.equal(shouldIdleCompactSession(compactionState()), true, "An idle Session inside the window is compactable");
assert.equal(shouldIdleCompactSession(compactionState({ modifiedAt: new Date(NOW - (50 * MINUTE - 1)) })), false, "One millisecond below the window is not compactable");
assert.equal(shouldIdleCompactSession(compactionState({ modifiedAt: new Date(NOW - 50 * MINUTE) })), true, "The start of the window is compactable");
assert.equal(shouldIdleCompactSession(compactionState({ modifiedAt: new Date(NOW - (59 * MINUTE - 1)) })), true, "One millisecond below the upper bound is compactable");
assert.equal(shouldIdleCompactSession(compactionState({ modifiedAt: new Date(NOW - 59 * MINUTE) })), false, "The upper bound is not compactable");
assert.equal(shouldIdleCompactSession(compactionState({ idle: false })), false, "Agent work in progress blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ compacting: true })), false, "A running compaction blocks another one");
assert.equal(shouldIdleCompactSession(compactionState({ bashRunning: true })), false, "A running bash command blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ runtimeRunning: true })), false, "A running runtime status blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ activeOperations: 1 })), false, "An active operation blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ queueLength: 1 })), false, "A queued message blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ pendingMessages: 1 })), false, "A pending Session message blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ pendingQuestions: 1 })), false, "A pending question blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ pendingApprovals: 1 })), false, "A pending approval blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ subagentActive: true })), false, "Subagent work blocks compaction");
assert.equal(shouldIdleCompactSession(compactionState({ closing: true })), false, "A closing handle is not compacted");
assert.equal(shouldIdleCompactSession(compactionState({ resourceReloading: true })), false, "A resource reload blocks compaction");

const modified = new Date(NOW);
assert.equal(idleCompactionAttempted(modified.toISOString(), modified), true);
assert.equal(idleCompactionAttempted(new Date(NOW - 1).toISOString(), modified), false);
assert.equal(idleCompactionAttempted(undefined, modified), false);

assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE), messageCount: 2, archived: false, subagent: false, now: NOW, minutes: 50, maxMinutes: 59 }), true);
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE), messageCount: 0, archived: false, subagent: false, now: NOW, minutes: 50, maxMinutes: 59 }), false, "An empty Session file is skipped");
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE), messageCount: 2, archived: true, subagent: false, now: NOW, minutes: 50, maxMinutes: 59 }), false, "An archived Session is skipped");
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE), messageCount: 2, archived: false, subagent: true, now: NOW, minutes: 50, maxMinutes: 59 }), false, "A subagent Session is skipped");
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE), messageCount: 2, archived: false, subagent: false, mark: new Date(NOW - 55 * MINUTE).toISOString(), now: NOW, minutes: 50, maxMinutes: 59 }), false, "An attempted activity time is skipped");
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 49 * MINUTE), messageCount: 2, archived: false, subagent: false, now: NOW, minutes: 50, maxMinutes: 59 }), false, "A Session before the window is skipped");
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 59 * MINUTE), messageCount: 2, archived: false, subagent: false, now: NOW, minutes: 50, maxMinutes: 59 }), false, "A Session past the window is skipped");
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE), messageCount: 2, archived: false, subagent: false, failedAt: NOW - MINUTE, now: NOW, minutes: 50, maxMinutes: 59 }), false, "A recent failure backs off");
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE), messageCount: 2, archived: false, subagent: false, failedAt: NOW - IDLE_COMPACTION_ERROR_BACKOFF_MS, now: NOW, minutes: 50, maxMinutes: 59 }), true, "The backoff ends after its interval");
const previousMark = new Date(NOW - 55 * MINUTE).toISOString();
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE), messageCount: 4, archived: false, subagent: false, mark: previousMark, now: NOW, minutes: 50, maxMinutes: 59 }), false, "An unchanged activity time stays attempted");
assert.equal(isIdleCompactionCandidate({ modifiedAt: new Date(NOW - 55 * MINUTE + 1), messageCount: 4, archived: false, subagent: false, mark: previousMark, now: NOW, minutes: 50, maxMinutes: 59 }), true, "A message after the last compaction makes the Session eligible again");

assert.equal(idleCompactionErrorOutcome("Nothing to compact (session too small)"), "nothing");
assert.equal(idleCompactionErrorOutcome("Compaction failed: Already compacted"), "nothing");
assert.equal(idleCompactionErrorOutcome("Summarization failed: terminated"), "error");

// ---- Fixture files -----------------------------------------------------------------------

const model: Model<"openai-completions"> = {
  provider: "openai", id: "idle-compaction-fixture", name: "Idle compaction fixture", api: "openai-completions",
  baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 10_000,
};
const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const shutdownLog = join(directory, "shutdowns.jsonl");

async function writePreferences(idleCompact: { enabled: boolean; minutes: number; maxMinutes: number }): Promise<void> {
  await writeFile(join(home, "config.json"), JSON.stringify({
    tls: { keyPath: "fixture-key", certPath: "fixture-cert" }, auth: { username: "fixture", passwordHash: "fixture" },
    workspaces: [workspace],
    preferences: { sessionAutomation: { autoName: { enabled: false }, autoGroup: { enabled: false }, idleCompact } },
  }));
}

await Promise.all([mkdir(join(agentDir, "extensions"), { recursive: true }), mkdir(temp, { recursive: true }), mkdir(workspace.path, { recursive: true })]);
await Promise.all([
  writePreferences({ enabled: true, minutes: 50, maxMinutes: 59 }),
  writeFile(join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: true, keepRecentTokens: 1 } })),
  writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { openai: { baseUrl: model.baseUrl, api: model.api, apiKey: "local-fixture-key", models: [model] } } })),
  writeFile(join(agentDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "local-fixture-key" } })),
  // The extension reports every `session_shutdown` of a Session runtime to a file.
  writeFile(join(agentDir, "extensions", "shutdown.ts"), `import { appendFileSync } from "node:fs";
export default function (pi: any) {
  pi.on("session_shutdown", (event: any) => { appendFileSync(${JSON.stringify(shutdownLog)}, JSON.stringify({ reason: event.reason }) + "\\n"); });
}
`),
]);

// ---- Persisted attempt mark --------------------------------------------------------------

const markSession = "mark-session";
const mark = new Date(NOW).toISOString();
await setSessionMetadata(workspace, markSession, { idleCompactActivityAt: mark });
assert.equal((await getSessionMetadata(workspace))[markSession].idleCompactActivityAt, mark);
await setSessionMetadata(workspace, markSession, { idleCompactActivityAt: "2024-02-29T12:34:56+02:00" });
assert.equal((await getSessionMetadata(workspace))[markSession].idleCompactActivityAt, "2024-02-29T10:34:56.000Z");
await setSessionMetadata(workspace, markSession, { idleCompactActivityAt: "not a date" });
assert.equal((await getSessionMetadata(workspace))[markSession].idleCompactActivityAt, undefined);
await setSessionMetadata(workspace, markSession, { idleCompactActivityAt: mark });
await setSessionMetadata(workspace, markSession, { idleCompactActivityAt: undefined });
assert.equal((await getSessionMetadata(workspace))[markSession].idleCompactActivityAt, undefined, "An explicit undefined clears the mark");
assert.equal(normalizeIdleCompactActivityAt(1234567890), new Date(1234567890).toISOString());

// ---- AgentService integration ------------------------------------------------------------

function fixtureStream(): ReturnType<typeof createAssistantMessageEventStream> {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant", api: model.api, provider: model.provider, model: model.id,
    content: [{ type: "text", text: "Fixture response text for the idle compaction check." }],
    usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now(),
  };
  stream.push({ type: "done", reason: "stop", message });
  stream.end();
  return stream;
}

/** A summarization response that settles only when the compaction abort signal fires. */
function pendingStream(signal: AbortSignal | undefined, started: () => void): ReturnType<typeof createAssistantMessageEventStream> {
  const stream = createAssistantMessageEventStream();
  const finish = () => {
    const message: AssistantMessage = {
      role: "assistant", api: model.api, provider: model.provider, model: model.id,
      content: [], usage: structuredClone(usage), stopReason: "aborted", timestamp: Date.now(),
    };
    stream.push({ type: "error", reason: "aborted", error: message });
    stream.end();
  };
  if (signal?.aborted) finish();
  else signal?.addEventListener("abort", finish, { once: true });
  started();
  return stream;
}

/** While set, the next summarization request stays pending until its abort signal fires. */
let pendingSummary: { started: () => void } | undefined;

// The fixture runtime answers both Agent turns and compaction summaries without a network call.
const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json") });
Object.assign(runtime, { streamSimple: (_requestModel: unknown, _context: unknown, options?: { signal?: AbortSignal }) => {
  if (pendingSummary) return pendingStream(options?.signal, pendingSummary.started);
  return fixtureStream();
} });

const settings = {
  modelRuntime: runtime,
  getSessionModelConfiguration: async () => ({ model, scopedModels: [] }),
  getModelContextWindow: () => model.contextWindow,
  resolveModel: async () => model,
  getModelPresets: async () => defaultModelPresetSettings(),
};
const agents = new AgentService(settings as never, new WorkspaceService([workspace]));
interface HandleView { session: AgentSession; clients: Map<unknown, unknown>; closing?: boolean; runtimeState: string }
const internal = agents as unknown as {
  handles: Map<string, HandleView>;
  idleCompactingHandle?: HandleView;
  sweepIdleCompactions(): Promise<number>;
  runIdleCompactionSweep(): void;
};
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

/** Fails the check instead of waiting forever for a promise that shutdown must settle. */
function withTimeout<T>(promise: Promise<T>, milliseconds: number, description: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out: ${description}`)), milliseconds);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

function fakeSocket() {
  const socket = {
    readyState: 1, OPEN: 1, payloads: [] as Array<{ type?: string }>,
    send: (payload: string) => { socket.payloads.push(JSON.parse(payload) as { type?: string }); },
    close: () => { socket.readyState = 3; },
  };
  return socket;
}

async function readEntries(path: string): Promise<Array<Record<string, unknown>>> {
  const content = await readFile(path, "utf8");
  return content.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Record<string, unknown>);
}

function compactionEntries(entries: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return entries.filter((entry) => entry.type === "compaction");
}

async function shutdownCount(): Promise<number> {
  try { return (await readFile(shutdownLog, "utf8")).split("\n").filter(Boolean).length; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

/** Rewrites the message timestamps of a Session file so the Session counts as inactive. */
async function ageSessionFile(path: string, ageMs: number): Promise<number> {
  const cutoff = Date.now() - ageMs;
  const entries = await readEntries(path);
  const aged = entries.map((entry) => {
    const message = entry.message;
    if (entry.type === "message" && message && typeof message === "object" && typeof (message as Record<string, unknown>).timestamp === "number") {
      (message as Record<string, unknown>).timestamp = cutoff;
    }
    return JSON.stringify(entry);
  });
  await writeFile(path, aged.join("\n") + "\n");
  // The Session list caches parsed files by size and modification time.
  resetSessionListCache();
  return cutoff;
}

async function sweep(): Promise<{ count: number; logged: Array<Record<string, unknown>> }> {
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try {
    const count = await internal.sweepIdleCompactions();
    return { count, logged: lines.filter((line) => line.startsWith("[idle-compaction] ")).map((line) => JSON.parse(line.slice("[idle-compaction] ".length)) as Record<string, unknown>) };
  } finally { console.info = original; }
}

/** Creates a Session with one completed turn and releases its runtime, leaving the Session file. */
async function createInactiveSession(prompt: string): Promise<{ id: string; file: string }> {
  const created = await agents.create(workspace);
  const handle = internal.handles.get(`${key}${created.id}`);
  assert.ok(handle, "A created Session is loaded");
  await agents.prompt(workspace, created.id, prompt);
  await waitFor(() => handle.session.isIdle && handle.runtimeState !== "running", "the fixture turn settles");
  const file = handle.session.sessionFile;
  assert.ok(file, "The fixture Session has a Session file");
  await agents.closeWorkspace(workspace);
  assert.equal(internal.handles.size, 0, "The workspace close releases the fixture runtime");
  return { id: created.id, file };
}

let disposed = false;
try {
  // A Session file inside the window is opened, compacted and released.
  const first = await createInactiveSession("First fixture prompt for idle compaction.");
  const agedAt = await ageSessionFile(first.file, 55 * MINUTE);
  const shutdownsBefore = await shutdownCount();
  const compacted = await sweep();
  assert.equal(compacted.count, 1, "The inactive Session is compacted");
  assert.equal(compacted.logged.length, 1, "One attempt writes one structured line");
  assert.equal(compacted.logged[0].workspaceId, workspace.id);
  assert.equal(compacted.logged[0].sessionId, first.id);
  assert.equal(compacted.logged[0].outcome, "compacted");
  assert.ok(Number(compacted.logged[0].idleMs) >= 55 * MINUTE, "The log reports the inactivity duration");
  assert.equal(typeof compacted.logged[0].tokensBefore, "number");
  assert.equal(typeof compacted.logged[0].estimatedTokensAfter, "number");
  assert.equal(internal.handles.size, 0, "The sweep releases the runtime it opened");
  assert.equal(await shutdownCount(), shutdownsBefore + 1, "The release runs the shared Session teardown");
  let entries = await readEntries(first.file);
  assert.equal(compactionEntries(entries).length, 1, "The compaction entry is written");
  assert.ok(entries.some((entry) => entry.type === "custom" && entry.customType === "pi-ark.compaction-timing"), "The shared path records the compaction timing");
  const compactionIndex = entries.findLastIndex((entry) => entry.type === "compaction");
  assert.equal(entries.slice(compactionIndex + 1).filter((entry) => entry.type === "message").length, 0, "The retained messages stay before the compaction entry");
  const firstMark = (await getSessionMetadata(workspace))[first.id].idleCompactActivityAt;
  assert.equal(firstMark, new Date(agedAt).toISOString(), "The attempt mark is the attempted activity time");

  // The unchanged file is neither opened nor compacted again.
  const repeated = await sweep();
  assert.equal(repeated.count, 0);
  assert.equal(repeated.logged.length, 0, "The attempt mark prevents a second attempt");
  assert.equal(internal.handles.size, 0);
  assert.equal(compactionEntries(await readEntries(first.file)).length, 1);

  // Without a mark the branch check still skips a Session that has nothing after its compaction.
  await setSessionMetadata(workspace, first.id, { idleCompactActivityAt: undefined });
  const nothing = await sweep();
  assert.equal(nothing.count, 0, "A compacted Session reports no compaction");
  assert.equal(nothing.logged.length, 1);
  assert.equal(nothing.logged[0].outcome, "nothing");
  assert.equal(internal.handles.size, 0, "The opened runtime is released again");
  assert.equal(compactionEntries(await readEntries(first.file)).length, 1, "A compacted Session is not compacted twice");
  assert.equal((await getSessionMetadata(workspace))[first.id].idleCompactActivityAt, new Date(agedAt).toISOString(), "The branch check records the attempt");
  const afterNothing = await sweep();
  assert.equal(afterNothing.logged.length, 0, "The branch check mark prevents another open");

  // A Session past the upper limit is left unchanged.
  const stale = await createInactiveSession("Fixture prompt for a Session past the window.");
  await ageSessionFile(stale.file, 60 * MINUTE);
  const expired = await sweep();
  assert.equal(expired.count, 0);
  assert.equal(expired.logged.length, 0, "A Session past the upper limit is not attempted");
  assert.equal(internal.handles.size, 0, "A Session past the upper limit is not opened");
  assert.equal(compactionEntries(await readEntries(stale.file)).length, 0, "A Session past the upper limit keeps its context");

  // A loaded Session with a connected client is compacted in place.
  const loaded = await agents.create(workspace);
  const loadedHandle = internal.handles.get(`${key}${loaded.id}`);
  assert.ok(loadedHandle, "The loaded fixture Session is in the registry");
  await agents.prompt(workspace, loaded.id, "Fixture prompt for a loaded Session.");
  await waitFor(() => loadedHandle.session.isIdle && loadedHandle.runtimeState !== "running", "the loaded turn settles");
  const loadedFile = loadedHandle.session.sessionFile;
  assert.ok(loadedFile, "The loaded fixture Session has a Session file");
  const socket = fakeSocket();
  const disconnect = await agents.connect(workspace, loaded.id, socket as never);
  await ageSessionFile(loadedFile, 55 * MINUTE);
  const inPlace = await sweep();
  assert.equal(inPlace.count, 1, "A loaded Session is compacted in place");
  assert.equal(inPlace.logged[0].outcome, "compacted");
  assert.equal(internal.handles.get(`${key}${loaded.id}`), loadedHandle, "A loaded Session keeps its runtime");
  assert.equal(loadedHandle.clients.size, 1, "A connected client keeps the runtime loaded");
  assert.equal(compactionEntries(await readEntries(loadedFile)).length, 1);
  disconnect();

  // The switch disables the sweep.
  await writePreferences({ enabled: false, minutes: 50, maxMinutes: 59 });
  const disabled = await createInactiveSession("Fixture prompt for the disabled sweep.");
  await ageSessionFile(disabled.file, 55 * MINUTE);
  const off = await sweep();
  assert.equal(off.count, 0);
  assert.equal(off.logged.length, 0, "A disabled sweep performs nothing");
  assert.equal(internal.handles.size, 0, "A disabled sweep opens no Session");
  assert.equal(compactionEntries(await readEntries(disabled.file)).length, 0, "A disabled sweep leaves the context unchanged");

  // The shared route validation rejects a window that is not a range.
  assert.throws(() => validateSessionAutomationSettings({ ...validSettings, idleCompact: { enabled: true, minutes: 5, maxMinutes: 5 } }), /limit must be greater than its start/);

  // Shutdown bounds the sweep: an in-flight compaction is aborted and no Session starts afterwards.
  await writePreferences({ enabled: true, minutes: 50, maxMinutes: 59 });
  // Take the Session of the disabled switch out of the window, so the abortable Session is the only
  // candidate of the shutdown sweep.
  await ageSessionFile(disabled.file, 60 * MINUTE);
  const abortable = await createInactiveSession("Fixture prompt for the aborted compaction.");
  await ageSessionFile(abortable.file, 55 * MINUTE);
  const started = Promise.withResolvers<void>();
  pendingSummary = { started: () => started.resolve() };
  const shutdownLines: string[] = [];
  const originalInfo = console.info;
  console.info = (...args: unknown[]) => { shutdownLines.push(args.map(String).join(" ")); };
  let shutdownLogged: Array<Record<string, unknown>> = [];
  try {
    internal.runIdleCompactionSweep();
    await withTimeout(started.promise, 15_000, "the idle compaction starts its summarization request");
    const tracked = internal.idleCompactingHandle;
    assert.ok(tracked, "The sweep tracks the handle of its running compaction");
    assert.equal(tracked.session.sessionId, abortable.id, "The tracked handle belongs to the compacted Session");
    await withTimeout(agents.dispose(), 15_000, "dispose settles while an idle compaction is in flight");
    disposed = true;
    assert.equal(internal.idleCompactingHandle, undefined, "The aborted compaction clears the tracked handle");
    shutdownLogged = shutdownLines.filter((line) => line.startsWith("[idle-compaction] ")).map((line) => JSON.parse(line.slice("[idle-compaction] ".length)) as Record<string, unknown>);
  } finally {
    console.info = originalInfo;
    pendingSummary = undefined;
  }
  assert.equal(shutdownLogged.length, 1, "The aborted attempt writes one structured line");
  assert.equal(shutdownLogged[0].outcome, "error", "The aborted compaction is reported as an error");
  assert.equal(compactionEntries(await readEntries(abortable.file)).length, 0, "An aborted compaction writes no compaction entry");
  assert.equal((await getSessionMetadata(workspace))[abortable.id]?.idleCompactActivityAt, undefined, "An aborted compaction writes no attempt mark");

  // A sweep after dispose performs nothing, although the Session file is inside the window.
  const sessionDir = join(workspace.path, ".pi-ark", "sessions");
  const stillListed = (await readSessionList(workspace.path, sessionDir)).find((entry) => entry.id === abortable.id);
  assert.ok(stillListed, "The Session file inside the window is still listed");
  const abortedIdleMs = Date.now() - stillListed.modified.getTime();
  assert.ok(abortedIdleMs >= 50 * MINUTE && abortedIdleMs < 59 * MINUTE, "The Session file is still inside the configured window");
  const afterDispose = await sweep();
  assert.equal(afterDispose.count, 0, "A disposed service compacts nothing");
  assert.equal(afterDispose.logged.length, 0, "A disposed service logs no attempt");
  assert.equal(internal.handles.size, 0, "A disposed service opens no Session");
  assert.equal(compactionEntries(await readEntries(abortable.file)).length, 0, "A disposed sweep leaves the context unchanged");
} finally {
  try {
    if (!disposed) await withTimeout(agents.dispose(), 15_000, "dispose settles at the end of the check");
  } catch { /* the check already failed */ }
  finally { await cleanupTmpDirectory(directory); }
}

console.log("Session idle compaction checks passed (settings window, normalization, validation, guards, attempt mark, sweep, no repeat, loaded Session, disabled switch, aborted shutdown, disposed sweep).");
