import type { AgentSession } from "@earendil-works/pi-coding-agent";

/** Interval to re-check the steering queue for arrivals hidden inside a suppressed queue rebuild. */
const FALLBACK_CHECK_MS = 250;

export interface SteeringGate { queued(): boolean; wait(): Promise<void>; close(): void }

/**
 * Resolves when the Session steering queue becomes non-empty. Events are the fast path; the timer
 * covers arrivals during a queue rebuild, which emits empty and partial queue snapshots.
 */
export function createSteeringGate(session: AgentSession, options: { isSuppressed?: () => boolean } = {}): SteeringGate {
  const waiters = new Set<() => void>();
  let closed = false;
  const queued = () => session.getSteeringMessages().length > 0;
  const check = () => {
    if (closed || waiters.size === 0) return;
    if (options.isSuppressed?.()) return;
    if (!queued()) return;
    for (const resolve of waiters) resolve();
    waiters.clear();
  };
  const unsubscribe = session.subscribe((event) => { if (event.type === "queue_update") check(); });
  const timer = setInterval(check, FALLBACK_CHECK_MS);
  timer.unref();
  return {
    queued,
    wait() {
      if (closed) return Promise.resolve();
      return new Promise<void>((resolve) => { waiters.add(resolve); check(); });
    },
    close() {
      closed = true;
      unsubscribe();
      clearInterval(timer);
      for (const resolve of waiters) resolve();
      waiters.clear();
    },
  };
}
