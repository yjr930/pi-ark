import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { AgentService as SessionService } from "../apps/server/src/agents.ts";
import type { SettingsService } from "../apps/server/src/settings.ts";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-project-instructions-"));
const home = join(directory, "home");
const agentDir = join(home, "pi-agent");
Object.assign(process.env, {
  PI_ARK_HOME: home, PI_ARK_AGENT_DIR: agentDir, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
  HOME: home, USERPROFILE: home,
});

const workspace = { id: "instruction-check", name: "Instruction check", path: join(directory, "workspace") };
const instructionText = "Use the project fixture rules.\nRead every file before acting.";
const defaultModel: Model<"openai-completions"> = {
  provider: "openai", id: "instruction-fixture", name: "Instruction fixture", api: "openai-completions",
  baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 10_000,
};
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

let agents: SessionService | undefined;
try {
  await Promise.all([mkdir(workspace.path, { recursive: true }), mkdir(agentDir, { recursive: true })]);
  await Promise.all([
    writeFile(join(home, "config.json"), JSON.stringify({
      tls: { keyPath: "fixture-key", certPath: "fixture-cert" }, auth: { username: "fixture", passwordHash: "fixture" }, workspaces: [workspace],
      preferences: { agent: { systemPrompt: { append: "" } } },
    })),
    writeFile(join(workspace.path, "AGENTS.md"), instructionText),
  ]);

  const [{ AgentService }, { WorkspaceService }, config, settingsModule, projectInstructions, display] = await Promise.all([
    import("../apps/server/src/agents.ts"),
    import("../apps/server/src/workspaces.ts"),
    import("../apps/server/src/config.ts"),
    import("../apps/server/src/project-instructions-settings.ts"),
    import("../apps/server/src/project-instructions.ts"),
    import("../apps/server/src/session-display.ts"),
  ]);
  const { PROJECT_INSTRUCTIONS_TYPE, projectInstructionsContent, renderProjectInstructions, scanInstructionFiles } = projectInstructions;
  const { defaultProjectInstructionsSettings, normalizeProjectInstructionsSettings, validateProjectInstructionsSettings, MAX_PROJECT_INSTRUCTIONS_APPEND } = settingsModule;

  // Settings defaults, normalization, and validation.
  assert.deepEqual(defaultProjectInstructionsSettings(), { mode: "system", append: "" });
  assert.deepEqual(normalizeProjectInstructionsSettings(undefined), { mode: "system", append: "" });
  assert.deepEqual(normalizeProjectInstructionsSettings({ mode: "broadcast", append: 3 }), { mode: "system", append: "" });
  assert.deepEqual(normalizeProjectInstructionsSettings({ mode: "message", append: "  Keep this.  " }), { mode: "message", append: "Keep this." });
  assert.deepEqual(normalizeProjectInstructionsSettings({ enabled: true, append: "" }), { mode: "message", append: "" });
  assert.deepEqual(normalizeProjectInstructionsSettings({ enabled: false, append: "Legacy" }), { mode: "system", append: "Legacy" });
  assert.equal(normalizeProjectInstructionsSettings({ append: "x".repeat(MAX_PROJECT_INSTRUCTIONS_APPEND + 10) }).append.length, MAX_PROJECT_INSTRUCTIONS_APPEND);
  assert.deepEqual(validateProjectInstructionsSettings({ mode: "message", append: "  Keep this.  " }), { mode: "message", append: "Keep this." });
  assert.throws(() => validateProjectInstructionsSettings(null), /Invalid project instructions settings/);
  assert.throws(() => validateProjectInstructionsSettings({ append: "" }), /must be system or message/);
  assert.throws(() => validateProjectInstructionsSettings({ enabled: true, append: "" }), /must be system or message/);
  assert.throws(() => validateProjectInstructionsSettings({ mode: "on", append: "" }), /must be system or message/);
  assert.throws(() => validateProjectInstructionsSettings({ mode: "system", append: 1 }), /must be text/);
  assert.throws(() => validateProjectInstructionsSettings({ mode: "system", append: "x".repeat(MAX_PROJECT_INSTRUCTIONS_APPEND + 1) }), /20000 characters/);

  // Rendering is deterministic for zero files, one non-empty file, one empty file, and an append.
  assert.equal(renderProjectInstructions([], ""), "No project instruction files were found for this session (AGENTS.override.md, AGENTS.md, CLAUDE.md family).");
  const header = [
    "Project instruction files are attached to this session below. They are the rule source for this session.",
    "",
    "Order and precedence, from highest to lowest:",
    "- A file closer to the working directory takes precedence over files in parent directories.",
    "- In the same directory, AGENTS.override.md replaces AGENTS.md or CLAUDE.md.",
    "- A request the user makes in this conversation takes precedence over these files when the two conflict.",
    "",
    'Files marked empty="true" contain no rules. Read every file before acting.',
  ].join("\n");
  const rendered = renderProjectInstructions([{ path: "/tmp/AGENTS.md", content: "Use two spaces." }], "");
  assert.equal(rendered, `${header}\n\n<file path="/tmp/AGENTS.md" characters="15">\nUse two spaces.\n</file>`);
  assert.ok(renderProjectInstructions([{ path: "/tmp/AGENTS.md", content: "## Rules\n- Keep lines short." }], "").includes("## Rules\n- Keep lines short.\n</file>"));
  assert.equal(renderProjectInstructions([{ path: "/tmp/CLAUDE.md", content: " \n" }], ""), `${header}\n\n<file path="/tmp/CLAUDE.md" characters="0" empty="true"></file>`);
  assert.equal(renderProjectInstructions([{ path: "/tmp/AGENTS.md", content: "Use two spaces." }], "Extra."), `${header}\n\n<file path="/tmp/AGENTS.md" characters="15">\nUse two spaces.\n</file>\n\nAdditional instructions from the user's settings:\nExtra.`);
  assert.equal(renderProjectInstructions([], "  Extra rules.  "), `No project instruction files were found for this session (AGENTS.override.md, AGENTS.md, CLAUDE.md family).\n\nAdditional instructions from the user's settings:\nExtra rules.`);

  // The workspace file is scanned through the SDK discovery and summarized for the settings page.
  // Ancestor instruction files (such as this repository's own AGENTS.md when the fixture lives under .tmp) are part of the scan result, so these assertions scope to the fixture workspace.
  const insideWorkspace = (path: string) => {
    const value = relative(workspace.path, path);
    return value !== "" && !value.startsWith("..") && !isAbsolute(value);
  };
  const scanned = scanInstructionFiles(workspace.path);
  assert.deepEqual(scanned.filter((file) => insideWorkspace(file.path)).map((file) => file.path), [join(workspace.path, "AGENTS.md")]);
  assert.equal(scanned.find((file) => file.path === join(workspace.path, "AGENTS.md"))?.content, instructionText);
  const renderedWorkspace = projectInstructionsContent(workspace, { mode: "message", append: "Fixture append." });
  assert.deepEqual(renderedWorkspace.files.filter((file) => insideWorkspace(file.path)), [{ path: join(workspace.path, "AGENTS.md"), characters: instructionText.length, empty: false }]);
  assert.ok(renderedWorkspace.content.includes(instructionText));
  assert.ok(renderedWorkspace.content.endsWith("Additional instructions from the user's settings:\nFixture append."));

  // The default system mode carries the workspace AGENTS.md in the system prompt and appends no message.
  const settings = {
    getSessionModelConfiguration: async () => ({ model: defaultModel, scopedModels: [] }),
    getModelPresets: async () => ({ defaultPresetId: "inherit", presets: [{ id: "inherit", name: "Inherit main Session", tiers: [{ id: "inherit", name: "inherit", description: "Use the main Session model and thinking level.", model: null }] }] }),
    getModelContextWindow: () => defaultModel.contextWindow,
  } satisfies Pick<SettingsService, "getSessionModelConfiguration" | "getModelPresets" | "getModelContextWindow">;
  const service = agents = new AgentService(settings as unknown as SettingsService, new WorkspaceService([workspace]));
  const { handles } = service as unknown as { handles: Map<string, { session: AgentSession }> };
  const { id: systemModeId } = await service.create(workspace);
  const systemModeHandle = handles.get(`${workspace.id}:${systemModeId}`);
  assert.ok(systemModeHandle, "Missing loaded Session");
  const systemModeEntries = systemModeHandle.session.sessionManager.getEntries();
  assert.equal(systemModeEntries.filter((entry) => entry.type === "custom_message" && entry.customType === PROJECT_INSTRUCTIONS_TYPE).length, 0);
  assert.ok(systemModeHandle.session.systemPrompt.includes(instructionText), "The default system mode must put the workspace AGENTS.md into the system prompt");

  // Saving the message mode makes every new Session carry exactly one hidden project instructions message.
  const saved = await config.saveGlobalProjectInstructions({ mode: "message", append: "Fixture append." });
  assert.deepEqual(saved.agent.projectInstructions, { mode: "message", append: "Fixture append." });
  assert.deepEqual((await config.loadGlobalPreferences()).agent.projectInstructions, { mode: "message", append: "Fixture append." });
  const { id } = await service.create(workspace);
  const handle = handles.get(`${workspace.id}:${id}`);
  assert.ok(handle, "Missing loaded Session");
  const entries = handle.session.sessionManager.getEntries();
  const instructions = entries.filter((entry) => entry.type === "custom_message" && entry.customType === PROJECT_INSTRUCTIONS_TYPE);
  assert.equal(instructions.length, 1);
  const instructionEntry = instructions[0];
  if (instructionEntry.type !== "custom_message") assert.fail("Project instructions must be a custom message entry");
  assert.equal(instructionEntry.display, false);
  assert.deepEqual(instructionEntry.details, { appendedAt: (instructionEntry.details as { appendedAt: number }).appendedAt, reason: "start" });
  assert.ok(instructionEntry.content.includes(instructionText));
  assert.ok(instructionEntry.content.includes("Additional instructions from the user's settings:\nFixture append."));
  assert.ok(handle.session.messages.some((message) => message.role === "custom" && message.customType === PROJECT_INSTRUCTIONS_TYPE));
  assert.equal(handle.session.systemPrompt.includes(instructionText), false, "The message mode must keep the workspace AGENTS.md out of the system prompt");

  // The display projection keeps the entry and flags it for the settings card.
  const displayMessages = display.buildSessionDisplayMessages(handle.session.sessionManager);
  const displayed = displayMessages.find((message) => message.role === "custom" && message.customType === PROJECT_INSTRUCTIONS_TYPE);
  assert.ok(displayed);
  if (displayed?.role !== "custom") assert.fail("The display projection must keep the project instructions message");
  assert.equal(displayed.instructions, true);
  assert.equal(displayed.display, false);

  // A fork already contains the message, so opening it does not append another one.
  const manager = handle.session.sessionManager;
  const assistant: AssistantMessage = {
    role: "assistant", api: defaultModel.api, provider: defaultModel.provider, model: defaultModel.id,
    content: [{ type: "text", text: "Fixture response." }], usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now(),
  };
  const assistantEntryId = manager.appendMessage(assistant);
  const forked = await service.fork(workspace, id, assistantEntryId);
  const forkedHandle = handles.get(`${workspace.id}:${forked.id}`);
  assert.ok(forkedHandle, "Missing forked Session");
  const forkedEntries = forkedHandle.session.sessionManager.getBranch();
  assert.equal(forkedEntries.filter((entry) => entry.type === "custom_message" && entry.customType === PROJECT_INSTRUCTIONS_TYPE).length, 1);

  console.log("project instructions checks passed (settings, rendering, system prompt delivery, message injection, fork, and display projection).");
} finally {
  try { await agents?.dispose(); }
  finally { await cleanupTmpDirectory(directory); }
}
