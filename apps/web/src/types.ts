import type { SubagentOrigin, SubagentSessionState } from "../../server/src/subagent-types";
import type { SessionActivity } from "../../server/src/session-activity";
import type { DeleteCommandApprovalMode, DeleteCommandApprovalSettings } from "../../server/src/tool-approvals";
export type { SubagentSessionState, SubagentRun, SubagentOrigin, SubagentTierSelection } from "../../server/src/subagent-types";
export type { ModelPreset, ModelPresetModelReference, ModelPresetSettings, ModelPresetTier } from "../../server/src/model-presets";
import type { ModelPresetSettings } from "../../server/src/model-presets";
export type { QuestionAnswer, QuestionGroupState, QuestionItem, QuestionOption } from "../../server/src/questions";
export type { ToolApprovalRequest, DeleteCommandApprovalMode, DeleteCommandApprovalSettings } from "../../server/src/tool-approvals";
export type { SessionActivity, SessionActivityKind, SessionActivityStatus } from "../../server/src/session-activity";

export interface Workspace {
  id: string;
  name: string;
  path: string;
}

export type MemoryType = "user" | "feedback" | "project" | "reference";
export type MemoryStatus = "active" | "review" | "archived";
export type MemorySource =
  | { kind: "message"; link: string; entryId: string; sessionId: string }
  | { kind: "manual" | "notebook" }
  | { kind: "external"; url: string };

export interface MemoryDraft {
  type: MemoryType;
  title: string;
  summary: string;
  body: string;
  tags: string[];
  pinned: boolean;
  reviewAfter?: string | null;
  sourceUrl?: string | null;
  fromNotebook?: boolean;
}

export interface MemoryEntry extends Pick<MemoryDraft, "type" | "title" | "summary" | "body" | "tags" | "pinned" | "reviewAfter"> {
  id: string;
  revision: number;
  source: MemorySource;
  status: MemoryStatus;
  createdAt: string;
  updatedAt: string;
  verifiedAt?: string;
  changeReason?: string;
}

export interface MemoryProposal {
  id: string;
  draft: MemoryDraft;
  source: MemorySource;
  status: "pending" | "confirmed" | "dismissed";
  createdAt: string;
  entryId?: string;
}

export interface MemorySettings {
  enabled: boolean;
  autoIndex: boolean;
  proactive: boolean;
  reviewEntries: boolean;
}

export interface GlobalMemorySettingsResponse {
  defaults: MemorySettings;
  prompt: string;
}

export interface WorkspaceMemorySettingsResponse {
  defaults: MemorySettings;
  overrides: Partial<MemorySettings>;
  effective: MemorySettings;
}

export type MemoryOverridesPatch = Partial<Record<keyof MemorySettings, boolean | null>>;

export interface MemorySnapshot extends Pick<MemorySettings, "enabled" | "autoIndex"> {
  entries: MemoryEntry[];
  proposals: MemoryProposal[];
}

export interface MemoryProposalReview {
  proposal: MemoryProposal;
  historical: boolean;
  sourceAvailable: boolean;
  matches: MemoryEntry[];
}

export interface MemoryEntryPatch extends MemoryDraft {
  revision: number;
  status?: MemoryStatus;
  reverify?: boolean;
  changeReason?: string;
}

export interface MemoryConfirmation {
  draft: MemoryDraft;
  target?: Pick<MemoryEntry, "id" | "revision">;
  reviewHistorical?: boolean;
  reason?: string;
}

export interface SessionInfo {
  id: string;
  cwd: string;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  pinned: boolean;
  archived: boolean;
  groups: string[];
  subagentOrigin?: SubagentOrigin;
}

export interface SessionGroup {
  id: string;
  name: string;
}

export interface SessionRuntimeStatus {
  id: string;
  state: "ready" | "running" | "error";
  waitingForAnswer?: boolean;
  waitingForApproval?: boolean;
  runtimeId: string;
  statusRevision: number;
  updateRevision: number;
  errorMessage?: string;
}

export interface SessionStatusView extends SessionRuntimeStatus {
  viewedUpdateRevision: number;
  unread: boolean;
}

export interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  thinkingSignature?: string;
  data?: string;
  mimeType?: string;
  name?: string;
  id?: string;
  arguments?: Record<string, unknown>;
}

export interface AgentMessage {
  role: string;
  content?: string | ContentBlock[];
  timestamp?: number;
  toolName?: string;
  toolCallId?: string;
  nestedCalls?: unknown;
  details?: unknown;
  isError?: boolean;
  stopReason?: string;
  errorMessage?: string;
  entryId?: string;
  messageId?: string;
  provider?: string;
  model?: string;
  responseModel?: string;
  contextWindow?: number;
  summary?: string;
  tokensBefore?: number;
  compaction?: {
    tokensAfter: number;
    systemPromptTokens?: number;
    summaryTokens: number;
    retainedTokens: number;
    durationMs?: number;
    reason?: "manual" | "threshold" | "overflow";
    summarizerInputTokens?: number;
    summarizerOutputTokens?: number;
  };
  fromId?: string | null;
  customType?: string;
  display?: boolean;
  /** Synthetic project instruction message from the Server; the conversation shows it as a read-only card. */
  instructions?: boolean;
  steering?: boolean;
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost?: { total: number } };
}

export interface QueuedMessage {
  id: string;
  mode: "steering" | "followUp";
  text: string;
}

export interface QueueState {
  queue: QueuedMessage[];
  queueRevision: number;
  confirmedOperationId?: string;
}

export interface ModelSpeed {
  /** Median milliseconds from request start to the first output token. */
  ttftMs?: number;
  /** Output tokens per second across the measured model requests. */
  tokensPerSecond?: number;
  /** Completed model requests currently in the measurement window. */
  requests: number;
  /** The newest request is still streaming, so its token count is estimated. */
  live: boolean;
  /** Milliseconds spent in model requests before the first output token, excluding tool execution, waiting and idle time. */
  inputMs: number;
  /** Milliseconds spent in model requests from the first output token to the end of the request. */
  outputMs: number;
}

export interface AgentSnapshot {
  id: string;
  name?: string;
  messages: AgentMessage[];
  messageNumberOffset: number;
  messageSliceOffset?: number;
  totalDisplayMessages: number;
  targetMessageId?: string;
  hasEarlierMessages: boolean;
  isStreaming: boolean;
  isIdle: boolean;
  leafEntryId?: string;
  subagents?: SubagentSessionState;
  model: { provider: string; id: string } | null;
  thinkingLevel: string;
  availableThinkingLevels: string[];
  /** Prompt cache retention applied to this Session's model requests. */
  cacheRetention?: { value: CacheRetentionValue; source: "session" | "default" };
  /** Model preset this Session delegates with; null uses the global default preset. */
  modelPresetId?: string | null;
  queue: QueuedMessage[];
  queueRevision: number;
  activity?: SessionActivity;
  questions?: import("../../server/src/questions").QuestionGroupState[];
  backgroundQuestions?: import("../../server/src/questions").QuestionGroupState[];
  approvals?: import("../../server/src/tool-approvals").ToolApprovalRequest[];
  waitingForAnswer?: boolean;
  waitingForApproval?: boolean;
  rollbackEntryId?: string;
  rollback?: { id: string; targetId: string; restoreEntryId: string; draft: string };
  /** Response speed of this Session's recent model requests. */
  modelSpeed?: ModelSpeed;
  stats: {
    userMessages: number;
    assistantMessages: number;
    toolCalls: number;
    totalMessages: number;
    tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
    cost: number;
    contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
  };
}

export interface FileEntry {
  name: string;
  path: string;
  type: "file" | "directory" | "symlink";
  size: number;
}

export type FileContent = { name: string; path: string; size: number } & ({ kind: "text"; content: string; markdown: boolean } | { kind: "image"; mimeType: string });

export interface ProviderOption {
  id: string;
  name: string;
  configured: boolean;
  authSource?: string;
  authLabel?: string;
  canDisconnect: boolean;
  supportsSubscription: boolean;
  subscriptionName?: string;
  subscriptionLoginLabel?: string;
  usingSubscription: boolean;
  custom?: boolean;
  plugin?: string;
  pluginName?: string;
  pluginAvailable?: boolean;
}

