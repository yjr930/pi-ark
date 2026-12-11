import { createReadStream, type Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

export interface SessionListInfo {
  id: string;
  cwd: string;
  name?: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
}

interface CachedFile {
  size: number;
  mtimeMs: number;
  parsedAt: number;
  info: SessionListInfo | null;
}

interface DirectoryCache {
  files: Map<string, CachedFile>;
}

interface SessionListOptions {
  now?: () => number;
  fileRefreshIntervalMs?: number;
}

const DEFAULT_FILE_REFRESH_INTERVAL_MS = 1000;
const MAX_CONCURRENT_STATS = 10;
const MAX_FIRST_MESSAGE_CHARS = 2000;
const NO_MESSAGES = "(no messages)";

const caches = new Map<string, DirectoryCache>();
const inflight = new Map<string, Promise<SessionListInfo[]>>();
let parsedFiles = 0;
let statCalls = 0;

export function resetSessionListCache(): void {
  caches.clear();
  inflight.clear();
  parsedFiles = 0;
  statCalls = 0;
}

export function sessionListCacheStats(): { workspaces: number; files: number; parsedFiles: number; statCalls: number } {
  let files = 0;
  for (const directory of caches.values()) files += directory.files.size;
  return { workspaces: caches.size, files, parsedFiles, statCalls };
}

/**
 * Lists the Sessions in one session directory. Each file keeps its parsed summary until its size or
 * mtime changes, and a changed file is re-read only after the refresh interval. Concurrent callers
 * for one directory share a single scan. Message text is never accumulated.
 */
export async function readSessionList(workspacePath: string, sessionDir: string, options: SessionListOptions = {}): Promise<SessionListInfo[]> {
  const directory = resolve(sessionDir);
  const pending = inflight.get(directory);
  if (pending) return pending.then((sessions) => [...sessions]);
  let scan: Promise<SessionListInfo[]>;
  scan = scanDirectory(workspacePath, directory, options).finally(() => {
    if (inflight.get(directory) === scan) inflight.delete(directory);
  });
  inflight.set(directory, scan);
  return scan.then((sessions) => [...sessions]);
}

async function scanDirectory(workspacePath: string, directory: string, options: SessionListOptions): Promise<SessionListInfo[]> {
  const now = options.now ?? Date.now;
  const refreshInterval = options.fileRefreshIntervalMs ?? DEFAULT_FILE_REFRESH_INTERVAL_MS;
  const paths = await listSessionFiles(directory);
  if (paths.length === 0) {
    caches.delete(directory);
    return [];
  }
  const cache = caches.get(directory) ?? { files: new Map<string, CachedFile>() };
  caches.set(directory, cache);
  const present = new Set(paths);
  for (const path of [...cache.files.keys()]) if (!present.has(path)) cache.files.delete(path);
  const stats = await mapWithConcurrency(paths, MAX_CONCURRENT_STATS, async (path) => {
    statCalls++;
    try {
      return { path, stats: await stat(path) };
    } catch {
      return { path, stats: undefined };
    }
  });
  const sessions: SessionListInfo[] = [];
  for (const { path, stats: fileStats } of stats) {
    if (!fileStats) {
      cache.files.delete(path);
      continue;
    }
    let entry = cache.files.get(path);
    if (!entry || entry.size !== fileStats.size || entry.mtimeMs !== fileStats.mtimeMs) {
      const parsedAt = now();
      if (!entry || parsedAt - entry.parsedAt >= refreshInterval) {
        parsedFiles++;
        entry = { size: fileStats.size, mtimeMs: fileStats.mtimeMs, parsedAt, info: await parseSessionFile(path, fileStats) };
        cache.files.set(path, entry);
      }
    }
    if (entry?.info && cwdMatches(entry.info.cwd, workspacePath)) sessions.push(entry.info);
  }
  return sessions.sort((left, right) => right.modified.getTime() - left.modified.getTime());
}

async function listSessionFiles(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory);
    return entries.filter((name) => name.endsWith(".jsonl")).sort((left, right) => right.localeCompare(left)).map((name) => join(directory, name));
  } catch {
    return [];
  }
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await map(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

function parseLine(line: string): Record<string, unknown> | null {
  if (!line.trim()) return null;
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function parseSessionFile(path: string, fileStats: Stats): Promise<SessionListInfo | null> {
  try {
    let header: Record<string, unknown> | undefined;
    let name: string | undefined;
    let messageCount = 0;
    let firstMessage = "";
    let lastActivityTime: number | undefined;
    const stream = createReadStream(path, { encoding: "utf8" });
    try {
      const lines = createInterface({ input: stream, crlfDelay: Infinity });
      for await (const line of lines) {
        const entry = parseLine(line);
        if (!entry) continue;
        if (!header) {
          if (entry.type !== "session") return null;
          header = entry;
          continue;
        }
        if (entry.type === "session_info") {
          name = typeof entry.name === "string" ? entry.name.trim() || undefined : undefined;
          continue;
        }
        if (entry.type !== "message") continue;
        messageCount++;
        const activityTime = messageActivityTime(entry);
        if (activityTime !== undefined) lastActivityTime = Math.max(lastActivityTime ?? 0, activityTime);
        const message = entry.message;
        if (!message || typeof message !== "object") continue;
        const record = message as Record<string, unknown>;
        if (record.role !== "user" && record.role !== "assistant") continue;
        if (record.role !== "user" || firstMessage) continue;
        const text = extractTextContent(record);
        if (!text) continue;
        firstMessage = text.slice(0, MAX_FIRST_MESSAGE_CHARS);
      }
    } finally {
      stream.destroy();
    }
    if (!header) return null;
    const timestamp = header.timestamp;
    const created = new Date(timestamp as string | number);
    const headerTime = created.getTime();
    const modified = typeof lastActivityTime === "number" && lastActivityTime > 0
      ? new Date(lastActivityTime)
      : !Number.isNaN(headerTime)
        ? new Date(headerTime)
        : fileStats.mtime;
    return {
      id: typeof header.id === "string" ? header.id : "",
      cwd: typeof header.cwd === "string" ? header.cwd : "",
      name,
      created,
      modified,
      messageCount,
      firstMessage: firstMessage || NO_MESSAGES,
    };
  } catch {
    return null;
  }
}

function messageActivityTime(entry: Record<string, unknown>): number | undefined {
  const message = entry.message;
  if (!message || typeof message !== "object") return undefined;
  const record = message as Record<string, unknown>;
  if (typeof record.role !== "string" || !("content" in record)) return undefined;
  if (record.role !== "user" && record.role !== "assistant") return undefined;
  if (typeof record.timestamp === "number") return record.timestamp;
  const timestamp = entry.timestamp;
  const time = timestamp === undefined ? Number.NaN : new Date(timestamp as string | number).getTime();
  return Number.isNaN(time) ? undefined : time;
}

function extractTextContent(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block !== null && typeof block === "object" && (block as Record<string, unknown>).type === "text")
    .map((block) => (block as Record<string, unknown>).text)
    .join(" ");
}

function cwdMatches(cwd: string, workspacePath: string): boolean {
  if (!cwd) return false;
  return comparisonKey(cwd) === comparisonKey(workspacePath);
}

function comparisonKey(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}
