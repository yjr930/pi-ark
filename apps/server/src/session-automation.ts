import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { contentText } from "@earendil-works/pi-ai";
import type { WorkspaceDefinition } from "./config.js";
import type { SessionGroup, SessionMetadata, SessionMetadataPatch } from "./session-metadata.js";
import { AUTO_NAME_PLACEHOLDER, type SessionAutomationModelReference, type SessionAutomationSettings } from "./session-automation-settings.js";

export const MAX_AUTOMATION_TURNS = 3;
export const GROUPING_PROMPT_TEMPLATE = `Choose at most one existing group for the session below.
Answer with the exact name of one group from the list, or answer NONE when no group fits the session subject.
Return the name only, with no quotes and no explanation.

Groups:
{{groups}}

Session:
{{conversation}}`;

const DIGEST_USER_LIMIT = 400;
const DIGEST_ASSISTANT_LIMIT = 800;
const DIGEST_TOTAL_LIMIT = 3000;
const TITLE_LIMIT = 60;
const DEFAULT_TIMEOUT_MS = 20_000;

export interface AutomationMessage {
  role: "user" | "assistant";
  text: string;
}

export interface AutomationTarget {
  workspace: WorkspaceDefinition;
  sessionId: string;
  /** Completed turns in the active branch, used as the checkpoint number. */
  turn: number;
  /** Current Session title, empty when the Session has none. */
  title: string;
  isSubagent: boolean;
  sessionModel: Model<Api> | undefined;
  messages: AutomationMessage[];
  applyName(name: string): void;
  groupsChanged(groupIds: string[]): void;
}

export interface SessionAutomationDependencies {
  loadSettings(): Promise<SessionAutomationSettings>;
  readMetadata(workspace: WorkspaceDefinition, sessionId: string): Promise<SessionMetadata | undefined>;
  writeMetadata(workspace: WorkspaceDefinition, sessionId: string, patch: SessionMetadataPatch): Promise<SessionMetadata>;
  listGroups(workspace: WorkspaceDefinition): Promise<SessionGroup[]>;
  /** Example Session titles per group, used to describe existing groups to the model. */
  groupExamples(workspace: WorkspaceDefinition): Promise<Map<string, string[]>>;
  resolveModel(reference: SessionAutomationModelReference): Model<Api> | undefined;
  complete(model: Model<Api>, prompt: string, signal: AbortSignal): Promise<AssistantMessage>;
  logError?(message: string, error: unknown): void;
  timeoutMs?: number;
}

function clip(text: string, limit: number): string {
  const value = text.trim();
  return value.length > limit ? value.slice(0, limit) : value;
}

/** Builds the conversation block that both prompts share. */
export function buildConversationDigest(messages: AutomationMessage[]): string {
  const users = messages.filter((message) => message.role === "user" && message.text.trim()).slice(0, MAX_AUTOMATION_TURNS);
  const assistant = [...messages].reverse().find((message) => message.role === "assistant" && message.text.trim());
  const blocks = users.map((message) => `User: ${clip(message.text, DIGEST_USER_LIMIT)}`);
  if (assistant) blocks.push(`Assistant: ${clip(assistant.text, DIGEST_ASSISTANT_LIMIT)}`);
  return clip(blocks.join("\n\n"), DIGEST_TOTAL_LIMIT);
}

export function renderNamingPrompt(template: string, conversation: string): string {
  return template.replaceAll(AUTO_NAME_PLACEHOLDER, conversation);
}

export function renderGroupingPrompt(groups: SessionGroup[], examples: Map<string, string[]>, conversation: string): string {
  const lines = groups.map((group) => {
    const sample = examples.get(group.id) ?? [];
    return sample.length > 0 ? `- ${group.name} (examples: ${sample.join("; ")})` : `- ${group.name}`;
  }).join("\n");
  return GROUPING_PROMPT_TEMPLATE.replace("{{groups}}", lines).replaceAll("{{conversation}}", conversation);
}

