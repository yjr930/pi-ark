export type SessionActivityKind = "compact" | "reload";
export type SessionActivityStatus = "running" | "done" | "error";

/** A session-wide operation that takes long enough to need feedback in the conversation. */
export interface SessionActivity {
  id: string;
  kind: SessionActivityKind;
  status: SessionActivityStatus;
  detail?: string;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
}
