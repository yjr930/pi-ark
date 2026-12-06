import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-system-prompt-"));
const arkHome = join(directory, "home");
const agentDir = join(arkHome, "pi-agent");
const legacyAgentDir = join(directory, "development-agent");
const workspace = { id: "prompt-check", name: "Prompt check", path: join(directory, "workspace") };
const otherWorkspace = { id: "other", name: "Other", path: join(directory, "other") };
process.env.PI_ARK_HOME = arkHome;
process.env.PI_ARK_AGENT_DIR = agentDir;
process.env.PI_CODING_AGENT_DIR = legacyAgentDir;

try {
  await Promise.all([mkdir(arkHome, { recursive: true }), mkdir(legacyAgentDir, { recursive: true }), mkdir(join(workspace.path, ".pi"), { recursive: true }), mkdir(otherWorkspace.path)]);
  await writeFile(join(legacyAgentDir, "auth.json"), JSON.stringify({ provider: "development-copy" }));
  await writeFile(join(legacyAgentDir, "settings.json"), JSON.stringify({ defaultProvider: "check", steeringMode: "one-at-a-time" }));
  await writeFile(join(arkHome, "config.json"), JSON.stringify({ tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [workspace, otherWorkspace], ui: { theme: "ark-dark" }, preferences: { agent: { tools: ["read"], systemPrompt: { append: "" } } } }));
  await writeFile(join(workspace.path, ".pi", "settings.json"), JSON.stringify({ steeringMode: "all" }));
  await writeFile(join(workspace.path, ".pi", "SYSTEM.md"), "Project replacement");
  await writeFile(join(workspace.path, ".pi", "APPEND_SYSTEM.md"), "Project append");
  await writeFile(join(workspace.path, "AGENTS.md"), "Workspace project instructions for the system prompt check.");

  const config = await import("../apps/server/src/config.ts");
  const { AgentService } = await import("../apps/server/src/agents.ts");
  const { defaultModelPresetSettings } = await import("../apps/server/src/model-presets.ts");
  const { createResourceLoader } = await import("../apps/server/src/resource-loader.ts");
  const { createGlobalSettingsManager } = await import("../apps/server/src/settings.ts");
const { DEFAULT_DELETE_COMMAND_DENY_MESSAGE } = await import("../apps/server/src/tool-approvals.ts");
  const { WorkspaceService } = await import("../apps/server/src/workspaces.ts");
  const { PiCoreService } = await import("../apps/server/src/pi-core.ts");
  await config.ensurePiArkAgentState(legacyAgentDir);
  assert.deepEqual(JSON.parse(await readFile(join(agentDir, "auth.json"), "utf8")), { provider: "development-copy" });
  const coreInfo = await new PiCoreService().info(false);
  assert.equal(coreInfo.agentDir, agentDir);
  assert.equal(coreInfo.corePath.endsWith(join("@earendil-works", "pi-coding-agent")), true);
  assert.equal(createGlobalSettingsManager(workspace.path).getSteeringMode(), "one-at-a-time");
  assert.equal(createGlobalSettingsManager(otherWorkspace.path).getSteeringMode(), "one-at-a-time");
  await config.ensureWorkspaceState(otherWorkspace);
  assert.deepEqual(await readdir(join(otherWorkspace.path, ".pi-ark")), ["sessions"]);
  const defaults = await config.loadGlobalPreferences();
  assert.deepEqual(defaults.agent, { systemPrompt: { append: "" }, projectInstructions: { mode: "system", append: "" } });
  assert.deepEqual(defaults.files, { showHiddenFiles: true, maxPreviewSizeMb: 10 });
  assert.deepEqual(defaults.memory, { enabled: false, autoIndex: false, proactive: false, reviewEntries: true });
  assert.deepEqual(defaults.approvals, { deleteCommands: "on", deleteCommandsDenyMessage: DEFAULT_DELETE_COMMAND_DENY_MESSAGE });
  assert.deepEqual(config.normalizeApprovalSettings({ deleteCommands: false }), { deleteCommands: "off", deleteCommandsDenyMessage: DEFAULT_DELETE_COMMAND_DENY_MESSAGE });
  assert.deepEqual(config.normalizeApprovalSettings({ deleteCommands: true, deleteCommandsDenyMessage: "  Custom denial  " }), { deleteCommands: "on", deleteCommandsDenyMessage: "Custom denial" });
  await Promise.all([
    config.saveWorkspaceDefinitions([{ ...workspace, name: "Queued workspace" }, otherWorkspace]),
    config.saveGlobalSystemPrompt({ append: "Shared instructions" }),
    config.saveGlobalPreferences({ files: { showHiddenFiles: false, maxPreviewSizeMb: 20 } }),
  ]);
  const saved = await config.loadConfig();
  assert.deepEqual(saved.auth, { username: "check", passwordHash: "check" });
  assert.deepEqual(saved.tls, { keyPath: "/tmp/key", certPath: "/tmp/cert" });
  assert.equal(saved.workspaces[0].name, "Queued workspace");
  assert.deepEqual(saved.preferences, { agent: { systemPrompt: { append: "Shared instructions" }, projectInstructions: { mode: "system", append: "" } }, files: { showHiddenFiles: false, maxPreviewSizeMb: 20 }, terminal: { shell: "auto", executable: "", args: [], env: {} }, skills: { disabledBuiltin: [], disabledGlobal: [], disabledWorkspace: {} }, memory: defaults.memory, approvals: defaults.approvals, modelPresets: defaults.modelPresets, sessionAutomation: defaults.sessionAutomation, cacheRetention: "short" });
  assert.deepEqual(JSON.parse(await readFile(config.configPath, "utf8")).preferences, saved.preferences);
  await Promise.all([
    config.saveGlobalPreferences({ files: { showHiddenFiles: true, maxPreviewSizeMb: 24 } }),
    config.saveGlobalSystemPrompt({ append: "Latest shared instructions" }),
  ]);
  assert.deepEqual(await config.loadGlobalPreferences(), { agent: { systemPrompt: { append: "Latest shared instructions" }, projectInstructions: { mode: "system", append: "" } }, files: { showHiddenFiles: true, maxPreviewSizeMb: 24 }, terminal: { shell: "auto", executable: "", args: [], env: {} }, skills: { disabledBuiltin: [], disabledGlobal: [], disabledWorkspace: {} }, memory: defaults.memory, approvals: defaults.approvals, modelPresets: defaults.modelPresets, sessionAutomation: defaults.sessionAutomation, cacheRetention: "short" });
  await config.saveGlobalSystemPrompt({ append: "Shared instructions" });
  const legacyInput = { agent: { tools: [], systemPrompt: { append: "Stale client append" } }, files: { showHiddenFiles: false, maxPreviewSizeMb: 30 } };
  assert.deepEqual(await config.saveGlobalPreferences(legacyInput), { agent: { systemPrompt: { append: "Shared instructions" }, projectInstructions: { mode: "system", append: "" } }, files: legacyInput.files, terminal: { shell: "auto", executable: "", args: [], env: {} }, skills: { disabledBuiltin: [], disabledGlobal: [], disabledWorkspace: {} }, memory: defaults.memory, approvals: defaults.approvals, modelPresets: defaults.modelPresets, sessionAutomation: defaults.sessionAutomation, cacheRetention: "short" });
  await assert.rejects(config.saveGlobalSystemPrompt({ append: "x".repeat(100001) }), /100000 characters/);
  const service = new AgentService({ getModelPresets: async () => defaultModelPresetSettings() } as never, new WorkspaceService([workspace, otherWorkspace]));
  for (const tools of [["read"], [], ["obsolete-tool"]]) {
    const current = JSON.parse(await readFile(config.configPath, "utf8"));
    current.preferences.agent.tools = tools;
    await writeFile(config.configPath, JSON.stringify(current));
    assert.deepEqual((await config.loadGlobalPreferences()).agent, { systemPrompt: { append: "Shared instructions" }, projectInstructions: { mode: "system", append: "" } });
    for (const target of [workspace, otherWorkspace]) {
      const preview = await service.getGlobalSystemPrompt(target);
      for (const tool of ["read", "bash", "edit", "write", "ls", "grep", "find", "read_pi_ark_link", "subagent", "question", "question_background"]) assert.match(preview.content, new RegExp(`\\b${tool}\\b`));
      assert.equal(preview.content.includes("Use bash for file operations like ls, rg, find"), false);
      assert.match(preview.content, /Shared instructions/);
      assert.equal(preview.content.includes("Workspace project instructions for the system prompt check."), target === workspace, "The default system mode must put the workspace AGENTS.md into the system prompt");
    }
  }
  await writeFile(join(agentDir, "SYSTEM.md"), "Global replacement");
  await writeFile(join(agentDir, "APPEND_SYSTEM.md"), "Global append");
  for (const target of [workspace, otherWorkspace]) {
    const loader = await createResourceLoader({ workspace: target, globalAppend: saved.preferences.agent.systemPrompt.append });
    assert.equal(loader.getSystemPrompt(), "Global replacement");
    const appended = loader.getAppendSystemPrompt();
    assert.equal(appended.length, 3);
    assert.match(appended[0], /## Pi-Ark resource locations/);
    assert.equal(appended[0].includes(config.piArkAgentDir), true);
    assert.deepEqual(appended.slice(1), ["Global append", "Shared instructions"]);
    const preview = await service.getGlobalSystemPrompt(target);
    assert.match(preview.content, /Shared instructions/);
    assert.equal(preview.content.includes("Project append"), false);
    assert.equal(preview.content.includes("Project replacement"), false);
  }
  await config.saveGlobalSystemPrompt({ append: "" });
  assert.deepEqual((await config.loadGlobalPreferences()).agent.systemPrompt, { append: "" });
  assert.deepEqual((await config.loadGlobalPreferences()).agent.projectInstructions, { mode: "system", append: "" });
  await config.saveGlobalProjectInstructions({ mode: "message", append: "  Extra project rules.  " });
  assert.deepEqual((await config.loadGlobalPreferences()).agent.projectInstructions, { mode: "message", append: "Extra project rules." });
  assert.equal((await service.getGlobalSystemPrompt(workspace)).content.includes("Workspace project instructions for the system prompt check."), false, "The message mode must keep the workspace AGENTS.md out of the system prompt");
  await assert.rejects(config.saveGlobalProjectInstructions({ mode: "system", append: "x".repeat(20001) }), /20000 characters/);
  console.log("global configuration and system prompt checks passed");
} finally { await cleanupTmpDirectory(directory); }