export interface ProviderPluginView {
  id: string;
  name: string;
  description?: string;
  baseUrl: string;
  path: string;
}

export interface ProviderPluginDiagnostic {
  path: string;
  message: string;
}

export interface ProviderPluginsResponse {
  directory: string;
  plugins: ProviderPluginView[];
  errors: ProviderPluginDiagnostic[];
}

export interface ProviderInstanceResult {
  global: GlobalSettings;
  preferences: ModelPreferences;
}

export interface ProviderInstanceCreateResult extends ProviderInstanceResult {
  providerId: string;
}

export interface ProviderPluginsReloadResult extends ProviderInstanceResult {
  plugins: ProviderPluginsResponse;
}

export interface SubscriptionAuthEvent {
  id: number;
  type: "info" | "auth_url" | "device_code" | "progress";
  message?: string;
  url?: string;
  instructions?: string;
  links?: Array<{ url: string; label?: string }>;
  userCode?: string;
  verificationUri?: string;
  expiresInSeconds?: number;
}

export interface SubscriptionAuthFlow {
  id: string;
  providerId: string;
  status: "pending" | "success" | "error" | "cancelled";
  events: SubscriptionAuthEvent[];
  prompt?: { id: string; type: "text" | "secret" | "manual_code" | "select"; message: string; placeholder?: string; options?: Array<{ id: string; label: string; description?: string }> };
  error?: string;
}

export interface ModelOption {
  id: string;
  name: string;
  reasoning: boolean;
  contextWindow: number;
  input: string[];
  thinkingLevels: GlobalSettings["thinkingLevel"][];
}

export interface SessionModelOption extends Omit<ModelOption, "input"> {
  provider: string;
  providerName?: string;
}

export interface ModelPreferenceOption extends SessionModelOption {
  providerName: string;
  enabled: boolean;
}

export interface ModelPreferences {
  models: ModelPreferenceOption[];
  defaultProvider: string;
  defaultModel: string;
  thinkingLevel: GlobalSettings["thinkingLevel"];
}

export interface ModelRefreshResult {
  preferences: ModelPreferences;
  added: string[];
  errors: Array<{ provider: string; message: string }>;
}

export type ReleaseUpdateStage = "idle" | "checking" | "downloading" | "verifying" | "installing" | "ready" | "restarting";

export interface ReleaseUpdateProgress {
  stage: ReleaseUpdateStage;
  message: string;
  targetVersion?: string;
  receivedBytes: number;
  totalBytes: number;
  log: string[];
  error?: string;
  updatedAt: number;
}

export interface ReleaseInfo {
  version: string;
  coreVersion: string;
  corePath: string;
  agentDir: string;
  dataDir: string;
  installPath: string;
  installedRelease: boolean;
  channel: string;
  latestVersion?: string;
  latestUrl?: string;
  updateAvailable: boolean;
  updating: boolean;
  updateProgress?: ReleaseUpdateProgress;
  previousVersion?: string;
  rollbackAvailable: boolean;
  restartScheduled?: boolean;
  restartDelaySeconds?: number;
  commands: { update: string; rollback: string; status: string; logs: string; restart: string };
}

export interface GlobalSettings extends GlobalPreferences {
  provider: string;
  model: string;
  thinkingLevel: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  compactionEnabled: boolean;
  retryEnabled: boolean;
  providers: ProviderOption[];
}

export type TerminalShell = "auto" | "bash" | "zsh" | "fish" | "pwsh" | "powershell" | "git-bash" | "wsl" | "custom";

export interface TerminalSettings {
  shell: TerminalShell;
  executable: string;
  args: string[];
  env: Record<string, string>;
}

export interface TerminalProfile {
  id: TerminalShell;
  label: string;
  executable: string;
  args: string[];
  available: boolean;
}

export interface TerminalSettingsResponse {
  settings: TerminalSettings;
  profiles: TerminalProfile[];
  platform: string;
}

export interface TerminalInfo {
  id: string;
  title: string;
  createdAt: string;
  status: "running" | "exited";
  exitCode?: number;
  shell: string;
  cols: number;
  rows: number;
}

export type FileListSource = "rg" | "git" | "walk";

export interface FileSearchEntry {
  path: string;
  score: number;
}

