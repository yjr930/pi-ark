import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseCacheRetention, type CacheRetentionValue } from "./cache-retention.js";
import { ensureWorkspaceState, type WorkspaceDefinition } from "./config.js";

export interface SessionGroup { id: string; name: string }
export type SessionNameSource = "auto" | "user";
export interface SessionMetadata { pinned: boolean; archived: boolean; groups: string[]; cacheRetention?: CacheRetentionValue; modelPreset?: string; nameSource?: SessionNameSource; autoNameTurns?: number[]; autoGroupTurns?: number[]; /** ISO time of the Session's last message activity at which idle compaction was attempted. */ idleCompactActivityAt?: string; updatedAt: string }
export type SessionMetadataPatch = Partial<Pick<SessionMetadata, "pinned" | "archived" | "groups" | "cacheRetention" | "modelPreset" | "nameSource" | "autoNameTurns" | "autoGroupTurns" | "idleCompactActivityAt">>;
interface SessionMetadataStore { version: 2; groups: SessionGroup[]; sessions: Record<string, SessionMetadata> }
const writeQueues = new Map<string, Promise<unknown>>();

/** Checkpoint numbers are the completed turns that automation has already handled. */
export function normalizeAutomationTurns(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((turn): turn is number => Number.isInteger(turn) && turn >= 1 && turn <= 3))].sort((left, right) => left - right);
}

/** Attempt marks are ISO dates of the Session's last message activity; a value that does not parse as a date is dropped. */
export function normalizeIdleCompactActivityAt(value: unknown): string | undefined {
  const milliseconds = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : undefined;
}

function metadataPath(workspace: WorkspaceDefinition): string {
  return join(workspace.path, ".pi-ark", "sessions-meta.json");
}

function normalizeMetadata(value: Partial<SessionMetadata> | undefined): SessionMetadata {
  const retention = parseCacheRetention(value?.cacheRetention);
  const nameSource = value?.nameSource === "auto" || value?.nameSource === "user" ? value.nameSource : undefined;
  const autoNameTurns = normalizeAutomationTurns(value?.autoNameTurns);
  const autoGroupTurns = normalizeAutomationTurns(value?.autoGroupTurns);
  const idleCompactActivityAt = normalizeIdleCompactActivityAt(value?.idleCompactActivityAt);
  return { pinned: Boolean(value?.pinned), archived: Boolean(value?.archived), groups: Array.isArray(value?.groups) ? [...new Set(value.groups.filter((id): id is string => typeof id === "string"))] : [], ...(retention ? { cacheRetention: retention } : {}), ...(typeof value?.modelPreset === "string" && value.modelPreset ? { modelPreset: value.modelPreset } : {}), ...(nameSource ? { nameSource } : {}), ...(autoNameTurns.length ? { autoNameTurns } : {}), ...(autoGroupTurns.length ? { autoGroupTurns } : {}), ...(idleCompactActivityAt ? { idleCompactActivityAt } : {}), updatedAt: typeof value?.updatedAt === "string" ? value.updatedAt : new Date(0).toISOString() };
}

async function readStore(workspace: WorkspaceDefinition): Promise<SessionMetadataStore> {
  await ensureWorkspaceState(workspace);
  try {
    const parsed = JSON.parse(await readFile(metadataPath(workspace), "utf8")) as { groups?: SessionGroup[]; sessions?: Record<string, Partial<SessionMetadata>> };
    return {
      version: 2,
      groups: Array.isArray(parsed.groups) ? parsed.groups.filter((group) => group && typeof group.id === "string" && typeof group.name === "string") : [],
      sessions: Object.fromEntries(Object.entries(parsed.sessions || {}).map(([id, metadata]) => [id, normalizeMetadata(metadata)])),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 2, groups: [], sessions: {} };
    throw error;
  }
}

async function updateStore<T>(workspace: WorkspaceDefinition, update: (store: SessionMetadataStore) => T | Promise<T>): Promise<T> {
  const key = workspace.path;
  const previous = writeQueues.get(key) || Promise.resolve();
  const operation = previous.catch(() => undefined).then(async () => {
    const store = await readStore(workspace);
    const result = await update(store);
    const target = metadataPath(workspace);
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
    await rename(temporary, target);
    return result;
  });
  writeQueues.set(key, operation);
  try { return await operation; }
  finally { if (writeQueues.get(key) === operation) writeQueues.delete(key); }
}

