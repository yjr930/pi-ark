import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { convertToLlm, createAgentSession, SessionManager, type AgentSession, type AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, AssistantMessageEvent, ImageContent } from "@earendil-works/pi-ai";
import type { WebSocket } from "ws";
import type { WorkspaceDefinition } from "./config.js";
import { ensureWorkspaceState, loadGlobalPreferences, piArkAgentDir } from "./config.js";
import { getSessionMetadata, listSessionGroups, removeSessionMetadata, setSessionMetadata } from "./session-metadata.js";
import { readSessionList, type SessionListInfo } from "./session-list.js";
import { idleCompactionErrorOutcome, IDLE_COMPACTION_SWEEP_MS, isIdleCompactionCandidate, shouldIdleCompactSession, type IdleCompactionState } from "./session-idle-compaction.js";
import { cacheRetention, parseCacheRetention } from "./cache-retention.js";
import { createGlobalSettingsManager, type SettingsService } from "./settings.js";
import { saveAttachments, type IncomingAttachment, type SavedAttachment } from "./attachments.js";
import { createReadPiArkLinkTool, READ_PI_ARK_LINK } from "./agent-tools/read-pi-ark-link.js";
import { buildSessionDisplayMessages, MAX_SESSION_MESSAGES, resolveDisplayMessageIndex, STEERING_MESSAGE_TYPE } from "./session-display.js";
import type { SessionActivity, SessionActivityKind, SessionActivityStatus } from "./session-activity.js";
import { SessionReader } from "./session-reader.js";
import type { WorkspaceService } from "./workspaces.js";
import { COMPACTION_TIMING_TYPE, type CompactionTiming } from "./compaction-stats.js";
import { ModelSpeedTracker } from "./model-speed.js";
import { createSubagentTool, SUBAGENT } from "./agent-tools/subagent.js";
import { createSubagentMessageTool, SUBAGENT_MESSAGE } from "./agent-tools/subagent-message.js";
import { createWebfetchTool, WEBFETCH } from "./agent-tools/webfetch.js";
import { createQuestionTools } from "./agent-tools/question.js";
import { createDeleteApprovalExtension, type DeleteApprovalInput } from "./agent-tools/tool-approval.js";
import { loadEffectiveApprovalSettings } from "./approval-settings.js";
import { formatApprovalDenialReason, type ToolApprovalDecision, type ToolApprovalRequest } from "./tool-approvals.js";
import { createMemoryExtension, createMemoryTools, MEMORY_TOOLS } from "./agent-tools/memory.js";
import type { MemoryMessageSource, WorkspaceMemory } from "./workspace-memory.js";
import { answeredOutcome, deriveQuestionGroups, formatOutcomeMessage, normalizeQuestions, QUESTION_STATE_TYPE, QUESTION_TOOLS, questionToken, settledQuestionIds, unansweredOutcome, type QuestionGroupState, type QuestionItem, type QuestionMode, type QuestionOutcome, type QuestionReason } from "./questions.js";
import { SubagentService, subagentResult, SUBAGENT_ROLE_PROMPT, type DelegationTarget, type SubagentConfiguration } from "./subagents.js";
import { resolveModelPreset, THINKING_LEVELS, type ModelPresetSettings } from "./model-presets.js";
import { SessionAutomationService, type AutomationTarget } from "./session-automation.js";
import { isSubagentActive, type SubagentRun, type SubagentTaskInput } from "./subagent-types.js";
import { internalSessionLink, validLeafEntryId } from "./internal-links.js";
import { createResourceLoader as createWorkspaceResourceLoader } from "./resource-loader.js";
import { extensionToolNames } from "./extensions.js";
import { createSteeringGate } from "./steering-gate.js";
import { projectInstructionsContent, PROJECT_INSTRUCTIONS_TYPE } from "./project-instructions.js";
import type { ProjectInstructionsSettings } from "./project-instructions-settings.js";
export { buildSessionDisplayMessages, MAX_SESSION_MESSAGES, sessionMessageId } from "./session-display.js";

const FILE_TOOLS = ["read", "bash", "edit", "write", "ls", "grep", "find"] as const;
type ThinkingLevel = (typeof THINKING_LEVELS)[number];

type QueueItemMode = "steering" | "followUp";
interface QueueItem { id: string; mode: QueueItemMode; text: string; images: Array<NonNullable<SavedAttachment["image"]>> }
interface RollbackMarkerData { targetId: string; restoreEntryId: string; draft: string }
interface AgentClientState { start: number; delivered?: number; stream?: number; targetMessageId?: string; leafEntryId?: string; snapshotsOnly?: boolean }
type SessionRuntimeState = "ready" | "running" | "error";
interface PendingQuestion {
  toolCallId: string;
  mode: QuestionMode;
  token?: string;
  questions: QuestionItem[];
  resolve?: (outcome: QuestionOutcome) => void;
  cleanup?: () => void;
}

interface PendingApproval {
  request: ToolApprovalRequest;
  /** Handle whose Session interface displays the approval card. Subagent calls route to the parent. */
  owner: AgentHandle;
  resolve: (decision: ToolApprovalDecision) => void;
  cleanup?: () => void;
}

/** Caller-specific parts of the shared Session teardown. */
interface TeardownOptions {
  /** Payload for connected clients, sent before the queue is cleared. */
  notice?: unknown;
  /** Cleanup that runs after the queue is cleared and before the Session aborts. */
  beforeAbort?: (handle: AgentHandle) => Promise<void>;
  /** Close frame reason for connected clients; without it the sockets stay open. */
  closeReason?: string;
}

interface AgentHandle {
  workspace: WorkspaceDefinition;
  systemPromptAppend: string;
  session: AgentSession;
  pendingQuestions: Map<string, PendingQuestion>;
  pendingApprovals: Map<string, PendingApproval>;
  clients: Map<WebSocket, AgentClientState>;
  unsubscribe: () => void;
  queue: QueueItem[];
  rebuildingQueue: boolean;
  queueVersion: number;
  queueRevision: number;
  queueRebuildPromise?: Promise<void>;
  activeOperations: number;
  resourceReload?: Promise<void>;
  closing?: boolean;
  /** When Pi-Ark last used this Session; the idle sweep compares it with the idle timeout. */
  lastUsedAt: number;
  displayMessages?: ReturnType<typeof buildSessionDisplayMessages>;
  /** Question groups derived from `displayMessages`; cleared together with it. */
  displayQuestions?: ReturnType<typeof deriveQuestionGroups>;
  runtimeState: SessionRuntimeState;
  runtimeId: string;
  statusRevision: number;
  updateRevision: number;
  pendingError?: string;
  errorMessage?: string;
  compactionStartedAt?: number;
  modelSpeed: ModelSpeedTracker;
  modelSpeedBroadcastAt?: number;
  streamingMessage?: Extract<AgentSessionEvent, { type: "message_update" }>["message"];
  activity?: SessionActivity;
  steeringDeliveries: Array<{ text: string; at: number }>;
  projectInstructions: ProjectInstructionsSettings;
}

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
}

/**
 * Streaming updates carry the whole partial message, so forwarding them unchanged grows
 * traffic with the square of the response length. Keep only the appended text or thinking
 * and send completed tool calls once.
 */
function compactMessageUpdate(event: Extract<AgentSessionEvent, { type: "message_update" }>): Record<string, unknown> | undefined {
  const update = event.assistantMessageEvent;
  const partial = "partial" in update ? update.partial : undefined;
  const base = { type: "message_update", messageTimestamp: partial?.timestamp };
  const content = partial?.content?.["contentIndex" in update ? update.contentIndex : -1];
  switch (update.type) {
    case "text_start": return { ...base, kind: "text_start", contentIndex: update.contentIndex };
    case "text_delta": return { ...base, kind: "text_delta", contentIndex: update.contentIndex, delta: update.delta };
    case "text_end": return { ...base, kind: "text_end", contentIndex: update.contentIndex, content: update.content };
    case "thinking_start": {
      const block = content?.type === "thinking" && content.redacted ? content : undefined;
      return { ...base, kind: "thinking_start", contentIndex: update.contentIndex, ...(block?.thinking ? { thinking: block.thinking } : {}), ...(block?.thinkingSignature ? { thinkingSignature: block.thinkingSignature } : {}) };
    }
    case "thinking_delta": return { ...base, kind: "thinking_delta", contentIndex: update.contentIndex, delta: update.delta };
    case "thinking_end": {
      const block = content?.type === "thinking" ? content : undefined;
      return { ...base, kind: "thinking_end", contentIndex: update.contentIndex, content: update.content, ...(block?.thinkingSignature ? { thinkingSignature: block.thinkingSignature } : {}) };
    }
    case "toolcall_start": {
      const block = content?.type === "toolCall" ? content : undefined;
      return { ...base, kind: "toolcall_start", contentIndex: update.contentIndex, ...(block ? { toolCall: { type: "toolCall", id: block.id, name: block.name, arguments: {} } } : {}) };
    }
    case "toolcall_end": return { ...base, kind: "toolcall_end", contentIndex: update.contentIndex, toolCall: update.toolCall };
    default: return undefined;
  }
}

/** Whether a streaming update carried the first output fragment, ending the first-token wait. */
function assistantOutputStarted(update: AssistantMessageEvent): boolean {
  switch (update.type) {
    case "text_delta":
    case "thinking_delta":
    case "toolcall_delta":
      return Boolean(update.delta);
    case "text_end":
    case "thinking_end":
      return Boolean(update.content);
    case "thinking_start": {
      const block = update.partial.content[update.contentIndex];
      return block?.type === "thinking" && Boolean(block.thinking);
    }
    case "toolcall_start": {
      const block = update.partial.content[update.contentIndex];
      return block?.type === "toolCall" && Object.keys(block.arguments || {}).length > 0;
    }
    default:
      return false;
  }
}

function isCompletedAssistantOutput(message: { role: string; content?: unknown; stopReason?: string }): boolean {
  if (message.role !== "assistant" || message.stopReason === "pending") return false;
  if (typeof message.content === "string") return Boolean(message.content.trim());
  return Array.isArray(message.content) && message.content.some((block) => block && typeof block === "object" && "type" in block && block.type === "text" && "text" in block && typeof block.text === "string" && Boolean(block.text.trim()));
}

function rollbackTargetEntryId(branch: ReturnType<SessionManager["getBranch"]>, latestUserIndex: number): string | undefined {
  let latestMessageId: string | undefined;
  for (let index = branch.length - 1; index > latestUserIndex; index -= 1) {
    const entry = branch[index];
    if (entry.type !== "message") continue;
    latestMessageId ||= entry.id;
    if (isCompletedAssistantOutput(entry.message)) return entry.id;
  }
  return latestMessageId;
}

function messageContentText(message: unknown): string {
  const content = typeof message === "object" && message !== null && "content" in message ? message.content : undefined;
  return typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((block) => block && typeof block === "object" && "type" in block && block.type === "text" && "text" in block && typeof block.text === "string" ? [block.text] : []).join("\n\n") : "";
}

function userMessageText(message: unknown): string {
  return messageContentText(message).split("\n\nAttached files:\n", 1)[0].trim();
}

function isRollbackMarkerData(data: unknown): data is RollbackMarkerData {
  return typeof data === "object" && data !== null && "targetId" in data && typeof data.targetId === "string" && "restoreEntryId" in data && typeof data.restoreEntryId === "string" && "draft" in data && typeof data.draft === "string";
}

const DISPLAY_PAGE_SIZE = 100;
/** Minimum spacing between live model speed updates sent while a response streams. */
const MODEL_SPEED_BROADCAST_MS = 250;

/** How long a Session runtime stays loaded after its last use. */
export const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 10 * 60_000;
/** Interval of the idle eviction sweep. */
const SESSION_IDLE_SWEEP_MS = 60_000;
/** Environment override of the idle timeout, in milliseconds. */
export const SESSION_IDLE_TIMEOUT_ENV = "PI_ARK_SESSION_IDLE_TIMEOUT_MS";

function parseMilliseconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
}

/** Effective idle timeout, read once at load in the `PI_ARK_*` configuration style of this repository. */
export const SESSION_IDLE_TIMEOUT_MS = parseMilliseconds(process.env[SESSION_IDLE_TIMEOUT_ENV]) ?? DEFAULT_SESSION_IDLE_TIMEOUT_MS;

function isDisplayPageBoundary(message: ReturnType<typeof buildSessionDisplayMessages>[number]): boolean {
  return message.role === "user" || message.role === "compactionSummary" || message.role === "branchSummary";
}

function previousDisplayPageStart(messages: ReturnType<typeof buildSessionDisplayMessages>, currentStart = messages.length): number {
  const boundedStart = Math.max(0, Math.min(currentStart, messages.length));
  let nextStart = Math.max(0, boundedStart - DISPLAY_PAGE_SIZE);
  while (nextStart > 0 && !isDisplayPageBoundary(messages[nextStart])) nextStart -= 1;
  return nextStart;
}

/** The handle state that the idle eviction decision reads. */
export interface IdleEvictionState {
  /** Connected WebSocket clients. */
  clients: number;
  /** `AgentSession.isIdle`. */
  idle: boolean;
  /** `AgentSession.isBashRunning`. */
  bashRunning: boolean;
  activeOperations: number;
  pendingQuestions: number;
  pendingApprovals: number;
  queueLength: number;
  /** `AgentSession.pendingMessageCount`. */
  pendingMessages: number;
  rebuildingQueue: boolean;
  /** Whether the runtime status is `running`. */
  runtimeRunning: boolean;
  /** Whether the Session runs a subagent task, owns a detached result, or is an active subagent task. */
  subagentActive: boolean;
  closing: boolean;
  resourceReloading: boolean;
  /** Whether the Session can be opened again after eviction: its JSONL exists, or its subagent task record is available. */
  reopenable: boolean;
  lastUsedAt: number;
  now: number;
  timeoutMs: number;
}

/**
 * Whether the idle sweep may release this Session runtime. Each condition protects work that teardown
 * would interrupt: clients, an operation or run in progress, the queue, questions and approvals,
 * subagent work, a resource reload, and a Session that cannot be opened again.
 */