export interface FileSearchResponse {
  query: string;
  entries: FileSearchEntry[];
  matches: number;
  total: number;
  truncated: boolean;
  source: FileListSource;
  builtAt: number;
  cached: boolean;
}

export type SkillScope = "builtin" | "global" | "workspace";

export type SkillSource = "built-in" | "managed";

export type SkillOrigin = "built-in" | "pi-ark" | "pi" | "agents";

export interface SkillView {
  name: string;
  description: string;
  scope: SkillScope;
  source: SkillSource;
  origin: SkillOrigin;
  location: string;
  enabled: boolean;
  explicitOnly: boolean;
}

export interface SkillDiagnostic {
  path: string;
  message: string;
}

export interface SkillsResponse {
  builtin: SkillView[];
  global: SkillView[];
  workspace: SkillView[];
  diagnostics: SkillDiagnostic[];
}

export interface SkillSelection {
  disabledBuiltin: string[];
  disabledGlobal: string[];
  disabledWorkspace: Record<string, string[]>;
}

export type ExtensionStatus = "loaded" | "failed";

export interface ExtensionToolView {
  name: string;
  active: boolean;
}

export interface ExtensionCommandView {
  name: string;
  description?: string;
}

export interface ExtensionView {
  name: string;
  path: string;
  entry: string;
  status: ExtensionStatus;
  tools: ExtensionToolView[];
  commands: ExtensionCommandView[];
  diagnostics: string[];
}

export interface ExtensionDiagnostic {
  path: string;
  message: string;
}

export interface ExtensionsResponse {
  directory: string;
  extensions: ExtensionView[];
  diagnostics: ExtensionDiagnostic[];
}

export type McpServerSource = "built-in" | "user" | "project";

export type McpServerState = "connected" | "disabled" | "failed" | "needs-sign-in" | "starting";

export interface McpServerView {
  name: string;
  source: McpServerSource;
  advanced: boolean;
  enabled: boolean;
  exposure: string;
  transport: string;
  state: McpServerState;
  tools: string[];
  diagnostics: string[];
}

export interface McpConfiguredServer {
  name: string;
  source: McpServerSource;
  enabled: boolean;
  exposure: string;
  description: string;
  transport: string;
}

export interface McpServersResponse {
  servers: McpServerView[];
  errors: string[];
}

export type McpBrowserState = "not-installed" | "installing" | "installed" | "failed";

export interface McpBrowserStatus {
  state: McpBrowserState;
  version?: string;
  directory: string;
  log?: string;
}

export type CacheRetentionValue = "short" | "long";

export interface GlobalPreferences {
  agent: { systemPrompt: { append: string } };
  files: { showHiddenFiles: boolean; maxPreviewSizeMb: number };
  terminal: TerminalSettings;
  approvals: DeleteCommandApprovalSettings;
  modelPresets: ModelPresetSettings;
  sessionAutomation: SessionAutomationSettings;
  cacheRetention: CacheRetentionValue;
}

export interface SessionAutomationSettings {
  autoName: { enabled: boolean; prompt: string };
  autoGroup: { enabled: boolean };
  utilityModel: { provider: string; id: string } | null;
  /** Summarizes the Session context in the background when inactivity is at least `minutes` and less than `maxMinutes`. */
  idleCompact: { enabled: boolean; minutes: number; maxMinutes: number };
}

export interface SessionAutomationResponse {
  settings: SessionAutomationSettings;
  defaultPrompt: string;
}

export interface ProjectInstructionsSettings {
  /** Delivery of the project instruction files: inside the system prompt or as one hidden Session message. */
  mode: "system" | "message";
  /** User text placed after the generated instruction text in message mode. */
  append: string;
}

export interface ProjectInstructionFile {
  path: string;
  characters: number;
  empty: boolean;
}

export interface ProjectInstructionsResponse {
  settings: ProjectInstructionsSettings;
  files: ProjectInstructionFile[];
  /** Exact text injected into new Sessions in message mode, empty in system mode. */
  preview: string;
}

export interface ApprovalSettingsView {
  global: DeleteCommandApprovalSettings;
  override: DeleteCommandApprovalSettings | null;
  effective: DeleteCommandApprovalSettings;
}
