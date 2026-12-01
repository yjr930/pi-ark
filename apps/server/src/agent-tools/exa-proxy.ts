/**
 * Exa queue proxy: a stdio MCP server Pi-Ark registers instead of connecting to upload.mcp directly.
 *
 * Exa limits requests per second for the whole account: about 3 QPS on the keyless free tier, 10 to 50 QPS
 * on paid plans, and 100 QPS for the contents endpoint. A batch of parallel calls over that limit returns 429.
 * The proxy keeps a first-in-first-out wait queue, spaces requests with a token interval, retries 429 with
 * exponential backoff, lowers its own rate when the upstream throttles and raises it again after successes, so
 * a paid plan runs near its real quota while the free tier stays inside the limit. Every Session starts its own
 * proxy process, so the rate is shared through a state file instead of being applied per process.
 *
 * Configuration comes from the environment of the MCP server entry in `mcp.json`:
 * - `EXA_API_KEY` or the file at `EXA_API_KEY_FILE` (default `PI_ARK_AGENT_DIR/secrets/exa`).
 * - `EXA_PLAN`: `free`, `starter`, `developer`, `growth`, or `auto` (the default once a key exists).
 * - `EXA_INITIAL_QPS`, `EXA_SEARCH_QPS`, `EXA_FETCH_QPS`, `EXA_SEARCH_IN_FLIGHT`, `EXA_FETCH_IN_FLIGHT` override
 *   the plan values.
 */
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { McpClient, StreamableHttpTransport, McpSessionExpiredError } from "@earendil-works/pi-mcp";

const AGENT_DIR = process.env.PI_ARK_AGENT_DIR || join(homedir(), ".pi-ark", "pi-agent");
const UPSTREAM_URL = process.env.EXA_MCP_URL || "https://mcp.exa.ai/mcp";
const API_KEY_FILE = process.env.EXA_API_KEY_FILE || join(AGENT_DIR, "secrets", "exa");
const STATE_PATH = process.env.EXA_PROXY_STATE || join(AGENT_DIR, "exa-proxy", "state.json");
const MAX_ATTEMPTS = Number(process.env.EXA_PROXY_MAX_ATTEMPTS || 4);
const UPSTREAM_TIMEOUT_MS = Number(process.env.EXA_PROXY_UPSTREAM_TIMEOUT_MS || 90_000);
const FALLBACK_PROTOCOL_VERSION = "2025-06-18";
const MAX_BACKOFF_MS = 8_000;
const STATE_TTL_MS = 15 * 60 * 1000;
const LOCK_RETRY_MS = 5;
const LOCK_RETRIES = 400;

interface PlanLimits {
  /** Rate the first call after a cold start or a plan change uses. */
  initialQps: number;
  searchQps: number;
  fetchQps: number;
  searchInFlight: number;
  fetchInFlight: number;
  /** The free tier shares one allowance across search and contents. */
  sharedPools: boolean;
}

// Paid plans give the contents endpoint 100 QPS while search stays at the plan rate, so they use two pools.
const PLANS: Record<string, PlanLimits> = {
  free: { initialQps: 2.4, searchQps: 3, fetchQps: 3, searchInFlight: 1, fetchInFlight: 1, sharedPools: true },
  starter: { initialQps: 8, searchQps: 10, fetchQps: 100, searchInFlight: 8, fetchInFlight: 12, sharedPools: false },
  developer: { initialQps: 20, searchQps: 25, fetchQps: 100, searchInFlight: 12, fetchInFlight: 16, sharedPools: false },
  growth: { initialQps: 40, searchQps: 50, fetchQps: 100, searchInFlight: 16, fetchInFlight: 20, sharedPools: false },
  auto: { initialQps: 10, searchQps: 50, fetchQps: 100, searchInFlight: 16, fetchInFlight: 20, sharedPools: false },
};

const TOOL_NOTE = "\n\nRate limiting: this server queues calls instead of rejecting them. It retries 429 with backoff, so up to 8 parallel calls in one batch are safe. Pass many URLs to web_fetch_exa in one call instead of one call per URL.";

const FALLBACK_TOOLS = [
  {
    name: "web_search_exa",
    description: "Search the web for any topic and get clean, ready-to-use content.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, description: "Natural language search query describing the ideal page." },
        objective: { type: "string", minLength: 1, maxLength: 4096, description: "Goal for this search turn: which documents should rank first and which facts to pull." },
        numResults: { type: "number", description: "Number of search results to return (default: 10)." },
      },
      required: ["query", "objective"],
    },
  },
  {
    name: "web_fetch_exa",
    description: "Read a webpage's full content as clean markdown. Batch multiple URLs in one call.",
    inputSchema: {
      type: "object",
      properties: {
        urls: { type: "array", items: { type: "string" }, description: "URLs to read. Batch multiple URLs in one call." },
        maxCharacters: { type: "number", minimum: 1, description: "Maximum characters to extract per page (default: 3000)." },
      },
      required: ["urls"],
    },
  },
];