export function shouldEvictIdleSession(state: IdleEvictionState): boolean {
  if (state.closing || state.resourceReloading || !state.reopenable) return false;
  if (state.clients > 0 || state.activeOperations > 0 || state.rebuildingQueue) return false;
  if (!state.idle || state.bashRunning || state.runtimeRunning) return false;
  if (state.pendingQuestions > 0 || state.pendingApprovals > 0) return false;
  if (state.queueLength > 0 || state.pendingMessages > 0) return false;
  if (state.subagentActive) return false;
  return state.now - state.lastUsedAt > state.timeoutMs;
}

/** MCP servers whose client a Session runtime owns; every stdio server owns one child process group. */
function sessionMcpServers(session: AgentSession): string[] {
  const servers = new Set<string>();
  for (const tool of session.extensionRunner.getAllRegisteredTools()) {
    const [namespace, server] = tool.definition.name.split("__");
    if (namespace === "mcp" && server) servers.add(server);
  }
  return [...servers];
}

export class AgentService {
  private readonly handles = new Map<string, AgentHandle>();
  private readonly opening = new Map<string, Promise<AgentHandle>>();
  /** In-flight idle evictions, so a caller that opens the same Session waits for the teardown. */
  private readonly evictions = new Map<string, Promise<boolean>>();
  /** Session model preset selections, mirroring Session metadata for synchronous snapshots. */
  private readonly sessionPresets = new Map<string, string>();
  readonly subagents: SubagentService;
  private readonly sessionAutomation: SessionAutomationService;
  private readonly scheduledSnapshots = new WeakSet<AgentHandle>();
  private readonly fullSnapshots = new WeakSet<AgentHandle>();
  private idleSweep?: ReturnType<typeof setInterval>;
  private sweepTask?: Promise<number>;
  private sweeping = false;
  private idleCompactSweep?: ReturnType<typeof setInterval>;
  private idleCompactTask?: Promise<number>;
  private idleCompacting = false;
  /** Handle of the compaction that the running sweep executes, so shutdown can abort it. */
  private idleCompactingHandle?: AgentHandle;
  /** Time of the last failed idle compaction per Session, used for an in-process backoff. */
  private readonly idleCompactionFailures = new Map<string, number>();
  private disposed = false;

  private readonly sessionReader: SessionReader;

  constructor(private readonly settings: SettingsService, private readonly workspaces: Pick<WorkspaceService, "get" | "list"> & Partial<Pick<WorkspaceService, "currentRegistration">>, private readonly memory?: WorkspaceMemory, private readonly ensureMemoryStore?: (workspace: WorkspaceDefinition) => Promise<string>) {
    this.sessionReader = new SessionReader(workspaces, (workspace, sessionId) => this.handles.get(this.key(workspace, sessionId))?.session.sessionManager);
    this.subagents = new SubagentService(this.sessionReader, async (workspace, manager, configuration) => (await this.instantiate(workspace, manager, configuration)).session, (workspace, run) => {
      const runs = this.subagents.store.state(workspace, run.parentSessionId).runs;
      for (const sessionId of new Set([run.parentSessionId, ...runs.flatMap((record) => record.tasks.map((task) => task.sessionId))])) {
        const handle = this.handles.get(this.key(workspace, sessionId));
        if (handle) this.broadcast(handle, { type: "subagent-state", subagents: this.subagents.store.state(workspace, sessionId) });
      }
    }, async (workspace, sessionId) => {
      const handle = await this.getOrOpen(workspace, sessionId);
      await handle.resourceReload?.catch(() => undefined);
      this.assertRuntimeAvailable(handle);
      return handle.session;
    }, async (workspace, parent, tierNames) => this.delegationTargets(workspace, parent, tierNames));
    this.sessionAutomation = new SessionAutomationService({
      loadSettings: async () => (await loadGlobalPreferences()).sessionAutomation,
      readMetadata: async (workspace, sessionId) => (await getSessionMetadata(workspace))[sessionId],
      writeMetadata: (workspace, sessionId, patch) => setSessionMetadata(workspace, sessionId, patch),
      listGroups: (workspace) => listSessionGroups(workspace),
      groupExamples: (workspace) => this.groupExamples(workspace),
      resolveModel: (reference) => this.settings.modelRuntime.getModel(reference.provider, reference.id),
      complete: (model, context, signal) => this.settings.modelRuntime.completeSimple(model, context, { maxTokens: 128, signal }),
    });
    this.idleSweep = setInterval(() => this.runIdleSweep(), SESSION_IDLE_SWEEP_MS);
    // The sweep must not keep the process alive when the server shuts down.
    this.idleSweep.unref();
    this.idleCompactSweep = setInterval(() => this.runIdleCompactionSweep(), IDLE_COMPACTION_SWEEP_MS);
    this.idleCompactSweep.unref();
  }

  private key(workspace: WorkspaceDefinition, sessionId: string): string {
    return `${workspace.id}:${sessionId}`;
  }

  /** Resolves the model preset tier of every task in one delegation call. */
  private async delegationTargets(workspace: WorkspaceDefinition, parent: AgentSession, tierNames: Array<string | undefined>): Promise<DelegationTarget[]> {
    const parentModel = parent.model;
    if (!parentModel) throw new Error("A parent Session model is required for delegation");
    const presetId = this.sessionPresets.get(parent.sessionId);
    const parentThinkingLevel = parent.thinkingLevel;
    return Promise.all(tierNames.map(async (tierName) => {
      const resolved = await this.settings.resolveModelTier({ presetId, tierName, parentModel, parentThinkingLevel });
      return { model: resolved.model, thinkingLevel: resolved.thinkingLevel, tier: { presetId: resolved.preset.id, presetName: resolved.preset.name, tierName: resolved.tier.name } };
    }));
  }

  private async presetForSession(workspace: WorkspaceDefinition, sessionId: string) {
    const presets = await this.settings.getModelPresets();
    return resolveModelPreset(presets, this.sessionPresets.get(sessionId));
  }

  memorySourceStatus(workspace: WorkspaceDefinition, source: MemoryMessageSource) {
    return this.sessionReader.memorySourceStatus(workspace, source);
  }

