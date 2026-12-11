import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSessionList, resetSessionListCache, sessionListCacheStats } from "../apps/server/src/session-list.ts";

const base = Date.UTC(2026, 0, 1, 0, 0, 0);
let clock = base;
const now = () => clock;
const root = await mkdtemp(join(tmpdir(), "pi-ark-session-list-"));
const workspace = join(root, "workspace");
const sessionDir = join(root, "sessions");
await mkdir(workspace, { recursive: true });
await mkdir(sessionDir, { recursive: true });
let entryCounter = 0;
const entryId = () => `entry-${++entryCounter}`;

function header(id: string, cwd = workspace) {
  return { type: "session", version: 3, id, timestamp: new Date(base).toISOString(), cwd };
}

function message(role: "user" | "assistant", text: string, timestamp: number) {
  return { type: "message", id: entryId(), timestamp: new Date(timestamp).toISOString(), message: { role, content: [{ type: "text", text }], timestamp } };
}

function sessionInfo(name: string) {
  return { type: "session_info", id: entryId(), name };
}

async function writeSession(name: string, entries: Array<unknown>) {
  await writeFile(join(sessionDir, `${name}.jsonl`), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
}

try {
  await writeSession("alpha", [header("alpha"), message("assistant", "assistant text", base), message("user", "first user text", base + 1000), sessionInfo(" Older name "), sessionInfo(" Latest name ")]);
  await writeSession("beta", [header("beta"), message("user", "beta first", base + 2000)]);
  await writeSession("foreign", [header("foreign", join(root, "other")), message("user", "foreign text", base + 4000)]);
  await writeSession("long", [header("long"), message("user", "x".repeat(2500), base + 3000)]);

  resetSessionListCache();
  assert.deepEqual(sessionListCacheStats(), { workspaces: 0, files: 0, parsedFiles: 0, statCalls: 0 });

  const cold = await readSessionList(workspace, sessionDir, { now });
  const coldStats = sessionListCacheStats();
  assert.equal(coldStats.parsedFiles, 4, "the cold call parses every file");
  assert.equal(coldStats.statCalls, 4, "the cold call stats every file");
  assert.equal(coldStats.files, 4);
  assert.equal(coldStats.workspaces, 1);
  assert.equal(cold.length, 3, "a file whose header cwd differs is filtered out");
  assert.deepEqual(cold.map((item) => item.id), ["long", "beta", "alpha"], "the list is sorted by modified time descending");
  const alpha = cold.find((item) => item.id === "alpha");
  assert.ok(alpha);
  assert.equal(alpha.name, "Latest name", "the latest session_info name wins");
  assert.equal(alpha.firstMessage, "first user text", "assistant text before the first user message is ignored");
  assert.equal(alpha.messageCount, 2);
  assert.ok(alpha.created instanceof Date);
  assert.ok(alpha.modified instanceof Date);
  assert.equal(alpha.modified.getTime(), base + 1000);
  assert.equal(alpha.cwd, workspace);
  assert.equal("allMessagesText" in alpha, false, "the payload carries no message text");
  assert.equal(cold.some((item) => item.id === "foreign"), false);
  const long = cold.find((item) => item.id === "long");
  assert.ok(long);
  assert.equal(long.firstMessage.length, 2000, "firstMessage is capped at 2000 characters");
  assert.equal(long.firstMessage, "x".repeat(2000));

  const warm = await readSessionList(workspace, sessionDir, { now });
  const warmStats = sessionListCacheStats();
  assert.equal(warmStats.parsedFiles - coldStats.parsedFiles, 0, "an immediate warm call parses no file");
  assert.equal(warmStats.statCalls - coldStats.statCalls, 4, "a warm call only stats the files");
  assert.equal(warm.length, 3);

  await appendFile(join(sessionDir, "alpha.jsonl"), `${JSON.stringify(message("user", "appended text", base + 5000))}\n`);
  const withinInterval = await readSessionList(workspace, sessionDir, { now });
  const withinStats = sessionListCacheStats();
  assert.equal(withinStats.parsedFiles - warmStats.parsedFiles, 0, "a changed file is not re-read inside the refresh interval");
  const staleAlpha = withinInterval.find((item) => item.id === "alpha");
  assert.ok(staleAlpha);
  assert.equal(staleAlpha.messageCount, 2);

  clock = base + 2000;
  const refreshed = await readSessionList(workspace, sessionDir, { now });
  const refreshedStats = sessionListCacheStats();
  assert.equal(refreshedStats.parsedFiles - withinStats.parsedFiles, 1, "only the changed file is re-read after the refresh interval");
  const changedAlpha = refreshed.find((item) => item.id === "alpha");
  assert.ok(changedAlpha);
  assert.equal(changedAlpha.messageCount, 3);
  assert.equal(changedAlpha.modified.getTime(), base + 5000);

  await writeSession("delta", [header("delta"), message("user", "delta first", base + 6000)]);
  const withDelta = await readSessionList(workspace, sessionDir, { now });
  const deltaStats = sessionListCacheStats();
  assert.equal(deltaStats.parsedFiles - refreshedStats.parsedFiles, 1, "a new file is parsed");
  assert.ok(withDelta.some((item) => item.id === "delta"));
  assert.equal(withDelta.length, 4);

  await unlink(join(sessionDir, "beta.jsonl"));
  const withoutBeta = await readSessionList(workspace, sessionDir, { now });
  const deletedStats = sessionListCacheStats();
  assert.equal(deletedStats.parsedFiles - deltaStats.parsedFiles, 0, "a removed file needs no parse");
  assert.equal(withoutBeta.some((item) => item.id === "beta"), false, "a removed file disappears from the list");
  assert.equal(deletedStats.files, 4, "the cache drops the removed file");

  await writeSession("epsilon", [header("epsilon"), message("user", "epsilon first", base + 7000)]);
  const concurrentBefore = sessionListCacheStats();
  const [firstResult, secondResult] = await Promise.all([
    readSessionList(workspace, sessionDir, { now }),
    readSessionList(workspace, sessionDir, { now }),
  ]);
  const concurrentStats = sessionListCacheStats();
  assert.equal(concurrentStats.parsedFiles - concurrentBefore.parsedFiles, 1, "concurrent calls share one scan");
  assert.equal(concurrentStats.statCalls - concurrentBefore.statCalls, 5);
  assert.notEqual(firstResult, secondResult, "concurrent callers receive separate arrays");
  assert.deepEqual(firstResult.map((item) => item.id), secondResult.map((item) => item.id));
  assert.ok(firstResult.some((item) => item.id === "epsilon"));

  for (const name of await readdir(sessionDir)) if (name.endsWith(".jsonl")) await unlink(join(sessionDir, name));
  assert.deepEqual(await readSessionList(workspace, sessionDir, { now }), []);
  assert.deepEqual(sessionListCacheStats(), { workspaces: 0, files: 0, parsedFiles: concurrentStats.parsedFiles, statCalls: concurrentStats.statCalls });

  console.log("session list cache checks passed");
} finally {
  await rm(root, { recursive: true, force: true });
}