function log(...parts: unknown[]): void {
  process.stderr.write(`[exa-proxy] ${parts.join(" ")}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readApiKey(): string {
  const fromEnv = (process.env.EXA_API_KEY || "").trim();
  if (fromEnv) return fromEnv;
  try {
    return readFileSync(API_KEY_FILE, "utf8").trim();
  } catch {
    return "";
  }
}

const API_KEY = readApiKey();
const PLAN_NAME = (process.env.EXA_PLAN || (API_KEY ? "auto" : "free")).toLowerCase();
const PLAN = PLANS[PLAN_NAME] ?? PLANS.free;

if (!PLANS[PLAN_NAME]) log(`unknown EXA_PLAN ${PLAN_NAME}, falling back to free limits`);

const overrides = {
  initialQps: Number(process.env.EXA_INITIAL_QPS || 0) || PLAN.initialQps,
  searchQps: Number(process.env.EXA_SEARCH_QPS || 0) || PLAN.searchQps,
  fetchQps: Number(process.env.EXA_FETCH_QPS || 0) || PLAN.fetchQps,
  searchInFlight: Number(process.env.EXA_SEARCH_IN_FLIGHT || 0) || PLAN.searchInFlight,
  fetchInFlight: Number(process.env.EXA_FETCH_IN_FLIGHT || 0) || PLAN.fetchInFlight,
};

log(`plan=${PLAN_NAME}${API_KEY ? " (api key)" : " (no api key)"} start=${overrides.initialQps}qps search<${overrides.searchQps}qps fetch<${overrides.fetchQps}qps`);

interface PoolLimits {
  initialQps: number;
  maxQps: number;
  inFlight: number;
}

function limitsFor(pool: "fetch" | "search"): PoolLimits {
  if (pool === "fetch") {
    return { initialQps: overrides.initialQps, maxQps: overrides.fetchQps, inFlight: overrides.fetchInFlight };
  }
  return { initialQps: overrides.initialQps, maxQps: overrides.searchQps, inFlight: overrides.searchInFlight };
}

function poolForTool(toolName: string): "shared" | "fetch" | "search" {
  if (PLAN.sharedPools) return "shared";
  return toolName === "web_fetch_exa" ? "fetch" : "search";
}

// The shared pool follows the search allowance, which is the tighter one on every plan.
function configForPool(pool: "shared" | "fetch" | "search"): PoolLimits {
  return limitsFor(pool === "fetch" ? "fetch" : "search");
}

interface PoolState {
  rate: number;
  nextSlotAt: number;
}

interface StateFile {
  plan: string;
  pools: Record<string, PoolState>;
  updatedAt: number;
}

let lockDepth = 0;
let chain: Promise<void> = Promise.resolve();

async function withStateLock<T>(task: () => Promise<T>): Promise<T> {
  await mkdir(dirname(STATE_PATH), { recursive: true });
  const lockPath = `${STATE_PATH}.lock`;
  for (let attempt = 0; attempt < LOCK_RETRIES; attempt += 1) {
    let handle;
    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await sleep(LOCK_RETRY_MS);
      continue;
    }
    try {
      return await task();
    } finally {
      await handle.close().catch(() => undefined);
      await unlink(lockPath).catch(() => undefined);
    }
  }
  throw new Error(`could not lock ${lockPath}`);
}

async function readState(): Promise<StateFile | undefined> {
  try {
    const parsed = JSON.parse(await readFile(STATE_PATH, "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const state = parsed as StateFile;
    if (typeof state.pools !== "object" || state.pools === null) return undefined;
    return state;
  } catch {
    return undefined;
  }
}

async function writeState(state: StateFile): Promise<void> {
  const temporary = `${STATE_PATH}.${process.pid}.${lockDepth}.tmp`;
  lockDepth += 1;
  await writeFile(temporary, `${JSON.stringify(state)}\n`, "utf8");
  await rename(temporary, STATE_PATH);
}

function emptyState(): StateFile {
  return { plan: PLAN_NAME, pools: {}, updatedAt: 0 };
}

function poolState(state: StateFile | undefined, pool: string, limits: PoolLimits): PoolState {
  const now = Date.now();
  const samePlan = state?.plan === PLAN_NAME;
  const updatedAt = Number(state?.updatedAt || 0);
  const stale = !samePlan || !updatedAt || now - updatedAt > STATE_TTL_MS;
  const existing = state?.pools?.[pool];
  if (stale || !existing || !Number.isFinite(existing.rate) || existing.rate <= 0) {
    return { rate: limits.initialQps, nextSlotAt: 0 };
  }
  return { rate: Math.min(existing.rate, limits.maxQps), nextSlotAt: existing.nextSlotAt || 0 };
}

// Take the next send time from the shared state file so every proxy process queues behind the same schedule.
async function reserveSlot(pool: string): Promise<void> {
  const limits = configForPool(pool as "shared" | "fetch" | "search");
  const waitMs = await withStateLock(async () => {
    const state = (await readState()) ?? emptyState();
    const current = poolState(state, pool, limits);
    const now = Date.now();
    const slot = Math.max(now, current.nextSlotAt);
    state.plan = PLAN_NAME;
    state.pools = { ...state.pools, [pool]: { rate: current.rate, nextSlotAt: slot + 1000 / current.rate } };
    state.updatedAt = now;
    await writeState(state);
    return slot - now;
  });
  if (waitMs > 0) await sleep(waitMs);
}

// Raise the rate after successes so a paid plan climbs toward its real quota instead of staying at the start value.
// Only every fifth success writes, so a high quota does not turn every call into a lock contention point.
let successesSinceWrite = 0;

async function recordSuccess(pool: string): Promise<void> {
  successesSinceWrite += 1;
  if (successesSinceWrite < 5) return;
  successesSinceWrite = 0;
  const limits = configForPool(pool as "shared" | "fetch" | "search");
  await withStateLock(async () => {
    const state = (await readState()) ?? emptyState();
    const current = poolState(state, pool, limits);
    state.plan = PLAN_NAME;
    state.pools = { ...state.pools, [pool]: { rate: Math.min(limits.maxQps, current.rate * 1.08), nextSlotAt: current.nextSlotAt } };
    state.updatedAt = Date.now();
    await writeState(state);
  }).catch(() => undefined);
}

// A 429 means the current rate is above the account quota, so halve it before retrying.
async function recordThrottle(pool: string): Promise<void> {
  const limits = configForPool(pool as "shared" | "fetch" | "search");
  const floor = Math.max(0.5, Math.min(limits.maxQps, limits.initialQps) * 0.8);
  await withStateLock(async () => {
    const state = (await readState()) ?? emptyState();
    const current = poolState(state, pool, limits);
    state.plan = PLAN_NAME;
    state.pools = { ...state.pools, [pool]: { rate: Math.max(floor, current.rate * 0.5), nextSlotAt: current.nextSlotAt } };
    state.updatedAt = Date.now();
    await writeState(state);
  }).catch(() => undefined);
  log(`throttled on ${pool}, rate lowered`);
}

// In-flight slots: one on the free tier so requests stay serial, more on paid plans so high quotas can actually run.
class Slots {
  private readonly size: number;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(size: number) {
    this.size = Math.max(1, size);
  }

  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.active += 1;
        resolve(() => {
          this.active -= 1;
          const next = this.waiters.shift();
          if (next) next();
        });
      };
      if (this.active < this.size) grant();
      else this.waiters.push(grant);
    });
  }
}

const slotPools = new Map<string, Slots>();

function slotsFor(pool: string): Slots {
  let slots = slotPools.get(pool);
  if (!slots) {
    slots = new Slots(configForPool(pool as "shared" | "fetch" | "search").inFlight);
    slotPools.set(pool, slots);
  }
  return slots;
}

let upstreamPromise: Promise<McpClient> | undefined;

function resetUpstream(): void {
  upstreamPromise = undefined;
}

function upstream(): Promise<McpClient> {
  upstreamPromise ??= connectUpstream().catch((error: unknown) => {
    resetUpstream();
    throw error;
  });
  return upstreamPromise;
}

async function connectUpstream(): Promise<McpClient> {
  const transport = new StreamableHttpTransport({ url: UPSTREAM_URL, headers: API_KEY ? { "x-api-key": API_KEY } : {} });
  const client = new McpClient({ name: "exa-queue-proxy", version: "1.0.0", requestTimeoutMs: UPSTREAM_TIMEOUT_MS });
  client.onClose(() => resetUpstream());
  await client.connect(transport);
  log(`connected to ${UPSTREAM_URL}`);
  return client;
}

function isRateLimited(error: unknown): boolean {
  const candidate = error as { status?: number; message?: string } | undefined;
  if (candidate?.status === 429) return true;
  return /status 429|rate limit/i.test(String(candidate?.message || ""));
}

function backoffMs(attempt: number): number {
  return Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
}

function rateLimitResult(attempts: number): ToolResult {
  return {
    content: [{
      type: "text",
      text: `Exa returned 429 (rate limit) on every attempt, ${attempts} in total. The proxy already spaced and retried these calls, then lowered its own rate. Wait a few seconds and retry the same call, or lower the number of parallel Exa calls in one batch. If this keeps happening on a paid account, set EXA_PLAN in the exa MCP server config to match the plan. This is a temporary throttle, not an outage.`,
    }],
    isError: true,
  };
}

async function callUpstream(pool: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const release = await slotsFor(pool).acquire();
  try {
    let attempt = 0;
    for (;;) {
      attempt += 1;
      let client: McpClient;
      try {
        client = await upstream();
      } catch (error) {
        if (attempt >= MAX_ATTEMPTS) throw error;
        log(`connect attempt ${attempt} failed: ${(error as Error)?.message || String(error)}`);
        await sleep(backoffMs(attempt));
        continue;
      }
      await reserveSlot(pool);
      try {
        const result = await client.callTool(name, args);
        void recordSuccess(pool);
        return result;
      } catch (error) {
        if (error instanceof McpSessionExpiredError) {
          log("upstream session expired, reconnecting");
          resetUpstream();
          if (attempt >= MAX_ATTEMPTS) throw error;
          continue;
        }
        if (!isRateLimited(error)) throw error;
        await recordThrottle(pool);
        if (attempt >= MAX_ATTEMPTS) {
          log(`429 on ${name} after ${attempt} attempts`);
          return rateLimitResult(attempt);
        }
        const delay = backoffMs(attempt);
        log(`429 on ${name}, retrying in ${delay}ms (attempt ${attempt}/${MAX_ATTEMPTS})`);
        await sleep(delay);
      }
    }
  } finally {
    release();
  }
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

function writeMessage(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function writeResult(id: number | string | null | undefined, result: unknown): void {
  writeMessage({ jsonrpc: "2.0", id, result });
}

function writeError(id: number | string | null | undefined, code: number, message: string): void {
  writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

function withNote(tool: { description?: string; [key: string]: unknown }): { description: string; [key: string]: unknown } {
  return { ...tool, description: `${tool.description ?? ""}${TOOL_NOTE}` };
}

async function listTools(): Promise<Array<{ description: string; [key: string]: unknown }>> {
  try {
    const client = await upstream();
    const tools = await client.listTools();
    if (tools.length > 0) return tools.map((tool) => withNote(tool as { description?: string }));
  } catch (error) {
    log(`listTools failed, using fallback definitions: ${(error as Error)?.message || String(error)}`);
  }
  return FALLBACK_TOOLS.map((tool) => withNote(tool));
}

const EMPTY_LISTS: Record<string, unknown> = {
  "resources/list": { resources: [] },
  "resources/templates/list": { resourceTemplates: [] },
  "prompts/list": { prompts: [] },
};

async function dispatch(message: JsonRpcMessage): Promise<void> {
  const { id, method, params } = message;
  if (typeof method !== "string") return;
  const isNotification = id === undefined || id === null;

  if (method === "initialize") {
    const requested = params?.protocolVersion;
    writeResult(id, {
      protocolVersion: typeof requested === "string" ? requested : FALLBACK_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: "exa", version: "1.0.0" },
    });
    return;
  }
  if (method.startsWith("notifications/")) return;
  if (method === "ping") {
    if (!isNotification) writeResult(id, {});
    return;
  }
  if (method === "tools/list") {
    writeResult(id, { tools: await listTools() });
    return;
  }
  if (method === "tools/call") {
    if (isNotification) return;
    const name = params?.name;
    if (typeof name !== "string") {
      writeError(id, -32602, "tools/call requires a tool name");
      return;
    }
    const rawArgs = params?.arguments;
    const args = typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs) ? rawArgs as Record<string, unknown> : {};
    callUpstream(poolForTool(name), name, args).then(
      (result) => writeResult(id, result),
      (error: unknown) => writeError(id, -32603, (error as Error)?.message || String(error)),
    );
    return;
  }
  if (method in EMPTY_LISTS) {
    if (!isNotification) writeResult(id, EMPTY_LISTS[method]);
    return;
  }
  if (!isNotification) writeError(id, -32601, `Unknown method ${method}`);
}

function handleLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    log("ignored a line that is not JSON");
    return;
  }
  const items = (Array.isArray(parsed) ? parsed : [parsed]) as JsonRpcMessage[];
  chain = chain.then(async () => {
    for (const item of items) {
      if (typeof item !== "object" || item === null) continue;
      try {
        await dispatch(item);
      } catch (error) {
        log(`dispatch failed: ${(error as Error)?.message || String(error)}`);
        if (item.id !== undefined && item.id !== null) writeError(item.id, -32603, (error as Error)?.message || String(error));
      }
    }
  });
}

const reader = createInterface({ input: process.stdin });
reader.on("line", handleLine);
reader.on("close", () => {
  log("stdin closed, shutting down");
  process.exit(0);
});

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
