import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import { createSessionGroup, getSessionMetadata, listSessionGroups, moveSessionGroup, setSessionMetadata } from "../apps/server/src/session-metadata.ts";
import { DEFAULT_AUTO_NAME_PROMPT, defaultSessionAutomationSettings, normalizeSessionAutomationSettings, validateSessionAutomationSettings } from "../apps/server/src/session-automation-settings.ts";
import { buildConversationDigest, chooseAutomationModel, matchSessionGroup, parseSessionTitle, renderGroupingPrompt, renderNamingPrompt, shouldAutoGroup, shouldAutoName, SessionAutomationService, withTurn, trimmedTurns, type AutomationTarget } from "../apps/server/src/session-automation.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-session-automation-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
const workspace = { id: "automation-check", name: "Automation check", path: join(directory, "workspace") };

function reply(text: string): AssistantMessage {
  return { role: "assistant", content: text ? [{ type: "text", text }] : [], stopReason: "stop" } as unknown as AssistantMessage;
}
const fakeModel = { provider: "fake", id: "fake-model" } as unknown as Model<any>;
const otherModel = { provider: "fake", id: "other-model" } as unknown as Model<any>;

const settings = { value: defaultSessionAutomationSettings() };
const prompts: string[] = [];
const answers: string[] = [];
const appliedNames: string[] = [];
const appliedGroups: string[][] = [];
let onRequest: (() => void) | undefined;
const service = new SessionAutomationService({
  loadSettings: async () => settings.value,
  readMetadata: async (target, sessionId) => (await getSessionMetadata(target))[sessionId],
  writeMetadata: (target, sessionId, patch) => setSessionMetadata(target, sessionId, patch),
  listGroups: (target) => listSessionGroups(target),
  groupExamples: async () => new Map(),
  resolveModel: (reference) => reference.provider === "fake" && reference.id === "other-model" ? otherModel : undefined,
  complete: async (_model, prompt) => { prompts.push(prompt); const answer = answers.shift() ?? ""; onRequest?.(); onRequest = undefined; return reply(answer); },
  logError: () => undefined,
});

function target(overrides: Partial<AutomationTarget> & { sessionId: string }): AutomationTarget {
  return {
    workspace,
    turn: 1,
    title: "",
    isSubagent: false,
    sessionModel: fakeModel,
    messages: [
      { role: "user", text: "设计自动命名和自动分组的方案" },
      { role: "assistant", text: "先确认现有实现，再写设计文档。" },
    ],
    applyName: (name) => appliedNames.push(name),
    groupsChanged: (groupIds) => appliedGroups.push(groupIds),
    ...overrides,
  };
}

async function settle(overrides: Partial<AutomationTarget> & { sessionId: string }): Promise<void> {
  await service.onSettled(target(overrides));
}

