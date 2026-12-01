import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureWorkspaceState, loadApprovalSettings, normalizeApprovalSettings, type ApprovalSettings, type WorkspaceDefinition } from "./config.js";
import { normalizeDeleteCommandDenyMessage, parseDeleteCommandApprovalMode } from "./tool-approvals.js";

export interface ApprovalSettingsView {
  global: ApprovalSettings;
  override: ApprovalSettings | null;
  effective: ApprovalSettings;
}

interface WorkspaceSettingsFile {
  version?: number;
  approvals?: unknown;
  [key: string]: unknown;
}

const writeQueues = new Map<string, Promise<unknown>>();

function settingsPath(workspace: WorkspaceDefinition): string {
  return join(workspace.path, ".pi-ark", "settings.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readSettingsFile(workspace: WorkspaceDefinition): Promise<WorkspaceSettingsFile | undefined> {
  try {
    const parsed = JSON.parse(await readFile(settingsPath(workspace), "utf8")) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeSettingsFile(workspace: WorkspaceDefinition, file: WorkspaceSettingsFile): Promise<void> {
  await ensureWorkspaceState(workspace);
  const target = settingsPath(workspace);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, target);
}

async function updateSettingsFile<T>(workspace: WorkspaceDefinition, update: (file: WorkspaceSettingsFile) => Promise<T>): Promise<T> {
  const key = workspace.path;
  const previous = writeQueues.get(key) || Promise.resolve();
  const operation = previous.catch(() => undefined).then(async () => {
    const file = await readSettingsFile(workspace) ?? {};
    return update(file);
  });
  writeQueues.set(key, operation);
  try { return await operation; }
  finally { if (writeQueues.get(key) === operation) writeQueues.delete(key); }
}

/** A missing or null approvals object means the workspace inherits the global setting. */
export async function loadWorkspaceApprovalSettings(workspace: WorkspaceDefinition): Promise<ApprovalSettings | undefined> {
  await writeQueues.get(workspace.path)?.catch(() => undefined);
  const file = await readSettingsFile(workspace);
  if (!file || !Object.hasOwn(file, "approvals") || file.approvals === null) return undefined;
  return normalizeApprovalSettings(file.approvals);
}

export async function loadEffectiveApprovalSettings(workspace: WorkspaceDefinition): Promise<ApprovalSettings> {
  const global = await loadApprovalSettings();
  const override = await loadWorkspaceApprovalSettings(workspace).catch(() => undefined);
  return override ?? global;
}

export async function getApprovalSettingsView(workspace: WorkspaceDefinition): Promise<ApprovalSettingsView> {
  const global = await loadApprovalSettings();
  const override = await loadWorkspaceApprovalSettings(workspace) ?? null;
  return { global, override, effective: override ?? global };
}

export async function saveWorkspaceApprovalSettings(workspace: WorkspaceDefinition, input: unknown): Promise<ApprovalSettingsView> {
  if (!isRecord(input)) throw Object.assign(new Error("Invalid workspace approval settings"), { statusCode: 400 });
  if (typeof input.useGlobal !== "boolean") throw Object.assign(new Error("useGlobal must be a boolean"), { statusCode: 400 });
  let override: ApprovalSettings | undefined;
  if (!input.useGlobal) {
    const mode = parseDeleteCommandApprovalMode(input.deleteCommands);
    if (!mode) throw Object.assign(new Error("deleteCommands must be on, off, or deny"), { statusCode: 400 });
    if (typeof input.deleteCommandsDenyMessage !== "string") throw Object.assign(new Error("deleteCommandsDenyMessage must be a string"), { statusCode: 400 });
    const message = normalizeDeleteCommandDenyMessage(input.deleteCommandsDenyMessage);
    if (!message) throw Object.assign(new Error("deleteCommandsDenyMessage must not be empty"), { statusCode: 400 });
    override = { deleteCommands: mode, deleteCommandsDenyMessage: message };
  }
  await updateSettingsFile(workspace, async (file) => {
    if (input.useGlobal) {
      if (!Object.hasOwn(file, "approvals")) return;
      delete file.approvals;
    } else {
      file.version = typeof file.version === "number" ? file.version : 1;
      file.approvals = override;
    }
    await writeSettingsFile(workspace, file);
  });
  return getApprovalSettingsView(workspace);
}