export async function getSessionMetadata(workspace: WorkspaceDefinition): Promise<Record<string, SessionMetadata>> {
  await writeQueues.get(workspace.path)?.catch(() => undefined);
  return (await readStore(workspace)).sessions;
}

export async function setSessionMetadata(workspace: WorkspaceDefinition, sessionId: string, patch: SessionMetadataPatch): Promise<SessionMetadata> {
  return updateStore(workspace, (store) => {
    const previous = normalizeMetadata(store.sessions[sessionId]);
    const metadata = { ...previous, ...patch, groups: patch.groups ? [...new Set(patch.groups)] : previous.groups, ...(patch.autoNameTurns ? { autoNameTurns: normalizeAutomationTurns(patch.autoNameTurns) } : {}), ...(patch.autoGroupTurns ? { autoGroupTurns: normalizeAutomationTurns(patch.autoGroupTurns) } : {}), updatedAt: new Date().toISOString() };
    if (!metadata.cacheRetention) delete metadata.cacheRetention;
    if (!metadata.modelPreset) delete metadata.modelPreset;
    const idleCompactActivityAt = normalizeIdleCompactActivityAt(metadata.idleCompactActivityAt);
    if (idleCompactActivityAt) metadata.idleCompactActivityAt = idleCompactActivityAt;
    else delete metadata.idleCompactActivityAt;
    store.sessions[sessionId] = metadata;
    return metadata;
  });
}

export async function removeSessionMetadata(workspace: WorkspaceDefinition, sessionId: string): Promise<void> {
  await updateStore(workspace, (store) => { delete store.sessions[sessionId]; });
}

export async function listSessionGroups(workspace: WorkspaceDefinition): Promise<SessionGroup[]> {
  await writeQueues.get(workspace.path)?.catch(() => undefined);
  return (await readStore(workspace)).groups;
}

function validateGroupName(store: SessionMetadataStore, inputName: string, exceptId?: string): string {
  const name = inputName?.trim();
  if (!name) throw Object.assign(new Error("Group name is required"), { statusCode: 400 });
  if (store.groups.some((group) => group.id !== exceptId && group.name.toLowerCase() === name.toLowerCase())) throw Object.assign(new Error("A group with this name already exists"), { statusCode: 409 });
  return name;
}

export async function createSessionGroup(workspace: WorkspaceDefinition, inputName: string): Promise<SessionGroup> {
  return updateStore(workspace, (store) => {
    const name = validateGroupName(store, inputName);
    const baseId = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "group";
    let id = baseId;
    let suffix = 2;
    while (store.groups.some((group) => group.id === id)) id = `${baseId}-${suffix++}`;
    const group = { id, name };
    store.groups.push(group);
    return group;
  });
}

export async function renameSessionGroup(workspace: WorkspaceDefinition, groupId: string, inputName: string): Promise<SessionGroup> {
  return updateStore(workspace, (store) => {
    const group = store.groups.find((item) => item.id === groupId);
    if (!group) throw Object.assign(new Error("Unknown session group"), { statusCode: 404 });
    group.name = validateGroupName(store, inputName, groupId);
    return { ...group };
  });
}

export async function deleteSessionGroup(workspace: WorkspaceDefinition, groupId: string): Promise<void> {
  await updateStore(workspace, (store) => {
    if (!store.groups.some((group) => group.id === groupId)) throw Object.assign(new Error("Unknown session group"), { statusCode: 404 });
    store.groups = store.groups.filter((group) => group.id !== groupId);
    for (const metadata of Object.values(store.sessions)) metadata.groups = metadata.groups.filter((id) => id !== groupId);
  });
}

/** Moves a group one position in the sidebar order and returns the new order. */
export async function moveSessionGroup(workspace: WorkspaceDefinition, groupId: string, direction: "up" | "down"): Promise<SessionGroup[]> {
  return updateStore(workspace, (store) => {
    const index = store.groups.findIndex((group) => group.id === groupId);
    if (index < 0) throw Object.assign(new Error("Unknown session group"), { statusCode: 404 });
    const target = direction === "up" ? index - 1 : index + 1;
    if (target >= 0 && target < store.groups.length) {
      const [group] = store.groups.splice(index, 1);
      store.groups.splice(target, 0, group);
    }
    return store.groups.map((group) => ({ ...group }));
  });
}
