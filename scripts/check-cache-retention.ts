import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-cache-retention-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
process.env.PI_CODING_AGENT_DIR = process.env.PI_ARK_AGENT_DIR;
const workspace = { id: "cache-retention", name: "Cache retention", path: join(directory, "workspace") };
const { loadConfig, saveCacheRetentionPreference } = await import("../apps/server/src/config.ts");
const { applyCacheRetention, cacheRetention, parseCacheRetention } = await import("../apps/server/src/cache-retention.ts");
const { getSessionMetadata, setSessionMetadata } = await import("../apps/server/src/session-metadata.ts");

try {
  await mkdir(process.env.PI_ARK_AGENT_DIR!, { recursive: true });
  await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [workspace] }));

  assert.equal(parseCacheRetention("short"), "short");
  assert.equal(parseCacheRetention("long"), "long");
  assert.equal(parseCacheRetention("none"), undefined);
  assert.equal(parseCacheRetention("Long"), undefined);
  assert.equal(parseCacheRetention(undefined), undefined);

  assert.equal((await loadConfig()).preferences.cacheRetention, "short", "an unset preference reads as short");
  assert.equal(await saveCacheRetentionPreference("long"), "long");
  assert.equal((await loadConfig()).preferences.cacheRetention, "long");
  assert.equal(cacheRetention.getDefault(), "long", "saving the preference updates the running default");
  assert.equal(process.env.PI_CACHE_RETENTION, "long", "the preference replaces the variable pi reads for cache warming");
  assert.equal(JSON.parse(await readFile(join(process.env.PI_ARK_HOME!, "config.json"), "utf8")).preferences.cacheRetention, "long");
  await assert.rejects(() => saveCacheRetentionPreference("none"), (error: NodeJS.ErrnoException & { statusCode?: number }) => error.statusCode === 400);
  assert.equal(cacheRetention.getDefault(), "long", "a rejected value leaves the default untouched");
  assert.equal(await saveCacheRetentionPreference("short"), "short");

  assert.deepEqual(cacheRetention.status("session-a"), { value: "short", source: "default" });
  cacheRetention.setOverride("session-a", "long");
  assert.deepEqual(cacheRetention.status("session-a"), { value: "long", source: "session" });
  assert.equal(cacheRetention.resolve("session-a"), "long");
  assert.deepEqual(cacheRetention.status("session-b"), { value: "short", source: "default" });

  const requests: Array<{ sessionId?: string; cacheRetention?: string } | undefined> = [];
  const runtime = {
    streamSimple: (_model: unknown, _context: unknown, options?: { sessionId?: string; cacheRetention?: string }) => {
      requests.push(options);
      return "stream" as never;
    },
  };
  applyCacheRetention(runtime as never);
  const overrideOptions: { sessionId?: string; cacheRetention?: string } = { sessionId: "session-a" };
  assert.equal(runtime.streamSimple({}, {}, overrideOptions), "stream");
  assert.equal(requests[0]?.cacheRetention, "long", "the Session override reaches the request");
  assert.equal(overrideOptions.cacheRetention, undefined, "the caller's options object is left untouched");
  const compactionOptions: { sessionId?: string; cacheRetention?: string } = { sessionId: "session-a", cacheRetention: "none" };
  runtime.streamSimple({}, {}, compactionOptions);
  assert.equal(requests[1]?.cacheRetention, "none", "an explicit request value wins");
  runtime.streamSimple({}, {}, { sessionId: "session-b" });
  assert.equal(requests[2]?.cacheRetention, "short");
  runtime.streamSimple({}, {}, undefined);
  assert.equal(requests[3]?.cacheRetention, "short");

  cacheRetention.setDefault("long");
  const saved = await setSessionMetadata(workspace, "session-a", { cacheRetention: "long" });
  assert.equal(saved.cacheRetention, "long");
  assert.equal((await getSessionMetadata(workspace))["session-a"].cacheRetention, "long");
  const cleared = await setSessionMetadata(workspace, "session-a", { cacheRetention: undefined });
  assert.equal("cacheRetention" in cleared, false, "an unset patch value drops the stored override");
  assert.equal((await getSessionMetadata(workspace))["session-a"].cacheRetention, undefined);

  await writeFile(join(workspace.path, ".pi-ark", "sessions-meta.json"), JSON.stringify({ version: 2, groups: [], sessions: { "session-c": { pinned: false, archived: false, groups: [], cacheRetention: "none", updatedAt: new Date().toISOString() } } }));
  assert.equal((await getSessionMetadata(workspace))["session-c"].cacheRetention, undefined, "stored values outside short and long are dropped");

  cacheRetention.setDefault("short");
  const { AgentService } = await import("../apps/server/src/agents.ts");
  const { SettingsService } = await import("../apps/server/src/settings.ts");
  const { WorkspaceService } = await import("../apps/server/src/workspaces.ts");
  const settings = await SettingsService.create(directory);
  const agents = new AgentService(settings, new WorkspaceService([workspace]));
  const created = await agents.create(workspace);
  const service = agents as unknown as { handles: Map<string, { clients: Map<unknown, { start: number }>; session: { sessionManager: { appendMessage(message: unknown): unknown } } }>; sendSnapshot(handle: unknown): void };
  const handle = service.handles.get(`${workspace.id}:${created.id}`)!;
  const sent: string[] = [];
  handle.clients.set({ readyState: 1, OPEN: 1, send: (payload: string) => sent.push(payload) }, { start: 0 });
  service.sendSnapshot(handle);
  assert.deepEqual(JSON.parse(sent.at(-1)!).session.cacheRetention, { value: "short", source: "default" }, "a new Session starts on the default");
  handle.session.sessionManager.appendMessage({ role: "user", content: "Persisted session", timestamp: 1 });
  await agents.setCacheRetention(workspace, created.id, "long");
  assert.deepEqual(cacheRetention.status(created.id), { value: "long", source: "session" });
  assert.equal((await getSessionMetadata(workspace))[created.id].cacheRetention, "long");
  const updated = sent.map((payload) => JSON.parse(payload)).findLast((payload) => payload.type === "snapshot");
  assert.deepEqual(updated.session.cacheRetention, { value: "long", source: "session" }, "the Session snapshot reports the override");
  await assert.rejects(() => agents.setCacheRetention(workspace, created.id, "none"), /short or long/);
  await agents.dispose();

  const reopenedSettings = await SettingsService.create(directory);
  const reopened = new AgentService(reopenedSettings, new WorkspaceService([workspace]));
  const reopenedSent: string[] = [];
  await reopened.connect(workspace, created.id, { readyState: 1, OPEN: 1, send: (payload: string) => reopenedSent.push(payload) } as never);
  assert.deepEqual(JSON.parse(reopenedSent.at(-1)!).session.cacheRetention, { value: "long", source: "session" }, "reopening the Session restores its override");
  await reopened.dispose();

  console.log("cache retention checks passed");
} finally {
  await import("node:fs/promises").then(({ rm }) => rm(directory, { recursive: true, force: true }));
}
