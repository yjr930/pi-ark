import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import { createSessionGroup, getSessionMetadata, listSessionGroups, moveSessionGroup, setSessionMetadata } from "../apps/server/src/session-metadata.ts";
import { DEFAULT_AUTO_NAME_PROMPT, defaultSessionAutomationSettings, normalizeSessionAutomationSettings, validateSessionAutomationSettings } from "../apps/server/src/session-automation-settings.ts";
import { chooseAutomationModel, groupingInstruction, matchSessionGroup, parseSessionTitle, shouldAutoGroup, shouldAutoName, SessionAutomationService, withTurn, trimmedTurns, type AutomationTarget } from "../apps/server/src/session-automation.ts";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-session-automation-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
const workspace = { id: "automation-check", name: "Automation check", path: join(directory, "workspace") };

function reply(text: string): AssistantMessage {
  return { role: "assistant", content: text ? [{ type: "text", text }] : [], stopReason: "stop" } as unknown as AssistantMessage;
}
const fakeModel = { provider: "fake", id: "fake-model" } as unknown as Model<any>;
const otherModel = { provider: "fake", id: "other-model" } as unknown as Model<any>;
const fixtureMessages = [
  { role: "user", content: "设计自动命名和自动分组的方案", timestamp: 1 },
  { role: "user", content: "第一轮完成的回答", timestamp: 2 },
] as unknown as Context["messages"];

const settings = { value: defaultSessionAutomationSettings() };
const requests: Context[] = [];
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
  complete: async (_model, context) => { requests.push(context); const answer = answers.shift() ?? ""; onRequest?.(); onRequest = undefined; return reply(answer); },
  logError: () => undefined,
});

function instruction(context: Context | undefined): string | undefined {
  const message = context?.messages.at(-1);
  return message && message.role === "user" ? message.content as string : undefined;
}

