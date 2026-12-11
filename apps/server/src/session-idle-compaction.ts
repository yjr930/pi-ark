/**
 * Decisions of the idle compaction sweep. The sweep reads a Session list entry, decides whether the
 * Session's last message activity was handled before, and checks the runtime state of the Session
 * before it compacts. All functions here are pure so the behaviour check can drive them directly.
 */

/** Interval of the idle compaction sweep. */
export const IDLE_COMPACTION_SWEEP_MS = 60_000;
/** How long a Session stays excluded after an idle compaction failed with an unexpected error. */
export const IDLE_COMPACTION_ERROR_BACKOFF_MS = 30 * 60_000;

/** pi reports these when the Session has no compactable history left. */
const NOTHING_TO_COMPACT_MESSAGES = ["Nothing to compact (session too small)", "Already compacted"];

/**
 * Whether the inactivity of a Session file is inside the compaction window. The lower bound is
 * inclusive and the upper bound is exclusive: a Session whose provider prompt cache already expired
 * is left unchanged, because compacting it would read the full context at a cache miss.
 */
export function idleCompactionDue(modifiedAt: Date, now: number, minutes: number, maxMinutes: number): boolean {
  const idleMs = now - modifiedAt.getTime();
  return idleMs >= minutes * 60_000 && idleMs < maxMinutes * 60_000;
}

/** The handle state that the idle compaction decision reads. */
export interface IdleCompactionState {
  /** `AgentSession.isIdle`. */
  idle: boolean;
  /** `AgentSession.isCompacting`. */
  compacting: boolean;
  /** `AgentSession.isBashRunning`. */
  bashRunning: boolean;
  /** Whether the runtime status is `running`. */
  runtimeRunning: boolean;
  activeOperations: number;
  queueLength: number;
  /** `AgentSession.pendingMessageCount`. */
  pendingMessages: number;
  pendingQuestions: number;
  pendingApprovals: number;
  /** Whether the Session runs subagent work, owns a detached result, or is an active subagent task. */
  subagentActive: boolean;
  closing: boolean;
  resourceReloading: boolean;
  /** Last activity of the Session file. */
  modifiedAt: Date;
  /** Lower bound of the inactivity window, in minutes. */
  minutes: number;
  /** Upper bound of the inactivity window, in minutes. */
  maxMinutes: number;
  now: number;
}

/**
 * Whether the idle sweep may compact this Session runtime. Every condition protects work that a
 * compaction would interrupt: a running turn, an operation, the queue, questions, approvals,
 * subagent work, a closing handle and a resource reload. The inactivity window is part of the
 * decision, so the same predicate runs before and inside the runtime operation.
 */
export function shouldIdleCompactSession(state: IdleCompactionState): boolean {
  if (state.closing || state.resourceReloading) return false;
  if (!idleCompactionDue(state.modifiedAt, state.now, state.minutes, state.maxMinutes)) return false;
  if (!state.idle || state.compacting || state.bashRunning || state.runtimeRunning) return false;
  if (state.activeOperations > 0 || state.queueLength > 0 || state.pendingMessages > 0) return false;
  if (state.pendingQuestions > 0 || state.pendingApprovals > 0) return false;
  if (state.subagentActive) return false;
  return true;
}

/**
 * Whether the Session's current last message activity was already attempted. The mark stores the
 * activity time that the last attempt used, so an unchanged Session is not attempted twice.
 */
export function idleCompactionAttempted(mark: string | undefined, modifiedAt: Date): boolean {
  return typeof mark === "string" && mark === modifiedAt.toISOString();
}

/** Inputs of the candidate filter that runs before a Session runtime is opened. */
export interface IdleCompactionCandidate {
  /** Last activity of the Session file. */
  modifiedAt: Date;
  messageCount: number;
  archived: boolean;
  /** Whether the Session belongs to a delegation. */
  subagent: boolean;
  /** Persisted attempt mark of the Session. */
  mark?: string;
  /** Time of the last failed attempt in this process, if any. */
  failedAt?: number;
  now: number;
  minutes: number;
  maxMinutes: number;
}

/** Whether the sweep should try this Session file at all. */
export function isIdleCompactionCandidate(candidate: IdleCompactionCandidate): boolean {
  if (candidate.archived || candidate.subagent || candidate.messageCount <= 0) return false;
  if (!idleCompactionDue(candidate.modifiedAt, candidate.now, candidate.minutes, candidate.maxMinutes)) return false;
  if (idleCompactionAttempted(candidate.mark, candidate.modifiedAt)) return false;
  return candidate.failedAt === undefined || candidate.now - candidate.failedAt >= IDLE_COMPACTION_ERROR_BACKOFF_MS;
}

/** The outcome of an attempt that pi rejected, as far as the sweep cares about it. */
export function idleCompactionErrorOutcome(message: string): "nothing" | "error" {
  return NOTHING_TO_COMPACT_MESSAGES.some((known) => message.includes(known)) ? "nothing" : "error";
}
