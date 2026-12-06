import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-approval-settings-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
process.env.PI_CODING_AGENT_DIR = process.env.PI_ARK_AGENT_DIR;
const workspace = { id: "approval-settings", name: "Approval settings", path: join(directory, "workspace") };
const { normalizeApprovalSettings, saveApprovalSettings } = await import("../apps/server/src/config.ts");
const { getApprovalSettingsView, loadEffectiveApprovalSettings, loadWorkspaceApprovalSettings, saveWorkspaceApprovalSettings } = await import("../apps/server/src/approval-settings.ts");
const { DEFAULT_DELETE_COMMAND_DENY_MESSAGE } = await import("../apps/server/src/tool-approvals.ts");

const defaults = { deleteCommands: "on", deleteCommandsDenyMessage: DEFAULT_DELETE_COMMAND_DENY_MESSAGE };
const settingsFile = join(workspace.path, ".pi-ark", "settings.json");

try {
  await mkdir(process.env.PI_ARK_AGENT_DIR!, { recursive: true });
  await mkdir(join(workspace.path, ".pi-ark"), { recursive: true });
  await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [workspace] }));
  await writeFile(settingsFile, JSON.stringify({ version: 1, other: { keep: true } }));

  assert.deepEqual(normalizeApprovalSettings(undefined), defaults);
  assert.deepEqual(normalizeApprovalSettings({ deleteCommands: false }), { ...defaults, deleteCommands: "off" });
  assert.deepEqual(await getApprovalSettingsView(workspace), { global: defaults, override: null, effective: defaults });

  await saveApprovalSettings({ deleteCommands: "deny", deleteCommandsDenyMessage: "global denial" });
  const globalView = await getApprovalSettingsView(workspace);
  assert.deepEqual(globalView.global, { deleteCommands: "deny", deleteCommandsDenyMessage: "global denial" });
  assert.equal(globalView.override, null);
  assert.deepEqual(globalView.effective, globalView.global);

  const savedOverride = await saveWorkspaceApprovalSettings(workspace, { useGlobal: false, deleteCommands: "off", deleteCommandsDenyMessage: "workspace override" });
  assert.equal(savedOverride.override?.deleteCommands, "off");
  assert.deepEqual(await loadWorkspaceApprovalSettings(workspace), { deleteCommands: "off", deleteCommandsDenyMessage: "workspace override" });
  assert.deepEqual(await loadEffectiveApprovalSettings(workspace), { deleteCommands: "off", deleteCommandsDenyMessage: "workspace override" });
  const stored = JSON.parse(await readFile(settingsFile, "utf8"));
  assert.deepEqual(stored.other, { keep: true });
  assert.equal(stored.version, 1);
  assert.deepEqual(stored.approvals, { deleteCommands: "off", deleteCommandsDenyMessage: "workspace override" });

  const inherited = await saveWorkspaceApprovalSettings(workspace, { useGlobal: true });
  assert.equal(inherited.override, null);
  assert.equal(await loadWorkspaceApprovalSettings(workspace), undefined);
  assert.deepEqual(await loadEffectiveApprovalSettings(workspace), { deleteCommands: "deny", deleteCommandsDenyMessage: "global denial" });

  await assert.rejects(saveWorkspaceApprovalSettings(workspace, { useGlobal: false, deleteCommands: "deny", deleteCommandsDenyMessage: "  " }), /must not be empty/);
  await assert.rejects(saveWorkspaceApprovalSettings(workspace, { useGlobal: "no" }), /must be a boolean/);
  await assert.rejects(saveApprovalSettings({ deleteCommands: "invalid" }), /on, off, or deny/);
  console.log("Approval settings scoping checks passed.");
} finally {
  await cleanupTmpDirectory(directory);
}