function target(overrides: Partial<AutomationTarget> & { sessionId: string }): AutomationTarget {
  return {
    workspace,
    turn: 1,
    title: "",
    isSubagent: false,
    sessionModel: fakeModel,
    context: () => ({ systemPrompt: "You are a fixture agent.", messages: fixtureMessages }),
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
  assert.deepEqual(normalizeSessionAutomationSettings({ autoName: { enabled: false, prompt: "Name this session." }, autoGroup: { enabled: true }, idleCompact: { enabled: true, minutes: 20, maxMinutes: 30 }, utilityModel: { provider: "fake", id: "other-model" } }), { autoName: { enabled: false, prompt: "Name this session." }, autoGroup: { enabled: true }, idleCompact: { enabled: true, minutes: 20, maxMinutes: 30 }, utilityModel: { provider: "fake", id: "other-model" } });
  assert.deepEqual(normalizeSessionAutomationSettings(null), defaults);
  assert.deepEqual(normalizeSessionAutomationSettings({ autoName: { prompt: "   " } }), defaults);
  const idleCompact = { enabled: false, minutes: 50, maxMinutes: 59 };
  assert.throws(() => validateSessionAutomationSettings({ autoName: { enabled: true, prompt: " " }, autoGroup: { enabled: false }, idleCompact, utilityModel: null }), /must not be empty/);
  assert.throws(() => validateSessionAutomationSettings({ autoName: { enabled: true, prompt: "x".repeat(4001) }, autoGroup: { enabled: false }, idleCompact, utilityModel: null }), /4000 characters/);
  assert.throws(() => validateSessionAutomationSettings({ autoName: { enabled: true, prompt: "Name this session." }, autoGroup: { enabled: false }, idleCompact, utilityModel: { provider: "", id: "x" } }), /provider and model/);
  assert.deepEqual(validateSessionAutomationSettings({ autoName: { enabled: true, prompt: " Name this session. " }, autoGroup: { enabled: false }, idleCompact, utilityModel: null }), { autoName: { enabled: true, prompt: "Name this session." }, autoGroup: { enabled: false }, idleCompact, utilityModel: null });

  // The grouping instruction lists existing groups with example titles.
  assert.equal(groupingInstruction([{ id: "a", name: "Work" }], new Map([["a", ["Sprint planning"]]])), [
    "Choose one existing group for this session, or answer NONE when no group fits.",
    "",
    "Groups:",
    "- Work (examples: Sprint planning)",
    "",
    "Reply with the group name only, or NONE.",
  ].join("\n"));
  assert.equal(groupingInstruction([{ id: "a", name: "Work" }], new Map()), [
    "Choose one existing group for this session, or answer NONE when no group fits.",
    "",
    "Groups:",
    "- Work",
    "",
    "Reply with the group name only, or NONE.",
  ].join("\n"));

  // Answer parsing still reads one title or one group name.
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

  // The first checkpoint sends the Session context plus the naming instruction.
  answers.push("自动命名方案", "自动命名与分组", "会话自动标题");
  await settle({ sessionId: "session-1" });
  assert.equal(appliedNames.at(-1), "自动命名方案");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].systemPrompt, "You are a fixture agent.");
  assert.equal(requests[0].messages.length, fixtureMessages.length + 1);
  assert.deepEqual(requests[0].messages.slice(0, fixtureMessages.length), fixtureMessages);
  assert.equal(fixtureMessages.length, 2);
  assert.equal(instruction(requests[0]), DEFAULT_AUTO_NAME_PROMPT);
  let metadata = (await getSessionMetadata(workspace))["session-1"];
  assert.deepEqual(metadata.autoNameTurns, [1]);
  assert.equal(metadata.nameSource, "auto");
  await settle({ sessionId: "session-1", turn: 2, title: "自动命名方案" });
  await settle({ sessionId: "session-1", turn: 3, title: "自动命名与分组" });
  metadata = (await getSessionMetadata(workspace))["session-1"];
  assert.deepEqual(metadata.autoNameTurns, [1, 2, 3]);
  assert.equal(appliedNames.at(-1), "会话自动标题");
  const requestCount = requests.length;
  await settle({ sessionId: "session-1", turn: 4, title: "会话自动标题" });
  assert.equal(requests.length, requestCount);

  // A user rename stops automatic titles; the manual command still runs with the edited instruction.
  settings.value = { ...defaults, autoName: { ...defaults.autoName, prompt: "Name this session briefly." } };
  await setSessionMetadata(workspace, "session-2", { nameSource: "user" });
  await settle({ sessionId: "session-2", title: "My title" });
  assert.equal(requests.length, requestCount);
  answers.push("Manually named");
  const manual = await service.runManual(target({ sessionId: "session-2", title: "My title" }));
  assert.equal(manual.name, "Manually named");
  assert.equal(appliedNames.at(-1), "Manually named");
  assert.equal(instruction(requests.at(-1)), "Name this session briefly.");
  settings.value = defaults;

  // An empty answer is a failure that still records the checkpoint.
  await settle({ sessionId: "session-3" });
  metadata = (await getSessionMetadata(workspace))["session-3"];
  assert.deepEqual(metadata.autoNameTurns, [1]);
  assert.equal(appliedNames.filter((name) => name === "").length, 0);
  answers.push("Retitled after failure");
  await settle({ sessionId: "session-3", turn: 2 });
  assert.equal(appliedNames.at(-1), "Retitled after failure");

  // Grouping appends its own instruction, keeps the Session ungrouped on NONE, and stops once grouped.
  await createSessionGroup(workspace, "Pi-Ark");
  const groupId = (await listSessionGroups(workspace))[0].id;
  settings.value = { ...defaults, autoName: { ...defaults.autoName, enabled: false }, autoGroup: { enabled: true } };
  answers.push("Pi-Ark");
  await settle({ sessionId: "session-4" });
  metadata = (await getSessionMetadata(workspace))["session-4"];
  assert.deepEqual(metadata.groups, [groupId]);
  assert.deepEqual(metadata.autoGroupTurns, [1]);
  assert.deepEqual(appliedGroups.at(-1), [groupId]);
  assert.match(instruction(requests.at(-1)) ?? "", /^Choose one existing group/);
  assert.match(instruction(requests.at(-1)) ?? "", /- Pi-Ark/);
  assert.equal(requests.at(-1)?.messages.length, fixtureMessages.length + 1);
  const groupedRequestCount = requests.length;
  await settle({ sessionId: "session-4", turn: 2 });
  assert.equal(requests.length, groupedRequestCount);
  answers.push("NONE");
  await settle({ sessionId: "session-5" });
  const noneMetadata = (await getSessionMetadata(workspace))["session-5"];
  assert.deepEqual(noneMetadata.groups, []);
  assert.deepEqual(noneMetadata.autoGroupTurns, [1]);

  // The switch turns grouping off, and subagent Sessions never run.
  settings.value = { ...defaults, autoName: { ...defaults.autoName, enabled: false } };
  const offRequestCount = requests.length;
  await settle({ sessionId: "session-6" });
  assert.equal(requests.length, offRequestCount);
  settings.value = { ...defaults, autoGroup: { enabled: true } };
  const subagentRequestCount = requests.length;
  await settle({ sessionId: "session-7", isSubagent: true });
  assert.equal(requests.length, subagentRequestCount);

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
  await cleanupTmpDirectory(directory);
}