function cleanAnswerLine(line: string): string {
  const value = line
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:[-*+>#]+\s*)+/, "")
    .replace(/^(?:session\s+)?title\s*[:：-]\s*/i, "")
    .replace(/^["'`“”‘’*_~#>\-\s]+/, "")
    .replace(/["'`“”‘’*_~#\-\s]+$/, "")
    .replace(/[。．.,，;；:：!！?？]+$/, "");
  return value.trim();
}

/** Reads the model answer as a one line Session title. */
export function parseSessionTitle(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const answer = cleanAnswerLine(line);
    if (answer) return clip(answer, TITLE_LIMIT);
  }
  return undefined;
}

/** Matches the model answer against existing group names. */
export function matchSessionGroup(text: string, groups: SessionGroup[]): SessionGroup | undefined {
  const answer = cleanAnswerLine(text.split(/\r?\n/)[0] ?? "");
  if (!answer || answer.toUpperCase() === "NONE") return undefined;
  const exact = groups.find((group) => group.name.toLowerCase() === answer.toLowerCase());
  if (exact) return exact;
  const lower = answer.toLowerCase();
  const contained = groups.filter((group) => group.name.trim().length > 1 && lower.includes(group.name.trim().toLowerCase()));
  return contained.length === 1 ? contained[0] : undefined;
}

export function withTurn(records: readonly number[] | undefined, turn: number): number[] {
  return [...new Set([...(records ?? []), turn])].sort((left, right) => left - right);
}

/** Returns the records that stay valid after a rollback, or undefined when nothing changes. */
export function trimmedTurns(records: readonly number[] | undefined, turn: number): number[] | undefined {
  if (!records?.length) return undefined;
  const kept = records.filter((record) => record <= turn);
  return kept.length === records.length ? undefined : kept;
}

export function chooseAutomationModel<M extends SessionAutomationModelReference>(reference: SessionAutomationModelReference | null, lookup: (reference: SessionAutomationModelReference) => M | undefined, sessionModel: M | undefined): M | undefined {
  if (!reference) return sessionModel;
  return lookup(reference) ?? sessionModel;
}

export interface AutoNameConditions {
  turn: number;
  title: string;
  isSubagent: boolean;
  settings: SessionAutomationSettings;
  metadata: SessionMetadata | undefined;
}

export function shouldAutoName(input: AutoNameConditions): boolean {
  if (!input.settings.autoName.enabled || input.isSubagent) return false;
  if (input.turn < 1 || input.turn > MAX_AUTOMATION_TURNS) return false;
  if (input.metadata?.nameSource === "user") return false;
  if (input.metadata?.nameSource === undefined && input.title) return false;
  return !(input.metadata?.autoNameTurns ?? []).includes(input.turn);
}

export interface AutoGroupConditions {
  turn: number;
  isSubagent: boolean;
  settings: SessionAutomationSettings;
  metadata: SessionMetadata | undefined;
  groupCount: number;
}

export function shouldAutoGroup(input: AutoGroupConditions): boolean {
  if (!input.settings.autoGroup.enabled || input.isSubagent) return false;
  if (input.turn < 1 || input.turn > MAX_AUTOMATION_TURNS) return false;
  if (input.groupCount === 0) return false;
  if ((input.metadata?.groups ?? []).length > 0) return false;
  return !(input.metadata?.autoGroupTurns ?? []).includes(input.turn);
}

export class SessionAutomationService {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly dependencies: SessionAutomationDependencies) {}

  /** Queues one checkpoint per Session and never rejects. */
  onSettled(target: AutomationTarget): Promise<void> {
    const key = `${target.workspace.id}:${target.sessionId}`;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(() => this.runCheckpoint(target)).catch((error) => this.logError("Session automation failed", error));
    this.queues.set(key, task);
    void task.then(() => { if (this.queues.get(key) === task) this.queues.delete(key); });
    return task;
  }

  private logError(message: string, error: unknown): void {
    if (this.dependencies.logError) this.dependencies.logError(message, error);
    else console.warn(message, error);
  }

  /** Names the Session on demand, ignoring the switch and the user rename lock. */
  async runManual(target: AutomationTarget): Promise<{ name: string }> {
    if (target.isSubagent) throw Object.assign(new Error("Subagent Sessions use their task title"), { statusCode: 409 });
    const settings = await this.dependencies.loadSettings();
    let name: string | undefined;
    try {
      name = await this.requestTitle(target, settings, chooseAutomationModel(settings.utilityModel, (reference) => this.dependencies.resolveModel(reference), target.sessionModel));
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { statusCode: 502 });
    }
    if (!name) throw Object.assign(new Error("The model did not return a session title"), { statusCode: 502 });
    if (name !== target.title) target.applyName(name);
    return { name };
  }

  private async runCheckpoint(target: AutomationTarget): Promise<void> {
    if (target.isSubagent || target.turn < 1) return;
    const settings = await this.dependencies.loadSettings();
    let metadata = await this.dependencies.readMetadata(target.workspace, target.sessionId);
    const patch: SessionMetadataPatch = {};

    const nameRecords = trimmedTurns(metadata?.autoNameTurns, target.turn);
    if (nameRecords) patch.autoNameTurns = nameRecords;
    const groupRecords = trimmedTurns(metadata?.autoGroupTurns, target.turn);
    if (groupRecords) patch.autoGroupTurns = groupRecords;

    const digest = buildConversationDigest(target.messages);
    const model = chooseAutomationModel(settings.utilityModel, (reference) => this.dependencies.resolveModel(reference), target.sessionModel);

    if (shouldAutoName({ turn: target.turn, title: target.title, isSubagent: target.isSubagent, settings, metadata })) {
      patch.autoNameTurns = withTurn(nameRecords ?? metadata?.autoNameTurns, target.turn);
      let title: string | undefined;
      try {
        title = await this.requestTitle(target, settings, model, digest);
      } catch (error) {
        this.logError("Session auto naming request failed", error);
      }
      if (title) {
        const current = await this.dependencies.readMetadata(target.workspace, target.sessionId);
        if (current) metadata = current;
        const currentSettings = await this.dependencies.loadSettings();
        if (currentSettings.autoName.enabled && metadata?.nameSource !== "user" && title !== target.title) {
          target.applyName(title);
          patch.nameSource = "auto";
        }
      }
    }

    const groups = await this.dependencies.listGroups(target.workspace);
    if (shouldAutoGroup({ turn: target.turn, isSubagent: target.isSubagent, settings, metadata, groupCount: groups.length })) {
      patch.autoGroupTurns = withTurn(groupRecords ?? metadata?.autoGroupTurns, target.turn);
      let group: SessionGroup | undefined;
      try {
        group = await this.requestGroup(target, model, groups, await this.dependencies.groupExamples(target.workspace), digest);
      } catch (error) {
        this.logError("Session auto grouping request failed", error);
      }
      if (group) {
        const current = await this.dependencies.readMetadata(target.workspace, target.sessionId);
        if (current) metadata = current;
        const currentSettings = await this.dependencies.loadSettings();
        if (currentSettings.autoGroup.enabled && (metadata?.groups ?? []).length === 0) patch.groups = [group.id];
      }
    }

    if (Object.keys(patch).length === 0) return;
    const current = await this.dependencies.readMetadata(target.workspace, target.sessionId);
    if (patch.groups && (current?.groups ?? []).length > 0) delete patch.groups;
    if (Object.keys(patch).length === 0) return;
    await this.dependencies.writeMetadata(target.workspace, target.sessionId, patch);
    if (patch.groups) target.groupsChanged(patch.groups);
  }

  private async requestTitle(target: AutomationTarget, settings: SessionAutomationSettings, model: Model<Api> | undefined, digest = buildConversationDigest(target.messages)): Promise<string | undefined> {
    if (!model) return undefined;
    const prompt = renderNamingPrompt(settings.autoName.prompt, digest);
    const answer = await this.complete(model, prompt);
    return parseSessionTitle(answer);
  }

  private async requestGroup(target: AutomationTarget, model: Model<Api> | undefined, groups: SessionGroup[], examples: Map<string, string[]>, digest: string): Promise<SessionGroup | undefined> {
    if (!model || groups.length === 0) return undefined;
    const answer = await this.complete(model, renderGroupingPrompt(groups, examples, digest));
    return matchSessionGroup(answer, groups);
  }

  private async complete(model: Model<Api>, prompt: string): Promise<string> {
    const message = await this.dependencies.complete(model, prompt, AbortSignal.timeout(this.dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    if (message.stopReason === "error") throw new Error(message.errorMessage || "Model request failed");
    return contentText(message.content);
  }
}