  async list(workspace: WorkspaceDefinition) {
    const sessionDir = await ensureWorkspaceState(workspace);
    const [sessions, metadata] = await Promise.all([readSessionList(workspace.path, sessionDir), getSessionMetadata(workspace), this.subagents.store.load(workspace)]);
    for (const handle of this.handles.values()) {
      const source = this.subagents.store.findTask(workspace, handle.session.sessionId);
      if (handle.workspace.id !== workspace.id || !source || sessions.some((session) => session.id === handle.session.sessionId)) continue;
      sessions.push({ id: handle.session.sessionId, cwd: workspace.path, name: handle.session.sessionName, created: new Date(source.run.createdAt), modified: new Date(source.task.updatedAt || source.task.finishedAt || source.task.startedAt || source.run.createdAt), messageCount: this.snapshotMessages(handle).length, firstMessage: source.task.task });
    }
    return sessions.map((info) => ({ ...info, subagentOrigin: this.subagents.store.state(workspace, info.id).origin, pinned: metadata[info.id]?.pinned || false, archived: metadata[info.id]?.archived || false, groups: metadata[info.id]?.groups || [] })).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.modified.getTime() - a.modified.getTime());
  }

  statuses(workspace: WorkspaceDefinition) {
    const prefix = `${workspace.id}:`;
    return [...this.handles.entries()].filter(([key]) => key.startsWith(prefix)).map(([, handle]) => ({
      id: handle.session.sessionId,
      state: handle.runtimeState,
      waitingForAnswer: this.hasBlockingQuestion(handle),
      waitingForApproval: handle.pendingApprovals.size > 0,
      runtimeId: handle.runtimeId,
      statusRevision: handle.statusRevision,
      updateRevision: handle.updateRevision,
      ...(handle.errorMessage ? { errorMessage: handle.errorMessage } : {}),
    }));
  }

  async updateSession(workspace: WorkspaceDefinition, sessionId: string, patch: { name?: string; pinned?: boolean; archived?: boolean; groups?: string[] }) {
    const cached = this.handles.get(this.key(workspace, sessionId));
    const sessionDir = await ensureWorkspaceState(workspace);
    const path = SessionManager.findById(workspace.path, sessionId, sessionDir);
    if (!cached && !path) throw Object.assign(new Error("Unknown agent session"), { statusCode: 404 });
    let handle = cached;
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw Object.assign(new Error("Session title is required"), { statusCode: 400 });
      handle ||= await this.getOrOpen(workspace, sessionId);
      this.assertRuntimeAvailable(handle);
      handle.session.setSessionName(name);
    }
    if (patch.groups !== undefined) {
      const knownGroups = new Set((await listSessionGroups(workspace)).map((group) => group.id));
      if (patch.groups.some((groupId) => !knownGroups.has(groupId))) throw Object.assign(new Error("Unknown session group"), { statusCode: 400 });
      patch.groups = [...new Set(patch.groups)];
    }
    const metadataPatch = { ...Object.fromEntries(Object.entries(patch).filter(([key]) => key !== "name")) as { pinned?: boolean; archived?: boolean; groups?: string[] }, ...(patch.name !== undefined ? { nameSource: "user" as const } : {}) };
    const current = (await getSessionMetadata(workspace))[sessionId] || { pinned: false, archived: false, groups: [], updatedAt: new Date(0).toISOString() };
    const metadata = Object.keys(metadataPatch).length ? await setSessionMetadata(workspace, sessionId, metadataPatch) : current;
    return { name: handle?.session.sessionName || (path ? SessionManager.open(path, sessionDir).getSessionName() : undefined), ...metadata };
  }

  /** Runs the naming request for one Session on user request, ignoring the switch and the rename lock. */
  async autoName(workspace: WorkspaceDefinition, sessionId: string): Promise<{ name: string }> {
    const handle = await this.getOrOpen(workspace, sessionId);
    return this.sessionAutomation.runManual(this.automationTarget(handle));
  }

  /** Builds the checkpoint input from the current branch and the Session metadata. */
  private automationTarget(handle: AgentHandle): AutomationTarget {
    const messages = this.snapshotMessages(handle);
    const users = messages.filter((message) => message.role === "user" && !("steering" in message && message.steering));
    const runtime: SettingsService["modelRuntime"] | undefined = this.settings.modelRuntime;
    const sessionModel = handle.session.model;
    return {
      workspace: handle.workspace,
      sessionId: handle.session.sessionId,
      turn: users.length,
      title: handle.session.sessionName || "",
      isSubagent: Boolean(this.subagents.store.state(handle.workspace, handle.session.sessionId).origin),
      sessionModel: sessionModel && runtime?.getProvider(sessionModel.provider) ? sessionModel : undefined,
      context: () => ({ systemPrompt: handle.session.systemPrompt, messages: convertToLlm(handle.session.sessionManager.buildSessionContext().messages) }),
      applyName: (name) => { if (!handle.closing) handle.session.setSessionName(name); },
      groupsChanged: (groupIds) => this.broadcast(handle, { type: "session-meta", groups: groupIds }),
    };
  }

  /** Titles of the most recent Sessions in each group, used to describe groups to the model. */
  private async groupExamples(workspace: WorkspaceDefinition): Promise<Map<string, string[]>> {
    const examples = new Map<string, string[]>();
    for (const session of await this.list(workspace)) {
      if (session.archived || session.subagentOrigin || session.groups.length === 0) continue;
      const title = (session.name || session.firstMessage || "").trim();
      if (!title) continue;
      for (const groupId of session.groups) {
        const titles = examples.get(groupId) ?? [];
        if (titles.length < 3) titles.push(title.slice(0, 120));
        examples.set(groupId, titles);
      }
    }
    return examples;
  }

  async setModel(workspace: WorkspaceDefinition, sessionId: string, provider: string, modelId: string): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    const model = await this.settings.resolveModel(provider, modelId);
    await this.withRuntimeOperation(handle, () => handle.session.setModel(model));
    this.sendSnapshot(handle);
  }

  async setThinkingLevel(workspace: WorkspaceDefinition, sessionId: string, level: string): Promise<void> {
    if (!THINKING_LEVELS.includes(level as ThinkingLevel)) throw Object.assign(new Error("Invalid thinking level"), { statusCode: 400 });
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    this.assertRuntimeAvailable(handle);
    handle.session.setThinkingLevel(level as ThinkingLevel);
    this.sendSnapshot(handle);
  }

  /** Stores the Session's own prompt cache retention. The next model request uses it. */
  async setCacheRetention(workspace: WorkspaceDefinition, sessionId: string, value: unknown): Promise<void> {
    const retention = parseCacheRetention(value);
    if (!retention) throw Object.assign(new Error("Cache retention must be short or long"), { statusCode: 400 });
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    await setSessionMetadata(workspace, sessionId, { cacheRetention: retention });
    cacheRetention.setOverride(sessionId, retention);
    this.sendSnapshot(handle);
  }

  /** Stores the preset whose tiers this Session delegates with and reloads the runtime so the tool menu matches. */
  async setModelPreset(workspace: WorkspaceDefinition, sessionId: string, presetId: unknown): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    if (this.subagents.store.state(workspace, sessionId).origin) throw Object.assign(new Error("Model presets are chosen in the parent Session"), { statusCode: 409 });
    if (typeof presetId !== "string") throw Object.assign(new Error("Invalid model preset"), { statusCode: 400 });
    const presets = await this.settings.getModelPresets();
    if (presetId && !presets.presets.some((preset) => preset.id === presetId)) throw Object.assign(new Error("Unknown model preset"), { statusCode: 400 });
    await setSessionMetadata(workspace, sessionId, { modelPreset: presetId || undefined });
    if (presetId) this.sessionPresets.set(sessionId, presetId);
    else this.sessionPresets.delete(sessionId);
    if (this.canReloadResources(handle)) await this.reloadRuntime(handle);
    this.sendSnapshot(handle);
  }

  /** Shares a saved preset list with every open Session so its preset selector and delegation menu stay current. */
  broadcastModelPresets(modelPresets: ModelPresetSettings): void {
    for (const handle of this.handles.values()) this.broadcast(handle, { type: "model-presets", modelPresets });
  }

  async fork(workspace: WorkspaceDefinition, sessionId: string, entryId: string): Promise<{ id: string }> {
    const handle = await this.getOrOpen(workspace, sessionId);
    const entry = handle.session.sessionManager.getEntry(entryId);
    if (entry?.type !== "message" || entry.message.role !== "assistant") throw Object.assign(new Error("Fork target must be an assistant output"), { statusCode: 400 });
    if (!handle.session.sessionManager.getBranch().some((item) => item.id === entryId)) throw Object.assign(new Error("Fork target is not on the active conversation"), { statusCode: 409 });
    const sourcePath = handle.session.sessionFile;
    if (!sourcePath) throw new Error("Session storage is unavailable");
    const sessionDirectory = await ensureWorkspaceState(workspace);
    const forkManager = SessionManager.open(sourcePath, sessionDirectory);
    const path = forkManager.createBranchedSession(entryId);
    if (!path) throw new Error("Session storage is unavailable");
    const source = (await getSessionMetadata(workspace))[sessionId];
    const groups = source?.groups || [];
    const forkedName = handle.session.sessionName ? `${handle.session.sessionName} (fork)` : "";
    const forkedManager = SessionManager.open(path, sessionDirectory);
    if (groups.length || source?.cacheRetention || source?.modelPreset || forkedName) await setSessionMetadata(workspace, forkedManager.getSessionId(), { ...(groups.length ? { groups } : {}), ...(source?.cacheRetention ? { cacheRetention: source.cacheRetention } : {}), ...(source?.modelPreset ? { modelPreset: source.modelPreset } : {}), ...(forkedName ? { nameSource: "user" as const } : {}) });
    const forked = await this.instantiate(workspace, forkedManager);
    if (forkedName) forked.session.setSessionName(forkedName);
    cacheRetention.setOverride(forked.session.sessionId, source?.cacheRetention);
    return { id: forked.session.sessionId };
  }

  async rollbackLatest(workspace: WorkspaceDefinition, sessionId: string, requestedEntryId?: string): Promise<RollbackMarkerData & { id: string }> {
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    return this.withRuntimeOperation(handle, () => this.rollback(handle, requestedEntryId));
  }

  private async rollback(handle: AgentHandle, requestedEntryId?: string): Promise<RollbackMarkerData & { id: string }> {
    if (this.hasBlockingQuestion(handle)) {
      await this.settleQuestions(handle, "rollback", (pending) => pending.mode === "blocking");
      if (!handle.session.isIdle) await handle.session.abort();
      await handle.session.waitForIdle();
    }
    if (handle.pendingApprovals.size > 0) this.settleApprovals(handle, "rollback");
    if (!handle.session.isIdle || handle.session.pendingMessageCount > 0 || this.subagents.hasDetached(handle.workspace, handle.session.sessionId)) throw Object.assign(new Error("Wait for the session and queue to finish before rolling back"), { statusCode: 409 });
    const manager = handle.session.sessionManager;
    if (this.rollbackState(handle)) throw Object.assign(new Error("Restore the rolled back message or send a new message before another rollback"), { statusCode: 409 });
    const branch = manager.getBranch();
    let latestUserIndex = -1;
    for (let index = branch.length - 1; index >= 0; index -= 1) { const entry = branch[index]; if (entry.type === "message" && entry.message.role === "user") { latestUserIndex = index; break; } }
    const latestAssistantId = rollbackTargetEntryId(branch, latestUserIndex);
    if (!latestAssistantId || (requestedEntryId && latestAssistantId !== requestedEntryId)) throw Object.assign(new Error("Only the latest conversation message can be rolled back"), { statusCode: 409 });
    const latestUserEntry = branch[latestUserIndex];
    if (latestUserEntry.type !== "message") throw Object.assign(new Error("Latest user message is unavailable"), { statusCode: 409 });
    const restoreEntryId = manager.getLeafId();
    if (!restoreEntryId) throw Object.assign(new Error("Rollback source is unavailable"), { statusCode: 409 });
    if (latestUserEntry.parentId) {
      const result = await handle.session.navigateTree(latestUserEntry.parentId, { summarize: false });
      if (result.cancelled) throw Object.assign(new Error("Rollback was cancelled"), { statusCode: 409 });
    } else {
      manager.resetLeaf();
      // navigateTree() refreshes the finalized context itself; resetLeaf() does not.
      handle.session.refreshContext();
    }
    const data: RollbackMarkerData = { targetId: latestAssistantId, restoreEntryId, draft: userMessageText(latestUserEntry.message) };
    const markerId = manager.appendCustomEntry("pi-ark.rollback", data satisfies RollbackMarkerData);
    this.invalidateDisplay(handle);
    const messages = this.snapshotMessages(handle);
    this.restoreBackgroundQuestions(handle, this.snapshotQuestions(handle, messages));
    // A rollback patch suits stream=2 clients; legacy and branch clients get the whole window.
    this.sendSnapshot(handle, undefined, messages, { full: false, trim: true });
    return { id: markerId, ...data };
  }

  async restoreRollback(workspace: WorkspaceDefinition, sessionId: string): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    await this.withRuntimeOperation(handle, async () => {
      if (!handle.session.isIdle || handle.session.pendingMessageCount > 0 || this.subagents.hasDetached(handle.workspace, handle.session.sessionId)) throw Object.assign(new Error("Wait for the session and queue to finish before restoring"), { statusCode: 409 });
      const rollback = this.rollbackState(handle);
      if (!rollback) throw Object.assign(new Error("Rolled back message is no longer available to restore"), { statusCode: 409 });
      const result = await handle.session.navigateTree(rollback.restoreEntryId, { summarize: false });
      if (result.cancelled) throw Object.assign(new Error("Restore was cancelled"), { statusCode: 409 });
      handle.session.sessionManager.appendCustomEntry("pi-ark.rollback-restored", { rollbackId: rollback.id });
      this.invalidateDisplay(handle);
      const messages = this.snapshotMessages(handle);
      this.restoreBackgroundQuestions(handle, this.snapshotQuestions(handle, messages));
      // A restore patch suits stream=2 clients; legacy and branch clients get the whole window.
      this.sendSnapshot(handle, undefined, messages, { full: false });
    });
  }

  async updateQueue(workspace: WorkspaceDefinition, sessionId: string, itemId: string, update: { direction?: "up" | "down"; mode?: QueueItemMode }, operationId?: string) {
    if (update.direction && update.direction !== "up" && update.direction !== "down") throw Object.assign(new Error("Unknown queue direction"), { statusCode: 400 });
    if (update.mode && update.mode !== "steering" && update.mode !== "followUp") throw Object.assign(new Error("Unknown queue mode"), { statusCode: 400 });
    const handle = await this.getOrOpen(workspace, sessionId);
    const index = handle.queue.findIndex((item) => item.id === itemId);
    if (index < 0) throw Object.assign(new Error("Queued message is no longer available"), { statusCode: 404 });
    const item = handle.queue[index];
    if (update.mode && update.mode !== item.mode) {
      handle.queue.splice(index, 1);
      item.mode = update.mode;
      let insertAt = handle.queue.length;
      if (update.mode === "steering") {
        insertAt = 0;
        for (let queuedIndex = handle.queue.length - 1; queuedIndex >= 0; queuedIndex -= 1) if (handle.queue[queuedIndex].mode === "steering") { insertAt = queuedIndex + 1; break; }
      }
      handle.queue.splice(insertAt, 0, item);
    } else if (update.direction) {
      const siblings = handle.queue.map((queued, queuedIndex) => queued.mode === item.mode ? queuedIndex : -1).filter((queuedIndex) => queuedIndex >= 0);
      const siblingIndex = siblings.indexOf(index);
      const targetSibling = update.direction === "up" ? siblingIndex - 1 : siblingIndex + 1;
      if (targetSibling < 0 || targetSibling >= siblings.length) return this.queueState(handle, operationId);
      const targetIndex = siblings[targetSibling];
      [handle.queue[index], handle.queue[targetIndex]] = [handle.queue[targetIndex], handle.queue[index]];
    } else throw Object.assign(new Error("Provide a queue update"), { statusCode: 400 });
    this.queueMutation(handle, operationId);
    await this.rebuildQueue(handle);
    return this.queueState(handle, operationId);
  }

  async takeQueuedMessage(workspace: WorkspaceDefinition, sessionId: string, itemId: string, operationId?: string) {
    const handle = await this.getOrOpen(workspace, sessionId);
    const index = handle.queue.findIndex((item) => item.id === itemId);
    if (index < 0) throw Object.assign(new Error("Queued message is no longer available"), { statusCode: 404 });
    const [item] = handle.queue.splice(index, 1);
    this.queueMutation(handle, operationId);
    await this.rebuildQueue(handle);
    return { text: item.text, ...this.queueState(handle, operationId) };
  }

  async mergeFollowUps(workspace: WorkspaceDefinition, sessionId: string, operationId?: string) {
    const handle = await this.getOrOpen(workspace, sessionId);
    const followUps = handle.queue.filter((item) => item.mode === "followUp");
    if (followUps.length < 2) return this.queueState(handle, operationId);
    const firstFollowUpIndex = handle.queue.findIndex((item) => item.mode === "followUp");
    const merged: QueueItem = { id: followUps[0].id, mode: "followUp", text: followUps.map((item) => item.text).join("\n\n"), images: followUps.flatMap((item) => item.images) };
    handle.queue = handle.queue.filter((item) => item.mode !== "followUp");
    handle.queue.splice(firstFollowUpIndex, 0, merged);
    this.queueMutation(handle, operationId);
    await this.rebuildQueue(handle);
    return this.queueState(handle, operationId);
  }

  async delete(workspace: WorkspaceDefinition, sessionId: string): Promise<void> {
    await this.subagents.store.load(workspace);
    const running = this.handles.get(this.key(workspace, sessionId));
    if (running) this.assertRuntimeAvailable(running);
    running?.session.clearQueue();
    this.subagents.cancelDetached(workspace, sessionId);
    if (running) running.steeringDeliveries = [];
    await Promise.all([this.subagents.stop(workspace, sessionId), running && !running.session.isIdle ? running.session.abort() : Promise.resolve()]);
    await this.opening.get(this.key(workspace, sessionId));
    const sessionDir = await ensureWorkspaceState(workspace);
    const path = SessionManager.findById(workspace.path, sessionId, sessionDir);
    const key = this.key(workspace, sessionId);
    const handle = this.handles.get(key);
    if (!path && !handle && !this.subagents.store.findTask(workspace, sessionId)) throw Object.assign(new Error("Unknown agent session"), { statusCode: 404 });
    if (handle) await this.teardownHandle(handle, { notice: { type: "session-deleted" }, beforeAbort: (target) => this.settleDeleted(target), closeReason: "Session deleted" });
    if (path) await unlink(path);
    await rm(join(workspace.path, ".pi-ark", "attachments", sessionId), { recursive: true, force: true });
    await removeSessionMetadata(workspace, sessionId);
    cacheRetention.setOverride(sessionId, undefined);
    this.sessionPresets.delete(sessionId);
    await this.subagents.deleted(workspace, sessionId);
  }

  async create(workspace: WorkspaceDefinition): Promise<{ id: string }> {
    const sessionDir = await ensureWorkspaceState(workspace);
    const manager = SessionManager.create(workspace.path, sessionDir);
    const handle = await this.instantiate(workspace, manager);
    return { id: handle.session.sessionId };
  }

  async connect(workspace: WorkspaceDefinition, sessionId: string, socket: WebSocket, options: { targetMessage?: string; start?: number; leafEntryId?: string; snapshotsOnly?: boolean; stream?: string } = {}): Promise<() => void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    if (options.leafEntryId !== undefined && !validLeafEntryId(options.leafEntryId)) throw Object.assign(new Error("Invalid historical branch entry"), { statusCode: 400 });
    const messages = options.leafEntryId ? buildSessionDisplayMessages(handle.session.sessionManager, undefined, options.leafEntryId) : this.snapshotMessages(handle);
    const defaultStart = previousDisplayPageStart(messages);
    const targetIndex = resolveDisplayMessageIndex(messages, options.targetMessage);
    const targetStart = targetIndex >= 0 ? previousDisplayPageStart(messages, targetIndex + 1) : defaultStart;
    const requestedStart = Number.isInteger(options.start) ? Math.max(0, Math.min(options.start!, messages.length)) : undefined;
    handle.clients.set(socket, { leafEntryId: options.leafEntryId, snapshotsOnly: options.snapshotsOnly, stream: options.stream === "2" ? 2 : undefined, start: requestedStart ?? Math.min(defaultStart, targetStart), ...(targetIndex >= 0 ? { targetMessageId: messages[targetIndex].messageId } : {}) });
    this.sendSnapshot(handle, socket, messages);
    if (handle.streamingMessage && !options.snapshotsOnly && !options.leafEntryId) send(socket, { type: "agent-event", event: { type: "message_start", message: handle.streamingMessage } });
    return () => handle.clients.delete(socket);
  }

  loadEarlier(workspace: WorkspaceDefinition, sessionId: string, socket: WebSocket): void {
    const handle = this.handles.get(this.key(workspace, sessionId));
    const client = handle?.clients.get(socket);
    if (!handle || !client) throw Object.assign(new Error("Agent connection is unavailable"), { statusCode: 409 });
    const messages = client.leafEntryId ? buildSessionDisplayMessages(handle.session.sessionManager, undefined, client.leafEntryId) : this.snapshotMessages(handle);
    client.start = previousDisplayPageStart(messages, client.start);
    this.sendSnapshot(handle, socket, messages);
  }

  async prompt(workspace: WorkspaceDefinition, sessionId: string, text: string, attachments: IncomingAttachment[] = []): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    if (this.subagents.store.state(workspace, sessionId).origin) throw Object.assign(new Error("This subagent is managed by its parent. Send further tasks from the parent Session."), { statusCode: 409 });
    this.assertInteractive(workspace, sessionId);
    await this.withRuntimeOperation(handle, () => this.submitPrompt(handle, text, attachments));
  }

  private async submitPrompt(handle: AgentHandle, text: string, attachments: IncomingAttachment[]): Promise<void> {
    if (handle.session.sessionManager.getEntries().length >= MAX_SESSION_MESSAGES) throw Object.assign(new Error(`Session message limit is ${MAX_SESSION_MESSAGES}`), { statusCode: 409 });
    if (handle.activity && handle.activity.status !== "running") {
      handle.activity = undefined;
      this.scheduleSnapshot(handle);
    }
    await this.settleQuestions(handle, "user_prompt", (pending) => pending.mode === "blocking");
    const saved = attachments.length ? await saveAttachments(handle.workspace, handle.session.sessionId, attachments) : [];
    const attachmentNote = saved.length ? `\n\nAttached files:\n${saved.map((attachment) => `- ${attachment.name}: ${attachment.path}`).join("\n")}` : "";
    const promptText = `${text.trim() || (saved.length ? "Review the attached files." : "")}${attachmentNote}`;
    const images = saved.flatMap((attachment) => attachment.image ? [attachment.image] : []);
    if (handle.session.isStreaming && this.isExtensionCommand(handle, promptText)) {
      await handle.session.prompt(promptText, { images });
    } else if (handle.session.isStreaming) {
      await this.queueFollowUp(handle, promptText, images);
    } else {
      try { await handle.session.prompt(promptText, { images }); }
      catch (error) {
        // pi 1.8 rejects a prompt that reaches a run started after the streaming check above, so queue it like the streaming case.
        if (this.isAgentBusyError(error)) { await this.queueFollowUp(handle, promptText, images); return; }
        if (handle.runtimeState !== "error") {
          this.setRuntimeStatus(handle, "error", error instanceof Error ? error.message : "Agent prompt failed");
          handle.updateRevision += 1;
        }
        throw error;
      }
    }
  }

  /** Whether pi rejected the prompt because another run started before it could be accepted. */
  private isAgentBusyError(error: unknown): boolean {
    return error instanceof Error && error.message.startsWith("Agent is already processing");
  }

  private async queueFollowUp(handle: AgentHandle, text: string, images: ImageContent[]): Promise<void> {
    const queued: QueueItem = { id: randomUUID(), mode: "followUp", text, images };
    handle.queue.push(queued);
    this.publishQueueState(handle);
    try {
      const disposition = await handle.session.followUp(text, images);
      if (disposition !== "queued") { handle.queue = handle.queue.filter((item) => item.id !== queued.id); this.publishQueueState(handle); }
    } catch (error) {
      handle.queue = handle.queue.filter((item) => item.id !== queued.id);
      this.publishQueueState(handle);
      throw error;
    }
  }

  private isExtensionCommand(handle: AgentHandle, text: string): boolean {
    if (!text.startsWith("/")) return false;
    const spaceIndex = text.indexOf(" ");
    const name = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
    return Boolean(name && handle.session.extensionRunner.getCommand(name));
  }

  async answerQuestion(workspace: WorkspaceDefinition, sessionId: string, toolCallId: string, answers: unknown): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    const pending = handle.pendingQuestions.get(toolCallId);
    if (!pending) throw Object.assign(new Error("This question is no longer open"), { statusCode: 409 });
    const outcome = answeredOutcome(pending.questions, answers);
    await this.withRuntimeOperation(handle, async () => {
      if (pending.mode === "blocking") { this.finishQuestion(handle, pending, outcome); return; }
      await this.sendBackgroundAnswer(handle, pending, outcome);
    });
  }

  async dismissQuestion(workspace: WorkspaceDefinition, sessionId: string, toolCallId: string): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    const pending = handle.pendingQuestions.get(toolCallId);
    if (!pending) throw Object.assign(new Error("This question is no longer open"), { statusCode: 409 });
    await this.withRuntimeOperation(handle, async () => {
      if (pending.mode === "blocking") { this.finishQuestion(handle, pending, unansweredOutcome("dismissed")); return; }
      this.closeBackgroundQuestion(handle, pending, unansweredOutcome("dismissed"));
    });
  }

  /** A background answer becomes a user message: it steers a running turn and starts a turn when idle. */
  private async sendBackgroundAnswer(handle: AgentHandle, pending: PendingQuestion, outcome: QuestionOutcome): Promise<void> {
    const streaming = handle.session.isStreaming;
    const sending = handle.session.prompt(formatOutcomeMessage(pending.token, pending.questions, outcome), { streamingBehavior: "steer" });
    this.closeBackgroundQuestion(handle, pending, outcome);
    if (!streaming) {
      void sending.catch((error: unknown) => this.reopenBackgroundQuestion(handle, pending, error));
      return;
    }
    try { await sending; }
    catch (error) {
      this.reopenBackgroundQuestion(handle, pending, error);
      throw error;
    }
  }

  private closeBackgroundQuestion(handle: AgentHandle, pending: PendingQuestion, outcome: QuestionOutcome): void {
    if (handle.pendingQuestions.get(pending.toolCallId) !== pending) return;
    handle.pendingQuestions.delete(pending.toolCallId);
    if (outcome.status === "unanswered") this.recordQuestionSettlement(handle, pending, outcome);
    this.scheduleSnapshot(handle);
  }

  /** Put a question back in the composer panel when its answer could not be delivered. */
  private reopenBackgroundQuestion(handle: AgentHandle, pending: PendingQuestion, error: unknown): void {
    handle.session.sessionManager.appendCustomEntry(QUESTION_STATE_TYPE, { toolCallId: pending.toolCallId, ...(pending.token ? { token: pending.token } : {}), status: "pending" });
    if (!handle.closing && !handle.pendingQuestions.has(pending.toolCallId)) handle.pendingQuestions.set(pending.toolCallId, pending);
    this.setRuntimeStatus(handle, "error", error instanceof Error ? error.message : "Agent prompt failed");
    handle.updateRevision += 1;
    this.scheduleSnapshot(handle);
  }

  /** Custom entries keep closed questions closed across restarts without entering the model context. */
  private recordQuestionSettlement(handle: AgentHandle, pending: PendingQuestion, outcome: QuestionOutcome): void {
    if (pending.mode !== "background") return;
    handle.session.sessionManager.appendCustomEntry(QUESTION_STATE_TYPE, { toolCallId: pending.toolCallId, ...(pending.token ? { token: pending.token } : {}), status: outcome.status, ...(outcome.reason ? { reason: outcome.reason } : {}), answers: outcome.answers });
  }

  private async askQuestion(handle: AgentHandle, toolCallId: string, questions: QuestionItem[], signal?: AbortSignal): Promise<QuestionOutcome> {
    const normalized = normalizeQuestions({ questions });
    if (normalized.length === 0) throw new Error("A question group needs at least one question with options");
    return await new Promise<QuestionOutcome>((resolve) => {
      const pending: PendingQuestion = { toolCallId, mode: "blocking", questions: normalized, resolve };
      handle.pendingQuestions.set(toolCallId, pending);
      if (!signal) return;
      const abort = () => this.finishQuestion(handle, pending, unansweredOutcome("aborted"));
      if (signal.aborted) { abort(); return; }
      signal.addEventListener("abort", abort, { once: true });
      pending.cleanup = () => signal.removeEventListener("abort", abort);
    });
  }

  private async askBackgroundQuestion(handle: AgentHandle, toolCallId: string, questions: QuestionItem[]): Promise<{ token: string }> {
    const normalized = normalizeQuestions({ questions });
    if (normalized.length === 0) throw new Error("A question group needs at least one question with options");
    const used = new Set<string>();
    for (const group of this.questionGroups(handle)) if (group.token) used.add(group.token);
    for (const pending of handle.pendingQuestions.values()) if (pending.token) used.add(pending.token);
    let index = 1;
    while (used.has(questionToken(index))) index += 1;
    const token = questionToken(index);
    handle.pendingQuestions.set(toolCallId, { toolCallId, mode: "background", token, questions: normalized });
    return { token };
  }

  private finishQuestion(handle: AgentHandle, pending: PendingQuestion, outcome: QuestionOutcome): void {
    if (handle.pendingQuestions.get(pending.toolCallId) !== pending) return;
    handle.pendingQuestions.delete(pending.toolCallId);
    pending.cleanup?.();
    pending.resolve?.(outcome);
  }

  private async settleQuestions(handle: AgentHandle, reason: QuestionReason, filter: (pending: PendingQuestion) => boolean = () => true): Promise<void> {
    for (const pending of [...handle.pendingQuestions.values()]) {
      if (!filter(pending)) continue;
      if (pending.mode === "blocking") { this.finishQuestion(handle, pending, unansweredOutcome(reason)); continue; }
      handle.pendingQuestions.delete(pending.toolCallId);
      this.recordQuestionSettlement(handle, pending, unansweredOutcome(reason));
    }
    this.scheduleSnapshot(handle);
  }

  async decideApproval(workspace: WorkspaceDefinition, sessionId: string, approvalId: string, approved: boolean): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    const pending = handle.pendingApprovals.get(approvalId);
    if (!pending) throw Object.assign(new Error("This approval request is no longer open"), { statusCode: 409 });
    this.finishApproval(pending, approved ? { approved: true } : { approved: false, reason: formatApprovalDenialReason(pending.request.command, "denied") });
  }

  private finishApproval(pending: PendingApproval, decision: ToolApprovalDecision): void {
    if (pending.owner.pendingApprovals.get(pending.request.approvalId) !== pending) return;
    pending.owner.pendingApprovals.delete(pending.request.approvalId);
    pending.cleanup?.();
    pending.resolve(decision);
    this.scheduleSnapshot(pending.owner);
  }

  private settleApprovals(handle: AgentHandle, reason: "aborted" | "deleted" | "rollback"): void {
    for (const pending of [...handle.pendingApprovals.values()]) this.finishApproval(pending, { approved: false, reason: formatApprovalDenialReason(pending.request.command, reason) });
  }

  /** Closes the questions and approvals of a deleted Session with the `deleted` reason. */
  private async settleDeleted(handle: AgentHandle): Promise<void> {
    await this.settleQuestions(handle, "deleted");
    this.settleApprovals(handle, "deleted");
  }

  /** `tool_call` hook for bash delete commands. Subagent calls are shown in the parent Session. */
  private async requestDeleteApproval(workspace: WorkspaceDefinition, input: DeleteApprovalInput): Promise<ToolApprovalDecision> {
    const issued = this.handles.get(this.key(workspace, input.sessionId));
    const task = this.subagents.store.findTask(workspace, input.sessionId);
    const parent = task ? this.handles.get(this.key(workspace, task.run.parentSessionId)) : undefined;
    const owner = parent ?? issued;
    if (!owner) return { approved: false, reason: formatApprovalDenialReason(input.command, "unavailable") };
    const approvalId = randomUUID();
    const request: ToolApprovalRequest = {
      approvalId,
      toolCallId: input.toolCallId,
      anchorToolCallId: task ? task.run.toolCallId : input.parentToolCallId ?? input.toolCallId,
      toolName: "bash",
      command: input.command,
      matched: input.matched,
      sessionId: input.sessionId,
      ...(task ? { sessionLink: internalSessionLink(workspace.id, input.sessionId), sessionTitle: task.task.title } : {}),
      requestedAt: Date.now(),
    };
    return await new Promise<ToolApprovalDecision>((resolve) => {
      const pending: PendingApproval = { request, owner, resolve };
      owner.pendingApprovals.set(approvalId, pending);
      const abort = () => this.finishApproval(pending, { approved: false, reason: formatApprovalDenialReason(input.command, "aborted") });
      if (input.signal) {
        if (input.signal.aborted) { abort(); return; }
        input.signal.addEventListener("abort", abort, { once: true });
        pending.cleanup = () => input.signal?.removeEventListener("abort", abort);
      }
      this.scheduleSnapshot(owner);
    });
  }

  private questionGroups(handle: AgentHandle): QuestionGroupState[] {
    return deriveQuestionGroups(this.snapshotMessages(handle));
  }

  private hasBlockingQuestion(handle: AgentHandle): boolean {
    return [...handle.pendingQuestions.values()].some((pending) => pending.mode === "blocking");
  }

  private backgroundQuestions(handle: AgentHandle): QuestionGroupState[] {
    return [...handle.pendingQuestions.values()].filter((pending) => pending.mode === "background").map((pending) => ({
      toolCallId: pending.toolCallId,
      mode: "background" as const,
      ...(pending.token ? { token: pending.token } : {}),
      questions: pending.questions,
      status: "pending" as const,
      answers: [],
    }));
  }

  /** Rebuild open background questions from stored messages and user settlements. */
  private restoreBackgroundQuestions(handle: AgentHandle, groups?: ReturnType<typeof deriveQuestionGroups>): void {
    const settled = settledQuestionIds(handle.session.sessionManager.getBranch());
    const restored = new Map<string, PendingQuestion>();
    for (const group of groups ?? deriveQuestionGroups(buildSessionDisplayMessages(handle.session.sessionManager))) {
      if (group.mode !== "background" || group.status !== "pending" || !group.token || settled.has(group.toolCallId)) continue;
      const existing = handle.pendingQuestions.get(group.toolCallId);
      restored.set(group.toolCallId, existing ?? { toolCallId: group.toolCallId, mode: "background", token: group.token, questions: group.questions });
    }
    for (const [toolCallId, pending] of handle.pendingQuestions) if (pending.mode === "background" && !restored.has(toolCallId)) handle.pendingQuestions.delete(toolCallId);
    for (const [toolCallId, pending] of restored) handle.pendingQuestions.set(toolCallId, pending);
  }

  private healDanglingQuestions(manager: SessionManager): void {
    const calls = new Map<string, string>();
    const results = new Set<string>();
    for (const entry of manager.getBranch()) {
      if (entry.type !== "message") continue;
      const message = entry.message as { role?: string; content?: unknown; toolCallId?: string };
      if (message.role === "assistant" && Array.isArray(message.content)) {
        for (const block of message.content as Array<{ type?: string; id?: string; name?: string }>) {
          if (block?.type !== "toolCall" || typeof block.id !== "string" || typeof block.name !== "string") continue;
          if (QUESTION_TOOLS.includes(block.name as (typeof QUESTION_TOOLS)[number])) calls.set(block.id, block.name);
        }
      }
      if (message.role === "toolResult" && typeof message.toolCallId === "string") results.add(message.toolCallId);
    }
    for (const [toolCallId, toolName] of calls) {
      if (results.has(toolCallId)) continue;
      const content = [{ type: "text" as const, text: JSON.stringify({ status: "unanswered", reason: "aborted", answers: [] }) }];
      manager.appendMessage({ role: "toolResult", toolCallId, toolName, content, isError: false, timestamp: Date.now() });
    }
  }

  async abort(workspace: WorkspaceDefinition, sessionId: string): Promise<void> {
    await this.subagents.store.load(workspace);
    this.subagents.cancelDetached(workspace, sessionId);
    const stopping = this.subagents.stop(workspace, sessionId);
    if (this.subagents.store.findTask(workspace, sessionId) && !this.handles.has(this.key(workspace, sessionId))) { await stopping; return; }
    try {
      const handle = await this.getOrOpen(workspace, sessionId);
      await this.withRuntimeOperation(handle, async () => {
        handle.session.clearQueue();
        handle.steeringDeliveries = [];
        await this.settleQuestions(handle, "aborted", (pending) => pending.mode === "blocking");
        this.settleApprovals(handle, "aborted");
        await Promise.all([stopping, handle.session.isIdle ? Promise.resolve() : handle.session.abort()]);
      });
    } finally { await stopping; }
  }

  async compact(workspace: WorkspaceDefinition, sessionId: string, instructions?: string): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    this.assertInteractive(workspace, sessionId);
    await this.withRuntimeOperation(handle, async () => {
      if (!handle.session.isIdle) throw Object.assign(new Error("Stop the running task before compacting the context."), { statusCode: 409 });
      if (handle.session.isCompacting) throw Object.assign(new Error("This Session is already compacting."), { statusCode: 409 });
      await this.compactSessionRuntime(handle, instructions?.trim() || undefined);
    });
  }

  /**
   * Compacts one loaded Session inside an operation that the caller already owns. The manual route
   * and the idle sweep share this body, so both record the activity, the revision, the timing entry
   * and the failure the same way.
   */
  private async compactSessionRuntime(handle: AgentHandle, instructions?: string) {
    this.beginActivity(handle, "compact");
    try {
      const result = await handle.session.compact(instructions);
      handle.updateRevision += 1;
      return result;
    } catch (error) {
      this.finishActivity(handle, "compact", "error", error instanceof Error ? error.message : "Compaction failed");
      throw error;
    }
  }

  private assertRuntimeAvailable(handle: AgentHandle): void {
    if (handle.closing) throw Object.assign(new Error("The Session is closing"), { statusCode: 409 });
    if (handle.resourceReload) throw Object.assign(new Error("Wait for the Session resources to finish reloading"), { statusCode: 409 });
  }

  private async withRuntimeOperation<T>(handle: AgentHandle, run: () => Promise<T>): Promise<T> {
    this.assertRuntimeAvailable(handle);
    handle.activeOperations += 1;
    this.touch(handle);
    try { return await run(); }
    finally { handle.activeOperations -= 1; }
  }

  private canReloadResources(handle: AgentHandle): boolean {
    return !handle.closing && !handle.resourceReload && handle.activeOperations === 0 && !handle.rebuildingQueue
      && handle.runtimeState !== "running" && handle.session.isIdle && !handle.session.isBashRunning
      && handle.session.pendingMessageCount === 0 && handle.queue.length === 0 && !this.hasBlockingQuestion(handle) && handle.pendingApprovals.size === 0
      && !this.subagents.managesSession(handle.workspace, handle.session.sessionId) && !this.subagents.hasDetached(handle.workspace, handle.session.sessionId);
  }

  async reloadSessionResources(workspace: WorkspaceDefinition, sessionId: string): Promise<void> {
    const handle = await this.getOrOpen(workspace, sessionId);
    if (this.subagents.store.state(workspace, sessionId).origin) throw Object.assign(new Error("Reload resources from the parent Session"), { statusCode: 409 });
    this.assertRuntimeAvailable(handle);
    if (!this.canReloadResources(handle)) throw Object.assign(new Error("Wait for the session and queue to finish, and resolve pending questions and approvals before reloading"), { statusCode: 409 });
    this.beginActivity(handle, "reload");
    try {
      await this.reloadRuntime(handle);
      this.finishActivity(handle, "reload", "done");
    } catch (error) {
      this.finishActivity(handle, "reload", "error", error instanceof Error ? error.message : "Reload failed");
      throw error;
    }
  }

  private async reloadRuntime(handle: AgentHandle): Promise<void> {
    const reload = this.replaceSessionRuntime(handle);
    handle.resourceReload = reload;
    try { await reload; }
    finally { handle.resourceReload = undefined; }
  }

  private async replaceSessionRuntime(handle: AgentHandle): Promise<void> {
    const previous = handle.session;
    const replacement = await this.buildSessionRuntime(handle.workspace, previous.sessionManager, undefined, previous);
    handle.unsubscribe();
    await this.shutdownSession(previous, "reload");
    previous.dispose();
    handle.session = replacement.session;
    handle.steeringDeliveries = [];
    handle.systemPromptAppend = replacement.systemPromptAppend;
    handle.projectInstructions = replacement.projectInstructions;
    // A shutdown handler may have saved state to the shared SessionManager.
    replacement.session.refreshContext();
    handle.unsubscribe = replacement.session.subscribe((event) => this.onEvent(handle, event));
    try {
      await replacement.session.bindExtensions({});
      if (replacement.modelFallbackMessage) this.broadcast(handle, { type: "notice", message: replacement.modelFallbackMessage });
    } finally {
      this.invalidateDisplay(handle);
      this.restoreBackgroundQuestions(handle);
      this.sendSnapshot(handle, undefined, undefined, { full: true });
    }
  }

  private assertInteractive(workspace: WorkspaceDefinition, sessionId: string): void {
    if (this.subagents.store.state(workspace, sessionId).managed) throw Object.assign(new Error("This subagent is managed by its parent. Stop it or wait for completion before continuing the Session."), { statusCode: 409 });
  }

  private openOnce(workspace: WorkspaceDefinition, sessionId: string, open: () => Promise<AgentHandle>): Promise<AgentHandle> {
    const key = this.key(workspace, sessionId);
    // An eviction removes the handle when it finishes. A caller that arrives meanwhile waits for the
    // teardown and opens the Session from disk, so it never receives the handle being torn down.
    const eviction = this.evictions.get(key);
    if (eviction) return eviction.catch(() => undefined).then(() => this.openOnce(workspace, sessionId, open));
    const cached = this.handles.get(key);
    if (cached) { this.touch(cached); return Promise.resolve(cached); }
    const pending = this.opening.get(key);
    if (pending) return pending;
    const operation = open();
    this.opening.set(key, operation);
    void operation.finally(() => { if (this.opening.get(key) === operation) this.opening.delete(key); }).catch(() => undefined);
    return operation;
  }

  private getOrOpen(workspace: WorkspaceDefinition, sessionId: string): Promise<AgentHandle> {
    return this.openOnce(workspace, sessionId, async () => {
      const sessionDir = await ensureWorkspaceState(workspace);
      const path = SessionManager.findById(workspace.path, sessionId, sessionDir);
      if (path) return this.instantiateSession(workspace, SessionManager.open(path, sessionDir));
      await this.subagents.store.load(workspace);
      const source = this.subagents.store.findTask(workspace, sessionId);
      if (!source || source.task.deleted) throw Object.assign(new Error("Unknown agent session"), { statusCode: 404 });
      const manager = SessionManager.create(workspace.path, sessionDir, { id: sessionId });
      manager.appendCustomEntry("pi-ark.subagent-origin", { runId: source.run.id, parentSessionId: source.run.parentSessionId });
      manager.appendSessionInfo(source.task.title);
      const saved = source.task.configuration ?? source.run;
      return this.instantiateSession(workspace, manager, { model: await this.settings.resolveModel(saved.model.provider, saved.model.id), thinkingLevel: saved.thinkingLevel as ThinkingLevel, tools: saved.tools, systemPromptAppend: saved.systemPromptAppend });
    });
  }

  private async subagentTool(workspace: WorkspaceDefinition, sessionId: string) {
    const preset = await this.presetForSession(workspace, sessionId);
    return createSubagentTool(async (toolCallId, tasks: SubagentTaskInput[], signal, onUpdate) => {
      const handle = this.handles.get(this.key(workspace, sessionId));
      if (!handle?.session.model) throw new Error("A parent Session model is required for delegation");
      if (this.subagents.store.state(workspace, sessionId).origin) throw new Error("Delegate tasks from the parent Session");
      const configuration: SubagentConfiguration = { model: handle.session.model, thinkingLevel: handle.session.thinkingLevel, tools: handle.session.getActiveToolNames().filter((name) => name !== SUBAGENT && name !== SUBAGENT_MESSAGE && !QUESTION_TOOLS.includes(name as (typeof QUESTION_TOOLS)[number])), systemPromptAppend: handle.systemPromptAppend };
      // A queued steering message ends this tool call, so the parent loop reaches its next turn boundary.
      const gate = createSteeringGate(handle.session, { isSuppressed: () => handle.rebuildingQueue });
      const runtimeId = handle.runtimeId;
      try {
        return await this.subagents.run(workspace, handle.session, configuration, toolCallId, tasks, signal, onUpdate, {
          steering: () => gate.wait(),
          onDetachedResult: (_workspace, _parentSessionId, run, detachedToolCallId) => {
            if (handle.runtimeId !== runtimeId) return;
            void this.deliverDelegationResult(handle, run, detachedToolCallId);
          },
        });
      } finally { gate.close(); }
    }, { preset: { id: preset.id, name: preset.name }, tiers: preset.tiers.map((tier) => ({ name: tier.name, description: tier.description })) });
  }

  /** Sends a finished detached delegation back into its parent Session as a user message. */
  private async deliverDelegationResult(handle: AgentHandle, run: SubagentRun, toolCallId: string): Promise<void> {
    if (handle.closing || handle.resourceReload || run.parentDeleted) return;
    if (this.handles.get(this.key(handle.workspace, handle.session.sessionId)) !== handle) return;
    const text = `[Delegation result]\n${JSON.stringify(subagentResult(run, "settled"), null, 2)}\n\nRead each task's full result with read_pi_ark_link using its resultLink.`;
    try {
      await this.withRuntimeOperation(handle, async () => {
        // A streaming delivery is mirrored by the Session's own queue events; an idle prompt has no queue event.
        if (!handle.session.isStreaming) handle.steeringDeliveries.push({ text, at: Date.now() });
        const deliver = () => handle.session.isStreaming ? handle.session.prompt(text, { streamingBehavior: "steer" }) : handle.session.prompt(text);
        try { await deliver(); return; }
        catch { /* A run that started meanwhile rejects the plain prompt; retry after it settles. */ }
        await handle.session.waitForIdle();
        try { await deliver(); }
        catch (error) { this.broadcast(handle, { type: "notice", message: `The delegation result for ${toolCallId} could not be delivered: ${error instanceof Error ? error.message : String(error)}` }); }
      });
    } catch (error) {
      if (!handle.closing) this.broadcast(handle, { type: "notice", message: `The delegation result could not be delivered: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  async getGlobalSystemPrompt(workspace: WorkspaceDefinition): Promise<{ content: string; systemPromptPath: string; appendSystemPromptPath: string }> {
    const preferences = await loadGlobalPreferences();
    const systemPromptPath = join(piArkAgentDir, "SYSTEM.md");
    const appendSystemPromptPath = join(piArkAgentDir, "APPEND_SYSTEM.md");
    const settingsManager = createGlobalSettingsManager(workspace.path);
    const resourceLoader = await createWorkspaceResourceLoader({ workspace, globalAppend: preferences.agent.systemPrompt.append, settingsManager, contextFilesInSystemPrompt: preferences.agent.projectInstructions.mode === "system" });
    const extensionTools = extensionToolNames(resourceLoader);
    const tools = [...new Set([...FILE_TOOLS, READ_PI_ARK_LINK, WEBFETCH, SUBAGENT, SUBAGENT_MESSAGE, ...QUESTION_TOOLS, ...extensionTools])];
    const { session } = await createAgentSession({ cwd: workspace.path, settingsManager, sessionManager: SessionManager.inMemory(), tools, customTools: [createReadPiArkLinkTool(this.sessionReader), createWebfetchTool(), await this.subagentTool(workspace, "preview"), createSubagentMessageTool(() => Promise.reject(new Error("Subagent messages are unavailable in the system prompt preview"))), ...createQuestionTools(() => Promise.reject(new Error("Questions are unavailable in the system prompt preview")), () => Promise.reject(new Error("Questions are unavailable in the system prompt preview")))], resourceLoader });
    try { return { content: session.systemPrompt, systemPromptPath, appendSystemPromptPath }; }
    finally { session.dispose(); }
  }

  private instantiate(workspace: WorkspaceDefinition, manager: SessionManager, configuration?: SubagentConfiguration): Promise<AgentHandle> {
    return this.openOnce(workspace, manager.getSessionId(), () => this.instantiateSession(workspace, manager, configuration));
  }

  private async buildSessionRuntime(workspace: WorkspaceDefinition, manager: SessionManager, configuration?: SubagentConfiguration, previous?: AgentSession) {
    await this.subagents.store.load(workspace);
    const origin = this.subagents.store.findTask(workspace, manager.getSessionId());
    const preferences = await loadGlobalPreferences();
    const settingsManager = createGlobalSettingsManager(workspace.path);
    const childConfiguration = origin?.task.configuration ?? origin?.run;
    const systemPromptAppend = configuration?.systemPromptAppend ?? childConfiguration?.systemPromptAppend ?? preferences.agent.systemPrompt.append;
    const memory = origin ? undefined : this.memory;
    const memoryStoreId = () => {
      const current = this.workspaces.currentRegistration ? this.workspaces.currentRegistration(workspace) : workspace;
      if (!current) throw new Error("The Workspace is no longer registered");
      return current.memoryStoreId;
    };
    const ensureMemoryStore = this.ensureMemoryStore?.bind(this, workspace);
    const resourceLoader = await createWorkspaceResourceLoader({
      workspace, globalAppend: origin ? `${systemPromptAppend}\n\n${SUBAGENT_ROLE_PROMPT}` : systemPromptAppend,
      settingsManager, extensionFactories: [...(memory ? [createMemoryExtension(memory, memoryStoreId)] : []), createDeleteApprovalExtension((input) => this.requestDeleteApproval(workspace, input), () => loadEffectiveApprovalSettings(workspace))],
      refreshExtensions: Boolean(previous),
      contextFilesInSystemPrompt: preferences.agent.projectInstructions.mode === "system",
    });
    if (previous) {
      const { errors, runtime } = resourceLoader.getExtensions();
      if (errors.length > 0) {
        runtime.invalidate();
        throw Object.assign(new Error(`Could not load extension: ${errors[0].error}`.slice(0, 1000)), { statusCode: 422 });
      }
    } else this.healDanglingQuestions(manager);
    const modelConfiguration = await this.settings.getSessionModelConfiguration();
    const hasExistingSession = manager.buildSessionContext().messages.length > 0;
    const projectInstructions = preferences.agent.projectInstructions;
    if (projectInstructions.mode === "message" && (previous !== undefined || !hasExistingSession)) {
      const { content } = projectInstructionsContent(workspace, projectInstructions);
      manager.appendCustomMessageEntry(PROJECT_INSTRUCTIONS_TYPE, content, false, { appendedAt: Date.now(), reason: previous ? "reload" : "start" });
    }
    const askQuestion = (toolCallId: string, questions: QuestionItem[], signal?: AbortSignal) => {
      const handle = this.handles.get(this.key(workspace, manager.getSessionId()));
      if (!handle) throw new Error("The Session is not available for questions");
      return this.askQuestion(handle, toolCallId, questions, signal);
    };
    const askBackgroundQuestion = (toolCallId: string, questions: QuestionItem[]) => {
      const handle = this.handles.get(this.key(workspace, manager.getSessionId()));
      if (!handle) throw new Error("The Session is not available for questions");
      return this.askBackgroundQuestion(handle, toolCallId, questions);
    };
    const questionTools = origin ? [] : createQuestionTools(askQuestion, askBackgroundQuestion);
    const extensionTools = extensionToolNames(resourceLoader);
    const memoryEnabled = memory && await Promise.resolve().then(() => memory.isEnabled(memoryStoreId())).catch(() => false);
    const activeTools = [...new Set([...FILE_TOOLS, READ_PI_ARK_LINK, WEBFETCH, ...(!origin ? [SUBAGENT, SUBAGENT_MESSAGE, ...QUESTION_TOOLS] : []), ...extensionTools, ...(memoryEnabled ? MEMORY_TOOLS : [])])];
    const tools = [...new Set([...activeTools, "codemode", ...(memory ? MEMORY_TOOLS : [])])];
    const subagentTool = origin ? undefined : await this.subagentTool(workspace, manager.getSessionId());
    const subagentMessageTool = origin ? undefined : createSubagentMessageTool((sessionIds, message, mode) => this.subagents.message(workspace, manager.getSessionId(), sessionIds, message, mode));
    const customTools = [createReadPiArkLinkTool(this.sessionReader), createWebfetchTool(), ...(subagentTool ? [subagentTool] : []), ...(subagentMessageTool ? [subagentMessageTool] : []), ...questionTools, ...(memory ? createMemoryTools(workspace, memory, memoryStoreId, ensureMemoryStore) : [])];
    const { session, modelFallbackMessage } = await createAgentSession({
      cwd: workspace.path, modelRuntime: this.settings.modelRuntime, sessionManager: manager, settingsManager, tools, customTools, resourceLoader,
      model: previous?.model ?? configuration?.model ?? (hasExistingSession ? undefined : modelConfiguration.model),
      thinkingLevel: previous?.thinkingLevel ?? configuration?.thinkingLevel, scopedModels: modelConfiguration.scopedModels,
      ...(previous ? { sessionStartEvent: { type: "session_start", reason: "reload" } } : {}),
    });
    session.setActiveToolsByName(activeTools);
    return { session, systemPromptAppend, modelFallbackMessage, projectInstructions };
  }

  private async instantiateSession(workspace: WorkspaceDefinition, manager: SessionManager, configuration?: SubagentConfiguration): Promise<AgentHandle> {
    const sessionId = manager.getSessionId();
    const metadata = (await getSessionMetadata(workspace))[sessionId];
    cacheRetention.setOverride(sessionId, metadata?.cacheRetention);
    if (metadata?.modelPreset) this.sessionPresets.set(sessionId, metadata.modelPreset);
    else this.sessionPresets.delete(sessionId);
    const { session, systemPromptAppend, modelFallbackMessage, projectInstructions } = await this.buildSessionRuntime(workspace, manager, configuration);
    try { await session.bindExtensions({}); }
    catch (error) { await this.shutdownSession(session); session.dispose(); throw error; }
    const handle: AgentHandle = {
      workspace,
      systemPromptAppend,
      session,
      pendingQuestions: new Map(),
      pendingApprovals: new Map(),
      clients: new Map(),
      unsubscribe: () => undefined,
      queue: [...session.getSteeringMessages().map((text) => ({ id: randomUUID(), mode: "steering" as const, text, images: [] })), ...session.getFollowUpMessages().map((text) => ({ id: randomUUID(), mode: "followUp" as const, text, images: [] }))],
      rebuildingQueue: false,
      queueVersion: 0,
      queueRevision: 0,
      activeOperations: 0,
      lastUsedAt: Date.now(),
      modelSpeed: new ModelSpeedTracker(),
      runtimeState: "ready",
      runtimeId: randomUUID(),
      statusRevision: 0,
      updateRevision: 0,
      steeringDeliveries: [],
      projectInstructions,
    };
    handle.unsubscribe = session.subscribe((event) => this.onEvent(handle, event));
    this.handles.set(this.key(workspace, session.sessionId), handle);
    this.restoreBackgroundQuestions(handle);
    if (modelFallbackMessage) this.broadcast(handle, { type: "notice", message: modelFallbackMessage });
    return handle;
  }

  private onEvent(handle: AgentHandle, event: AgentSessionEvent): void {
    this.touch(handle);
    if (event.type === "queue_update") {
      if (handle.rebuildingQueue) return;
      this.recordSteeringDeliveries(handle, event.steering);
      this.syncQueue(handle, event.steering, event.followUp);
      this.publishQueueState(handle);
      return;
    }
    if (event.type === "compaction_start") {
      handle.compactionStartedAt = performance.now();
      if (handle.activity?.kind !== "compact" || handle.activity.status !== "running") this.beginActivity(handle, "compact");
    } else if (event.type === "compaction_end") {
      const startedAt = handle.compactionStartedAt;
      handle.compactionStartedAt = undefined;
      if (event.result && !event.aborted) {
        if (handle.projectInstructions.mode === "message") {
          const { content } = projectInstructionsContent(handle.workspace, handle.projectInstructions);
          handle.session.sessionManager.appendCustomMessageEntry(PROJECT_INSTRUCTIONS_TYPE, content, false, { appendedAt: Date.now(), reason: "compact" });
        }
        if (startedAt !== undefined) {
          const entry = [...handle.session.sessionManager.getBranch()].reverse().find((item) => item.type === "compaction");
          if (entry?.type === "compaction" && entry.summary === event.result.summary) handle.session.sessionManager.appendCustomEntry(COMPACTION_TIMING_TYPE, { compactionEntryId: entry.id, durationMs: Math.max(0, Math.round(performance.now() - startedAt)), reason: event.reason } satisfies CompactionTiming);
        }
        this.clearActivity(handle, "compact");
      } else if (event.aborted) this.finishActivity(handle, "compact", "error", "Compaction stopped");
      else if (event.errorMessage) this.finishActivity(handle, "compact", "error", event.errorMessage);
      else this.finishActivity(handle, "compact", "error", "Compaction failed");
    }
    this.trackModelSpeed(handle, event);
    if (event.type === "message_end" && event.message.role === "user") this.markDeliveredSteering(handle, event.message);
    if (event.type === "agent_start") {
      handle.pendingError = undefined;
      this.setRuntimeStatus(handle, "running");
    } else if (event.type === "agent_end" && !event.willRetry) {
      const assistant = [...event.messages].reverse().find((message) => message.role === "assistant");
      handle.pendingError = assistant?.stopReason === "error" ? assistant.errorMessage || "Agent response failed" : undefined;
    } else if (event.type === "auto_retry_end" && !event.success) {
      handle.pendingError = event.finalError || "Agent retry failed";
    } else if (event.type === "agent_settled") {
      const errorMessage = event.aborted ? undefined : handle.pendingError;
      if (!event.aborted) handle.updateRevision += 1;
      this.setRuntimeStatus(handle, errorMessage ? "error" : "ready", errorMessage);
      handle.pendingError = undefined;
    }
    handle.displayMessages = undefined;
    handle.displayQuestions = undefined;
    if (event.type === "message_update") handle.streamingMessage = event.message;
    if (event.type === "message_end" || event.type === "agent_settled") handle.streamingMessage = undefined;
    if (event.type === "message_update") {
      const compact = compactMessageUpdate(event);
      for (const [client, state] of handle.clients) {
        if (state.leafEntryId || state.snapshotsOnly) continue;
        const forwarded = state.stream === 2 ? compact : event;
        if (forwarded !== undefined) send(client, { type: "agent-event", event: forwarded });
      }
    } else for (const [client, state] of handle.clients) if (!state.leafEntryId && !state.snapshotsOnly) send(client, { type: "agent-event", event });
    if (event.type === "message_end" || event.type === "agent_settled" || event.type === "compaction_end" || event.type === "session_info_changed") this.scheduleSnapshot(handle, event.type === "compaction_end");
    if (event.type === "agent_settled" && !event.aborted && !handle.closing) void this.sessionAutomation.onSettled(this.automationTarget(handle));
  }

  private setRuntimeStatus(handle: AgentHandle, state: SessionRuntimeState, errorMessage?: string): void {
    if (handle.runtimeState === state && handle.errorMessage === errorMessage) return;
    handle.runtimeState = state;
    handle.errorMessage = errorMessage;
    handle.statusRevision += 1;
  }

  /** Keeps the Session's model speed window and pushes throttled values while a response streams. */
  private trackModelSpeed(handle: AgentHandle, event: AgentSessionEvent): void {
    if (event.type === "message_start") {
      if (event.message.role === "assistant") handle.modelSpeed.start(event.message as AssistantMessage);
      return;
    }
    if (event.type === "message_update") {
      const outputStarted = assistantOutputStarted(event.assistantMessageEvent);
      handle.modelSpeed.update(event.message as AssistantMessage, outputStarted);
      if (!outputStarted) return;
      const now = Date.now();
      if (now - (handle.modelSpeedBroadcastAt ?? 0) < MODEL_SPEED_BROADCAST_MS) return;
      handle.modelSpeedBroadcastAt = now;
      const modelSpeed = handle.modelSpeed.view(now);
      for (const [client, state] of handle.clients) if (!state.leafEntryId && !state.snapshotsOnly) send(client, { type: "model-speed", modelSpeed });
      return;
    }
    if (event.type === "message_end" && event.message.role === "assistant") handle.modelSpeed.finish(event.message);
  }

  private scheduleSnapshot(handle: AgentHandle, full = false): void {
    if (full) this.fullSnapshots.add(handle);
    if (this.scheduledSnapshots.has(handle)) return;
    this.scheduledSnapshots.add(handle);
    setTimeout(() => {
      this.scheduledSnapshots.delete(handle);
      const sendFull = this.fullSnapshots.delete(handle);
      if ([...this.handles.values()].includes(handle)) this.sendSnapshot(handle, undefined, undefined, { full: sendFull });
    }, 0);
  }

  private beginActivity(handle: AgentHandle, kind: SessionActivityKind): void {
    handle.activity = { id: randomUUID(), kind, status: "running", startedAt: Date.now() };
    this.scheduleSnapshot(handle);
  }

  private finishActivity(handle: AgentHandle, kind: SessionActivityKind, status: Exclude<SessionActivityStatus, "running">, detail?: string): void {
    const activity = handle.activity;
    if (!activity || activity.kind !== kind || activity.status !== "running") return;
    const finishedAt = Date.now();
    handle.activity = { ...activity, status, ...(detail ? { detail } : {}), finishedAt, durationMs: Math.max(0, finishedAt - activity.startedAt) };
    this.scheduleSnapshot(handle);
  }

  private clearActivity(handle: AgentHandle, kind: SessionActivityKind): void {
    if (!handle.activity || handle.activity.kind !== kind) return;
    handle.activity = undefined;
    this.scheduleSnapshot(handle);
  }

  private syncQueue(handle: AgentHandle, steering: readonly string[], followUp: readonly string[]): void {
    const remaining = [...handle.queue];
    const take = (mode: QueueItemMode, text: string): QueueItem => {
      const index = remaining.findIndex((item) => item.mode === mode && item.text === text);
      if (index >= 0) return remaining.splice(index, 1)[0];
      return { id: randomUUID(), mode, text, images: [] };
    };
    handle.queue = [...steering.map((text) => take("steering", text)), ...followUp.map((text) => take("followUp", text))];
  }

  /** Remember which queued steering texts are no longer queued, before the delivered user message arrives. */
  private recordSteeringDeliveries(handle: AgentHandle, steering: readonly string[]): void {
    const remaining = new Map<string, number>();
    for (const text of steering) remaining.set(text, (remaining.get(text) || 0) + 1);
    const now = Date.now();
    for (const item of handle.queue) {
      if (item.mode !== "steering") continue;
      const count = remaining.get(item.text) || 0;
      if (count > 0) { remaining.set(item.text, count - 1); continue; }
      handle.steeringDeliveries.push({ text: item.text, at: now });
    }
    handle.steeringDeliveries = handle.steeringDeliveries.filter((delivery) => now - delivery.at <= 10_000);
  }

  /** Mark a delivered steering user message so the conversation keeps it inside the active run. */
  private markDeliveredSteering(handle: AgentHandle, message: Extract<AgentSessionEvent, { type: "message_end" }>["message"]): void {
    if (handle.steeringDeliveries.length === 0) return;
    const text = messageContentText(message);
    const index = handle.steeringDeliveries.findIndex((delivery) => delivery.text === text && Date.now() - delivery.at <= 10_000);
    if (index < 0) return;
    handle.steeringDeliveries.splice(index, 1);
    // Queue events and the delivery record can both describe one message; the mirror must not mark another entry.
    handle.steeringDeliveries = handle.steeringDeliveries.filter((delivery) => delivery.text !== text || Date.now() - delivery.at > 10_000);
    queueMicrotask(() => {
      if (handle.closing) return;
      const manager = handle.session.sessionManager;
      const entry = [...manager.getBranch()].reverse().find((item) => item.type === "message" && item.message === message);
      if (!entry) return;
      manager.appendCustomEntry(STEERING_MESSAGE_TYPE, { entryId: entry.id });
      this.invalidateDisplay(handle);
      this.scheduleSnapshot(handle);
    });
  }

  private queueState(handle: AgentHandle, confirmedOperationId?: string) {
    return { queue: handle.queue.map(({ id, mode, text }) => ({ id, mode, text })), queueRevision: handle.queueRevision, ...(confirmedOperationId ? { confirmedOperationId } : {}) };
  }

  private publishQueueState(handle: AgentHandle, confirmedOperationId?: string): void {
    handle.queueRevision += 1;
    this.broadcast(handle, { type: "queue-state", ...this.queueState(handle, confirmedOperationId) });
  }

  private queueMutation(handle: AgentHandle, operationId?: string): void {
    handle.queueVersion += 1;
    this.publishQueueState(handle, operationId);
  }

  private rebuildQueue(handle: AgentHandle): Promise<void> {
    if (!handle.queueRebuildPromise) handle.queueRebuildPromise = this.runQueueRebuild(handle).finally(() => { handle.queueRebuildPromise = undefined; });
    return handle.queueRebuildPromise;
  }

  private async runQueueRebuild(handle: AgentHandle): Promise<void> {
    handle.rebuildingQueue = true;
    try {
      while (true) {
        const version = handle.queueVersion;
        const queue = [...handle.queue];
        try {
          handle.session.clearQueue();
          for (const item of queue.filter((queued) => queued.mode === "steering")) await handle.session.steer(item.text, item.images);
          for (const item of queue.filter((queued) => queued.mode === "followUp")) await handle.session.followUp(item.text, item.images);
        } catch (error) {
          this.syncQueue(handle, handle.session.getSteeringMessages(), handle.session.getFollowUpMessages());
          this.publishQueueState(handle);
          throw error;
        }
        if (version !== handle.queueVersion) continue;
        this.syncQueue(handle, handle.session.getSteeringMessages(), handle.session.getFollowUpMessages());
        this.publishQueueState(handle);
        return;
      }
    } finally { handle.rebuildingQueue = false; }
  }

  private rollbackState(handle: AgentHandle): (RollbackMarkerData & { id: string }) | undefined {
    const manager = handle.session.sessionManager;
    let leaf = manager.getLeafEntry();
    // Pi can record initial model metadata again when reloading a branch with no messages.
    // A resource reload also appends project instructions, so look through those entries.
    while (leaf?.type === "model_change" || leaf?.type === "thinking_level_change" || (leaf?.type === "custom_message" && leaf.customType === PROJECT_INSTRUCTIONS_TYPE)) leaf = leaf.parentId ? manager.getEntry(leaf.parentId) : undefined;
    return leaf?.type === "custom" && leaf.customType === "pi-ark.rollback" && isRollbackMarkerData(leaf.data) ? { id: leaf.id, ...leaf.data } : undefined;
  }

  private rollbackEntryId(handle: AgentHandle, state = this.rollbackState(handle)): string | undefined {
    if (state || !handle.session.isIdle || handle.session.pendingMessageCount > 0) return undefined;
    const manager = handle.session.sessionManager;
    const branch = manager.getBranch();
    let latestUserIndex = -1;
    for (let index = branch.length - 1; index >= 0; index -= 1) { const entry = branch[index]; if (entry.type === "message" && entry.message.role === "user") { latestUserIndex = index; break; } }
    if (latestUserIndex < 0) return undefined;
    return rollbackTargetEntryId(branch, latestUserIndex);
  }

  private snapshotMessages(handle: AgentHandle) {
    if (!handle.displayMessages) {
      handle.displayMessages = buildSessionDisplayMessages(handle.session.sessionManager, (provider, model) => this.settings.getModelContextWindow(provider, model));
      handle.displayQuestions = undefined;
    }
    return handle.displayMessages;
  }

  /** Question groups of one display projection; only the cached projection keeps them cached. */
  private snapshotQuestions(handle: AgentHandle, messages: ReturnType<typeof buildSessionDisplayMessages>) {
    if (handle.displayMessages !== messages) return deriveQuestionGroups(messages);
    handle.displayQuestions ||= deriveQuestionGroups(messages);
    return handle.displayQuestions;
  }

  /** Drops the cached display projection and everything derived from it. */
  private invalidateDisplay(handle: AgentHandle): void {
    handle.displayMessages = undefined;
    handle.displayQuestions = undefined;
  }

  private snapshotPayload(handle: AgentHandle, messages: ReturnType<typeof buildSessionDisplayMessages>, client: AgentClientState, full: boolean, trimAllowed: boolean) {
    // A window that starts past the projection end moves back to a page boundary, also when a rollback
    // left fewer messages than the client window start.
    let windowStart = Math.max(0, client.start);
    if (windowStart > 0 && windowStart >= messages.length) windowStart = previousDisplayPageStart(messages);
    const delivered = client.delivered;
    const incremental = !full && client.stream === 2 && windowStart === client.start && delivered !== undefined && delivered >= windowStart;
    // Rollback truncates the projection. An incremental snapshot whose slice is the new total tells
    // the Web to keep the messages before it and drop the rest, so a rollback stays a small patch.
    // Only a rollback may shrink the tail; any other shrinking projection has to send a full window.
    const trim = trimAllowed && incremental && delivered! > messages.length && messages.length >= windowStart;
    const append = incremental && delivered! <= messages.length;
    const incrementalSlice = append ? delivered! : trim ? messages.length : undefined;
    const sliceStart = incrementalSlice ?? windowStart;
    client.start = windowStart;
    client.delivered = messages.length;
    const blockingQuestions = this.snapshotQuestions(handle, messages).filter((group) => group.mode === "blocking");
    const stats = handle.session.getSessionStats();
    const rollbackSupported = !client.leafEntryId && !this.subagents.store.state(handle.workspace, handle.session.sessionId).managed;
    const rollback = rollbackSupported ? this.rollbackState(handle) : undefined;
    const rollbackEntryId = rollbackSupported ? this.rollbackEntryId(handle, rollback) : undefined;
    return {
      type: "snapshot",
      session: {
        id: handle.session.sessionId,
        name: handle.session.sessionName,
        messages: messages.slice(sliceStart),
        messageNumberOffset: windowStart,
        messageSliceOffset: incrementalSlice,
        totalDisplayMessages: messages.length,
        targetMessageId: client.targetMessageId,
        hasEarlierMessages: windowStart > 0,
        isStreaming: client.leafEntryId ? false : handle.session.isStreaming,
        isIdle: client.leafEntryId ? true : handle.session.isIdle,
        leafEntryId: client.leafEntryId,
        subagents: this.subagents.store.state(handle.workspace, handle.session.sessionId),
        model: handle.session.model ? { provider: handle.session.model.provider, id: handle.session.model.id } : null,
        thinkingLevel: handle.session.thinkingLevel,
        availableThinkingLevels: handle.session.getAvailableThinkingLevels(),
        cacheRetention: cacheRetention.status(handle.session.sessionId),
        modelPresetId: this.sessionPresets.get(handle.session.sessionId) ?? null,
        queue: handle.queue.map(({ id, mode, text }) => ({ id, mode, text })),
        activity: client.leafEntryId || !handle.activity ? undefined : { ...handle.activity },
        questions: blockingQuestions,
        backgroundQuestions: client.leafEntryId ? [] : this.backgroundQuestions(handle),
        approvals: client.leafEntryId ? [] : [...handle.pendingApprovals.values()].map((pending) => pending.request),
        waitingForAnswer: client.leafEntryId ? false : this.hasBlockingQuestion(handle),
        waitingForApproval: client.leafEntryId ? false : handle.pendingApprovals.size > 0,
        queueRevision: handle.queueRevision,
        rollbackEntryId,
        rollback,
        modelSpeed: client.leafEntryId ? undefined : handle.modelSpeed.view(),
        stats,
      },
    };
  }

  /**
   * `options.full` forces a full window: `true` for every client (reload, new connection),
   * `false` to prefer a patch where possible while historical branch clients still receive the
   * whole window, and omitted for the per-client defaults of a scheduled snapshot.
   * `options.trim` lets a rollback shrink the client tail with a patch instead of a full window.
   */
  private sendSnapshot(handle: AgentHandle, oneClient?: WebSocket, projectedMessages?: ReturnType<typeof buildSessionDisplayMessages>, options: { full?: boolean; trim?: boolean } = {}): void {
    if (handle.clients.size > 0) this.touch(handle);
    const messages = projectedMessages || this.snapshotMessages(handle);
    const clientMessages = (state: AgentClientState) => state.leafEntryId ? buildSessionDisplayMessages(handle.session.sessionManager, undefined, state.leafEntryId) : messages;
    if (oneClient) {
      const client = handle.clients.get(oneClient);
      if (client) send(oneClient, this.snapshotPayload(handle, clientMessages(client), client, options.full !== false, options.trim === true));
      return;
    }
    for (const [client, state] of handle.clients) send(client, this.snapshotPayload(handle, clientMessages(state), state, options.full === true || (options.full === false && Boolean(state.leafEntryId)), options.trim === true));
  }

  private broadcast(handle: AgentHandle, payload: unknown): void {
    if (handle.clients.size > 0) this.touch(handle);
    for (const [client, state] of handle.clients) if (!state.snapshotsOnly) send(client, payload);
  }

  /**
   * Refreshes the idle timer of a Session. Idle eviction reads `lastUsedAt`, so every path that uses
   * a Session has to refresh it. Instead of editing each API method, these choke points cover them:
   * - `openOnce` resolves the handle for connect, prompt, queue operations, abort, approvals,
   *   questions, steering, resource reload and subagent attach, and refreshes the timer there.
   * - `withRuntimeOperation` and `onEvent` keep a handle alive while an accepted operation or an SDK
   *   event is in progress.
   * - `sendSnapshot` and `broadcast` refresh the timer of a Session with connected clients.
   */
  private touch(handle: AgentHandle): void {
    handle.lastUsedAt = Date.now();
  }

  /** Whether a Session runs subagent work, owns a detached result, or is itself an active subagent task. */
  private hasActiveSubagentWork(workspace: WorkspaceDefinition, sessionId: string): boolean {
    const subagents = this.subagents.store.state(workspace, sessionId);
    return subagents.managed
      || this.subagents.managesSession(workspace, sessionId)
      || this.subagents.hasDetached(workspace, sessionId)
      || subagents.runs.some((run) => run.tasks.some((task) => isSubagentActive(task.state)));
  }

  private idleEvictionState(handle: AgentHandle, now: number): IdleEvictionState {
    const workspace = handle.workspace;
    const sessionId = handle.session.sessionId;
    const source = this.subagents.store.findTask(workspace, sessionId);
    const sessionFile = handle.session.sessionFile;
    return {
      clients: handle.clients.size,
      idle: handle.session.isIdle,
      bashRunning: handle.session.isBashRunning,
      activeOperations: handle.activeOperations,
      pendingQuestions: handle.pendingQuestions.size,
      pendingApprovals: handle.pendingApprovals.size,
      queueLength: handle.queue.length,
      pendingMessages: handle.session.pendingMessageCount,
      rebuildingQueue: handle.rebuildingQueue,
      runtimeRunning: handle.runtimeState === "running",
      subagentActive: this.hasActiveSubagentWork(workspace, sessionId),
      closing: Boolean(handle.closing),
      resourceReloading: Boolean(handle.resourceReload),
      reopenable: (sessionFile !== undefined && existsSync(sessionFile)) || Boolean(source && !source.task.deleted),
      lastUsedAt: handle.lastUsedAt,
      now,
      timeoutMs: SESSION_IDLE_TIMEOUT_MS,
    };
  }

  /**
   * The idle compaction guard state of a loaded Session. `ownOperations` excludes the operation of
   * the caller itself, so the same predicate runs before and inside its runtime operation.
   */
  private idleCompactionState(workspace: WorkspaceDefinition, handle: AgentHandle, session: SessionListInfo, now: number, settings: { minutes: number; maxMinutes: number }, ownOperations = 0): IdleCompactionState {
    return {
      idle: handle.session.isIdle,
      compacting: handle.session.isCompacting,
      bashRunning: handle.session.isBashRunning,
      runtimeRunning: handle.runtimeState === "running",
      activeOperations: Math.max(0, handle.activeOperations - ownOperations),
      queueLength: handle.queue.length,
      pendingMessages: handle.session.pendingMessageCount,
      pendingQuestions: handle.pendingQuestions.size,
      pendingApprovals: handle.pendingApprovals.size,
      subagentActive: this.hasActiveSubagentWork(workspace, handle.session.sessionId),
      closing: Boolean(handle.closing),
      resourceReloading: Boolean(handle.resourceReload),
      modifiedAt: session.modified,
      minutes: settings.minutes,
      maxMinutes: settings.maxMinutes,
      now,
    };
  }

  /** Starts one sweep when the timer fires and no sweep is running. */
  private runIdleSweep(): void {
    if (this.disposed || this.sweeping) return;
    this.sweeping = true;
    const sweep = this.sweepIdleSessions().catch((error: unknown) => {
      console.warn("[session-eviction] Sweep failed", error);
      return 0;
    }).finally(() => {
      this.sweeping = false;
      if (this.sweepTask === sweep) this.sweepTask = undefined;
    });
    this.sweepTask = sweep;
  }

  /** Releases Session runtimes whose last use is older than the idle timeout. */
  private async sweepIdleSessions(): Promise<number> {
    let evicted = 0;
    for (const [key, handle] of [...this.handles]) {
      const now = Date.now();
      if (this.handles.get(key) !== handle || this.opening.has(key) || this.evictions.has(key)) continue;
      if (!shouldEvictIdleSession(this.idleEvictionState(handle, now))) continue;
      const sessionId = handle.session.sessionId;
      const idleMs = now - handle.lastUsedAt;
      const processes = sessionMcpServers(handle.session).length;
      const eviction = this.teardownHandle(handle, { closeReason: "Session idle" });
      this.evictions.set(key, eviction);
      void eviction.finally(() => { if (this.evictions.get(key) === eviction) this.evictions.delete(key); }).catch(() => undefined);
      try { if (!(await eviction)) continue; }
      catch (error) {
        console.warn(`[session-eviction] Teardown failed for ${sessionId}`, error);
        continue;
      }
      evicted += 1;
      console.info(`[session-eviction] ${JSON.stringify({ workspaceId: handle.workspace.id, sessionId, idleMs, processes })}`);
    }
    return evicted;
  }

  /** Starts one idle compaction sweep when the timer fires and no sweep is running. */
  private runIdleCompactionSweep(): void {
    if (this.disposed || this.idleCompacting) return;
    this.idleCompacting = true;
    const sweep = this.sweepIdleCompactions().catch((error: unknown) => {
      console.warn("[idle-compaction] Sweep failed", error);
      return 0;
    }).finally(() => {
      this.idleCompacting = false;
      if (this.idleCompactTask === sweep) this.idleCompactTask = undefined;
    });
    this.idleCompactTask = sweep;
  }

  /**
   * Compacts the context of Sessions whose inactivity is inside the configured window. The sweep
   * reads the settings once, processes candidates sequentially and continues after a failure.
   */
  private async sweepIdleCompactions(): Promise<number> {
    const settings = (await loadGlobalPreferences()).sessionAutomation.idleCompact;
    if (!settings.enabled) return 0;
    let compacted = 0;
    for (const workspace of this.workspaces.list()) {
      // A shutdown ends the sweep instead of starting compactions that the wait would have to cover.
      if (this.disposed) break;
      try { compacted += await this.compactInactiveSessions(workspace, settings); }
      catch (error) { console.warn(`[idle-compaction] Sweep failed for Workspace ${workspace.id}`, error); }
    }
    return compacted;
  }

  /** Compacts the inactive Sessions of one Workspace that still await an attempt. */
  private async compactInactiveSessions(workspace: WorkspaceDefinition, settings: { minutes: number; maxMinutes: number }): Promise<number> {
    const sessionDir = await ensureWorkspaceState(workspace);
    const [sessions, metadata] = await Promise.all([readSessionList(workspace.path, sessionDir), getSessionMetadata(workspace), this.subagents.store.load(workspace)]);
    let compacted = 0;
    for (const session of sessions) {
      // A shutdown stops the sweep between Sessions, so no new model request starts.
      if (this.disposed) break;
      const now = Date.now();
      const key = this.key(workspace, session.id);
      if (!isIdleCompactionCandidate({
        modifiedAt: session.modified,
        messageCount: session.messageCount,
        archived: metadata[session.id]?.archived === true,
        subagent: Boolean(this.subagents.store.state(workspace, session.id).origin) || Boolean(this.subagents.store.findTask(workspace, session.id)),
        mark: metadata[session.id]?.idleCompactActivityAt,
        failedAt: this.idleCompactionFailures.get(key),
        now,
        minutes: settings.minutes,
        maxMinutes: settings.maxMinutes,
      })) continue;
      try { if (await this.compactIdleSession(workspace, session, now, settings)) compacted += 1; }
      catch (error) {
        this.idleCompactionFailures.set(key, Date.now());
        console.warn(`[idle-compaction] Session ${session.id} failed`, error);
      }
    }
    return compacted;
  }

  /**
   * Compacts one inactive Session. A Session without a loaded handle is opened for the compaction
   * and released afterwards, unless a user or another operation took it over meanwhile.
   */
  private async compactIdleSession(workspace: WorkspaceDefinition, session: SessionListInfo, now: number, settings: { minutes: number; maxMinutes: number }): Promise<boolean> {
    const sessionId = session.id;
    const key = this.key(workspace, sessionId);
    const idleMs = now - session.modified.getTime();
    const loaded = this.handles.get(key);
    let handle = loaded;
    if (!handle) {
      try { handle = await this.getOrOpen(workspace, sessionId); }
      catch (error) {
        this.idleCompactionFailures.set(key, Date.now());
        console.warn(`[idle-compaction] Could not open Session ${sessionId}`, error);
        this.logIdleCompaction({ workspaceId: workspace.id, sessionId, idleMs, outcome: "error", detail: error instanceof Error ? error.message : String(error) });
        return false;
      }
    }
    // A user or another operation may own the Session now; a connected client wins over the sweep.
    if (this.handles.get(key) !== handle || handle.closing) return false;
    if (!loaded && handle.clients.size > 0) return false;
    if (!shouldIdleCompactSession(this.idleCompactionState(workspace, handle, session, Date.now(), settings))) return false;
    // A Session that was already compacted and has no message after its last compaction has nothing
    // left to compact. Record the attempt so a later window does not open it again.
    if (!this.hasMessagesAfterCompaction(handle)) {
      this.logIdleCompaction({ workspaceId: workspace.id, sessionId, idleMs, outcome: "nothing", detail: "No messages after the last compaction" });
      await this.markIdleCompactionAttempt(workspace, sessionId, session);
      if (!loaded) await this.releaseIdleCompactedHandle(handle);
      return false;
    }
    let attempt: { outcome: "compacted"; tokensBefore?: number; estimatedTokensAfter?: number } | { outcome: "nothing" | "error"; detail?: string } | { outcome: "skipped"; detail?: string };
    // Opening the Session may have taken long enough for a shutdown to start. Tracking and starting
    // the compaction are synchronous, so this check covers the gap before the handle is abortable.
    if (this.disposed) return false;
    // The sweep tracks its running compaction, so `dispose()` can abort it instead of waiting for
    // the summarization request to finish.
    this.idleCompactingHandle = handle;
    try {
      attempt = await this.withRuntimeOperation(handle, async () => {
        // Re-check inside the operation: only the operation of this attempt may be active.
        if (!shouldIdleCompactSession(this.idleCompactionState(workspace, handle, session, Date.now(), settings, 1))) return { outcome: "skipped" as const };
        if (!loaded && handle.clients.size > 0) return { outcome: "skipped" as const };
        try {
          const result = await this.compactSessionRuntime(handle);
          return {
            outcome: "compacted" as const,
            ...(typeof result.tokensBefore === "number" ? { tokensBefore: result.tokensBefore } : {}),
            ...(typeof result.estimatedTokensAfter === "number" ? { estimatedTokensAfter: result.estimatedTokensAfter } : {}),
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { outcome: idleCompactionErrorOutcome(message), detail: message };
        }
      });
    } catch {
      // The handle closed or started a resource reload before this operation was accepted.
      return false;
    } finally {
      if (this.idleCompactingHandle === handle) this.idleCompactingHandle = undefined;
    }
    if (attempt.outcome === "skipped") return false;
    this.logIdleCompaction({ workspaceId: workspace.id, sessionId, idleMs, ...attempt });
    if (attempt.outcome === "error") this.idleCompactionFailures.set(key, Date.now());
    else {
      this.idleCompactionFailures.delete(key);
      // The mark stores the Session's last message activity time. A compaction appends entries without
      // a new message time, so the mark keeps the unchanged Session out of later windows.
      await this.markIdleCompactionAttempt(workspace, sessionId, session);
    }
    // A handle that was loaded before the sweep stays loaded, even when clients are connected.
    if (!loaded) await this.releaseIdleCompactedHandle(handle);
    return attempt.outcome === "compacted";
  }

  /** Whether the active branch of a Session has a message after its last compaction entry. */
  private hasMessagesAfterCompaction(handle: AgentHandle): boolean {
    const branch = handle.session.sessionManager.getBranch();
    const compactionIndex = branch.findLastIndex((entry) => entry.type === "compaction");
    return branch.slice(compactionIndex + 1).some((entry) => entry.type === "message");
  }

  /** Records the last message activity time for which idle compaction ran, so later windows skip it. */
  private async markIdleCompactionAttempt(workspace: WorkspaceDefinition, sessionId: string, session: SessionListInfo): Promise<void> {
    try { await setSessionMetadata(workspace, sessionId, { idleCompactActivityAt: session.modified.toISOString() }); }
    catch (error) { console.warn(`[idle-compaction] Could not record the attempt for ${sessionId}`, error); }
  }

  /**
   * Releases a runtime that the sweep opened for a compaction. A Session that a user or another
   * operation took over stays loaded.
   */
  private async releaseIdleCompactedHandle(handle: AgentHandle): Promise<void> {
    const key = this.key(handle.workspace, handle.session.sessionId);
    if (this.handles.get(key) !== handle || handle.closing || handle.clients.size > 0 || handle.activeOperations > 0) return;
    const release = this.teardownHandle(handle, { closeReason: "Idle compaction" });
    // Opening the Session waits for this teardown, like it waits for an idle eviction.
    this.evictions.set(key, release);
    void release.finally(() => { if (this.evictions.get(key) === release) this.evictions.delete(key); }).catch(() => undefined);
    try { await release; }
    catch (error) { console.warn(`[idle-compaction] Release failed for ${handle.session.sessionId}`, error); }
  }

  private logIdleCompaction(payload: { workspaceId: string; sessionId: string; idleMs: number; outcome: "compacted" | "nothing" | "error"; detail?: string; tokensBefore?: number; estimatedTokensAfter?: number }): void {
    console.info(`[idle-compaction] ${JSON.stringify(payload)}`);
  }

  async closeWorkspace(workspace: WorkspaceDefinition): Promise<void> {
    const prefix = `${workspace.id}:`;
    await Promise.allSettled([...this.opening].filter(([key]) => key.startsWith(prefix)).map(([, promise]) => promise));
    await Promise.allSettled([...this.evictions].filter(([key]) => key.startsWith(prefix)).map(([, eviction]) => eviction));
    await Promise.allSettled([...this.handles].filter(([key]) => key.startsWith(prefix)).map(async ([, handle]) => {
      await this.teardownHandle(handle, { closeReason: "Workspace closed", beforeAbort: (target) => this.subagents.stop(target.workspace, target.session.sessionId) });
    }));
  }

  async reloadIdleSessions(): Promise<number> {
    const idle = [...this.handles.values()].filter((handle) => this.canReloadResources(handle));
    const results = await Promise.allSettled(idle.map(async (handle) => {
      try { await this.reloadRuntime(handle); }
      catch (reason) {
        this.broadcast(handle, { type: "notice", message: reason instanceof Error ? reason.message : "Session reload failed" });
        throw reason;
      }
    }));
    return results.filter((result) => result.status === "fulfilled").length;
  }

  private async shutdownSession(session: AgentSession, reason: "quit" | "reload" = "quit"): Promise<void> {
    try { await session.extensionRunner.emit({ type: "session_shutdown", reason }); }
    catch { /* Extension cleanup is best effort. */ }
  }

  /**
   * The one shutdown sequence of a loaded Session. The idle sweep, the delete path, the workspace
   * close path and the process dispose path all end here, so the order lives in one place: mark the
   * handle as closing, wait for a resource reload, clear the queue, cancel detached results, run the
   * caller's cleanup, abort, unsubscribe, emit `session_shutdown`, dispose the Session, close the
   * clients, and remove the handle from the registry. Clients are closed after the runtime is
   * disposed, so a shutdown handler cannot deliver a payload to a socket that is already closed.
   */
  private async teardownHandle(handle: AgentHandle, options: TeardownOptions = {}): Promise<boolean> {
    // Two paths can reach the same handle, for example a workspace close and a sweep. The first one
    // claims the handle here and the other returns, so the sequence runs once.
    if (handle.closing) return false;
    const key = this.key(handle.workspace, handle.session.sessionId);
    const sessionId = handle.session.sessionId;
    handle.closing = true;
    await handle.resourceReload?.catch(() => undefined);
    if (options.notice !== undefined) this.broadcast(handle, options.notice);
    handle.session.clearQueue();
    handle.steeringDeliveries = [];
    this.subagents.cancelDetached(handle.workspace, sessionId);
    let removed = false;
    try {
      if (options.beforeAbort) await options.beforeAbort(handle);
    } finally {
      // Releasing the runtime runs even when the caller's cleanup failed, so MCP child processes and
      // subscriptions do not outlive the handle.
      if (!handle.session.isIdle) await handle.session.abort().catch(() => undefined);
      handle.unsubscribe();
      await this.shutdownSession(handle.session);
      handle.session.dispose();
      if (options.closeReason !== undefined) for (const client of handle.clients.keys()) client.close(1000, options.closeReason);
      handle.clients.clear();
      // A concurrent open can replace the map entry, so only the handle that is still registered is removed.
      removed = this.handles.get(key) === handle;
      if (removed) this.handles.delete(key);
      // These maps are keyed by Session ID and would keep the ID after the runtime is released. The
      // Session metadata restores the preset and the cache retention when the Session opens again.
      this.sessionPresets.delete(sessionId);
      cacheRetention.setOverride(sessionId, undefined);
    }
    return removed;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.idleSweep) clearInterval(this.idleSweep);
    this.idleSweep = undefined;
    if (this.idleCompactSweep) clearInterval(this.idleCompactSweep);
    this.idleCompactSweep = undefined;
    // The sweep stops between Sessions once disposed. An already running compaction is aborted here,
    // so waiting for the sweep does not wait for its model request.
    try { this.idleCompactingHandle?.session.abortCompaction(); }
    catch (error) { console.warn("[idle-compaction] Abort on shutdown failed", error); }
    await Promise.all([this.sweepTask?.catch(() => undefined), this.idleCompactTask?.catch(() => undefined)]);
    for (const handle of this.handles.values()) this.subagents.cancelDetached(handle.workspace, handle.session.sessionId);
    await this.subagents.dispose();
    await Promise.allSettled([...this.opening.values()]);
    await Promise.allSettled([...this.evictions.values()]);
    await Promise.all([...this.handles.values()].map((handle) => this.teardownHandle(handle)));
  }
}