try {
  await mkdir(workspace.path, { recursive: true });
  await mkdir(join(directory, "home"), { recursive: true });
  await writeFile(join(directory, "home", "config.json"), JSON.stringify({ tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [workspace] }));

  // Settings defaults and validation.
  const defaults = defaultSessionAutomationSettings();
  assert.equal(defaults.autoName.enabled, true);
  assert.equal(defaults.autoGroup.enabled, false);
  assert.equal(defaults.utilityModel, null);
  assert.equal(defaults.autoName.prompt, DEFAULT_AUTO_NAME_PROMPT);
  assert.match(DEFAULT_AUTO_NAME_PROMPT, /\{\{conversation\}\}/);
  assert.deepEqual(normalizeSessionAutomationSettings({ autoName: { enabled: false, prompt: "no placeholder" }, autoGroup: { enabled: true }, utilityModel: { provider: "fake", id: "other-model" } }), { autoName: { enabled: false, prompt: DEFAULT_AUTO_NAME_PROMPT }, autoGroup: { enabled: true }, utilityModel: { provider: "fake", id: "other-model" } });
  assert.deepEqual(normalizeSessionAutomationSettings(null), defaults);
  assert.deepEqual(normalizeSessionAutomationSettings({ autoName: { enabled: "yes" } }), defaults);
  assert.throws(() => validateSessionAutomationSettings({ autoName: { enabled: true, prompt: "Write a title." }, autoGroup: { enabled: false }, utilityModel: null }), /must contain \{\{conversation\}\}/);
  assert.throws(() => validateSessionAutomationSettings({ autoName: { enabled: true, prompt: " " }, autoGroup: { enabled: false }, utilityModel: null }), /must not be empty/);
  assert.throws(() => validateSessionAutomationSettings({ autoName: { enabled: true, prompt: DEFAULT_AUTO_NAME_PROMPT }, autoGroup: { enabled: false }, utilityModel: { provider: "", id: "x" } }), /provider and model/);
  assert.deepEqual(validateSessionAutomationSettings({ autoName: { enabled: true, prompt: ` ${DEFAULT_AUTO_NAME_PROMPT} ` }, autoGroup: { enabled: false }, utilityModel: null }), defaults);

  // Prompt rendering and answer parsing.
  assert.equal(renderNamingPrompt("Title for:\n{{conversation}}", "User: hi"), "Title for:\nUser: hi");
  assert.equal(renderGroupingPrompt([{ id: "a", name: "Work" }], new Map([["a", ["Sprint planning"]]]), "User: hi"), [
    "Choose at most one existing group for the session below.",
    "Answer with the exact name of one group from the list, or answer NONE when no group fits the session subject.",
    "Return the name only, with no quotes and no explanation.",
    "",
    "Groups:",
    "- Work (examples: Sprint planning)",
    "",
    "Session:",
    "User: hi",
  ].join("\n"));
  assert.equal(parseSessionTitle('**"Fix the login bug."**'), "Fix the login bug");
  assert.equal(parseSessionTitle("Title: 自动命名方案"), "自动命名方案");
  assert.equal(parseSessionTitle("\n \n"), undefined);
  assert.equal(parseSessionTitle("x".repeat(80))?.length, 60);
  const groups = [{ id: "a", name: "Work" }, { id: "b", name: "Pi-Ark" }];
  assert.equal(matchSessionGroup("pi-ark", groups)?.id, "b");
  assert.equal(matchSessionGroup("NONE", groups), undefined);
  assert.equal(matchSessionGroup("none of these", groups), undefined);
  assert.equal(matchSessionGroup("Pi-Ark sessions", groups)?.id, "b");
  assert.equal(matchSessionGroup("Unknown group", groups), undefined);
  const digest = buildConversationDigest([
    { role: "user", text: "u".repeat(500) },
    { role: "user", text: "second" },
    { role: "user", text: "third" },
    { role: "user", text: "fourth" },
    { role: "assistant", text: "a".repeat(900) },
    { role: "assistant", text: "latest answer" },
  ]);
  assert.equal(digest.includes("fourth"), false);
  assert.equal(digest.includes("latest answer"), true);
  assert.equal(digest.length <= 3000, true);
  assert.equal(digest.includes("u".repeat(400)), true);
  assert.equal(digest.includes("u".repeat(401)), false);
  assert.deepEqual(withTurn([2], 1), [1, 2]);
  assert.deepEqual(trimmedTurns([1, 2, 3], 1), [1]);
  assert.deepEqual(trimmedTurns([2, 3], 1), []);
  assert.equal(trimmedTurns([1], 3), undefined);
  assert.equal(chooseAutomationModel({ provider: "fake", id: "other-model" }, (reference) => reference.id === "other-model" ? otherModel : undefined, fakeModel), otherModel);
  assert.equal(chooseAutomationModel({ provider: "fake", id: "missing" }, () => undefined, fakeModel), fakeModel);
  assert.equal(chooseAutomationModel(null, () => otherModel, fakeModel), fakeModel);

  assert.equal(shouldAutoName({ turn: 1, title: "", isSubagent: false, settings: defaults, metadata: undefined }), true);
  assert.equal(shouldAutoName({ turn: 4, title: "", isSubagent: false, settings: defaults, metadata: undefined }), false);
  assert.equal(shouldAutoName({ turn: 1, title: "Named", isSubagent: false, settings: defaults, metadata: undefined }), false);
  assert.equal(shouldAutoName({ turn: 1, title: "Named", isSubagent: false, settings: defaults, metadata: { pinned: false, archived: false, groups: [], nameSource: "user", updatedAt: "" } }), false);
  assert.equal(shouldAutoName({ turn: 1, title: "", isSubagent: true, settings: defaults, metadata: undefined }), false);
  assert.equal(shouldAutoGroup({ turn: 1, isSubagent: false, settings: { ...defaults, autoGroup: { enabled: true } }, metadata: undefined, groupCount: 1 }), true);
  assert.equal(shouldAutoGroup({ turn: 1, isSubagent: false, settings: defaults, metadata: undefined, groupCount: 1 }), false);
  assert.equal(shouldAutoGroup({ turn: 1, isSubagent: false, settings: { ...defaults, autoGroup: { enabled: true } }, metadata: { pinned: false, archived: false, groups: ["a"], updatedAt: "" }, groupCount: 1 }), false);

  // Naming checkpoints: turns 1, 2, and 3, then stop.
  answers.push("自动命名方案", "自动命名与分组", "会话自动标题");
  await settle({ sessionId: "session-1" });
  assert.equal(appliedNames.at(-1), "自动命名方案");
  let metadata = (await getSessionMetadata(workspace))["session-1"];
  assert.deepEqual(metadata.autoNameTurns, [1]);
  assert.equal(metadata.nameSource, "auto");
  assert.match(prompts.at(-1) ?? "", /User: 设计自动命名和自动分组的方案/);
  await settle({ sessionId: "session-1", turn: 2, title: "自动命名方案" });
  await settle({ sessionId: "session-1", turn: 3, title: "自动命名与分组" });
  metadata = (await getSessionMetadata(workspace))["session-1"];
  assert.deepEqual(metadata.autoNameTurns, [1, 2, 3]);
  assert.equal(appliedNames.at(-1), "会话自动标题");
  const promptCount = prompts.length;
  await settle({ sessionId: "session-1", turn: 4, title: "会话自动标题" });
  assert.equal(prompts.length, promptCount);

  // A user rename stops automatic titles; the manual command still runs.
  await setSessionMetadata(workspace, "session-2", { nameSource: "user" });
  await settle({ sessionId: "session-2", title: "My title" });
  assert.equal(prompts.length, promptCount);
  answers.push("Manually named");
  const manual = await service.runManual(target({ sessionId: "session-2", title: "My title" }));
  assert.equal(manual.name, "Manually named");
  assert.equal(appliedNames.at(-1), "Manually named");

  // An empty answer is a failure that still records the checkpoint.
  await settle({ sessionId: "session-3" });
  metadata = (await getSessionMetadata(workspace))["session-3"];
  assert.deepEqual(metadata.autoNameTurns, [1]);
  assert.equal(appliedNames.filter((name) => name === "").length, 0);
  answers.push("Retitled after failure");
  await settle({ sessionId: "session-3", turn: 2 });
  assert.equal(appliedNames.at(-1), "Retitled after failure");

  // Grouping uses existing groups, keeps the Session ungrouped on NONE, and stops once grouped.
  await createSessionGroup(workspace, "Pi-Ark");
  const groupId = (await listSessionGroups(workspace))[0].id;
  settings.value = { ...defaults, autoName: { ...defaults.autoName, enabled: false }, autoGroup: { enabled: true } };
  answers.push("Pi-Ark");
  await settle({ sessionId: "session-4" });
  metadata = (await getSessionMetadata(workspace))["session-4"];
  assert.deepEqual(metadata.groups, [groupId]);
  assert.deepEqual(metadata.autoGroupTurns, [1]);
  assert.deepEqual(appliedGroups.at(-1), [groupId]);
  const groupedPromptCount = prompts.length;
  await settle({ sessionId: "session-4", turn: 2 });
  assert.equal(prompts.length, groupedPromptCount);
  answers.push("NONE");
  await settle({ sessionId: "session-5" });
  const noneMetadata = (await getSessionMetadata(workspace))["session-5"];
  assert.deepEqual(noneMetadata.groups, []);
  assert.deepEqual(noneMetadata.autoGroupTurns, [1]);

  // The switch turns grouping off, and subagent Sessions never run.
  settings.value = { ...defaults, autoName: { ...defaults.autoName, enabled: false } };
  const offPromptCount = prompts.length;
  await settle({ sessionId: "session-6" });
  assert.equal(prompts.length, offPromptCount);
  settings.value = { ...defaults, autoGroup: { enabled: true } };
  const subagentPromptCount = prompts.length;
  await settle({ sessionId: "session-7", isSubagent: true });
  assert.equal(prompts.length, subagentPromptCount);

  // A rollback removes checkpoints above the current turn.
  await setSessionMetadata(workspace, "session-10", { autoNameTurns: [1, 2, 3] });
  await settle({ sessionId: "session-10", turn: 1 });
  assert.deepEqual((await getSessionMetadata(workspace))["session-10"].autoNameTurns, [1]);
  answers.push("After rollback");
  await settle({ sessionId: "session-10", turn: 2 });
  assert.equal(appliedNames.at(-1), "After rollback");

  // Turning the switch off during a request discards the answer and keeps the checkpoint record.
  answers.push("Discarded title");
  onRequest = () => { settings.value = { ...defaults, autoName: { ...defaults.autoName, enabled: false } }; };
  await settle({ sessionId: "session-11" });
  assert.equal(appliedNames.includes("Discarded title"), false);
  assert.deepEqual((await getSessionMetadata(workspace))["session-11"].autoNameTurns, [1]);
  settings.value = defaults;

  // Group order follows the stored list and moves by one position.
  await createSessionGroup(workspace, "Work");
  await createSessionGroup(workspace, "Reading");
  assert.deepEqual((await listSessionGroups(workspace)).map((group) => group.name), ["Pi-Ark", "Work", "Reading"]);
  assert.deepEqual((await moveSessionGroup(workspace, groupId, "down")).map((group) => group.name), ["Work", "Pi-Ark", "Reading"]);
  assert.deepEqual((await moveSessionGroup(workspace, groupId, "up")).map((group) => group.name), ["Pi-Ark", "Work", "Reading"]);
  assert.deepEqual((await moveSessionGroup(workspace, groupId, "up")).map((group) => group.name), ["Pi-Ark", "Work", "Reading"]);
  const lastGroupId = (await listSessionGroups(workspace))[2].id;
  assert.deepEqual((await moveSessionGroup(workspace, lastGroupId, "down")).map((group) => group.name), ["Pi-Ark", "Work", "Reading"]);
  await assert.rejects(() => moveSessionGroup(workspace, "missing", "up"), /Unknown session group/);
} finally {
  await rm(directory, { recursive: true, force: true });
}
