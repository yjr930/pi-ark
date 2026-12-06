import type { SubagentRun } from "./types";

export interface SubagentListItem {
  runId: string;
  sessionId: string;
  sessionLink: string;
  title: string;
  state: SubagentRun["tasks"][number]["state"];
  updatedAt: string;
  error?: string;
}

export function subagentListItems(runs: SubagentRun[]): SubagentListItem[] {
  const latest = new Map<string, SubagentListItem & { deleted?: boolean }>();
  for (const run of [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) for (const task of run.tasks) {
    latest.set(task.sessionId, { runId: run.id, sessionId: task.sessionId, sessionLink: task.sessionLink, title: task.title, state: task.state, updatedAt: task.updatedAt || task.finishedAt || task.startedAt || run.createdAt, error: task.error, deleted: task.deleted });
  }
  return [...latest.values()].filter((item) => !item.deleted).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.sessionId.localeCompare(b.sessionId));
}

export function subagentCounts(items: SubagentListItem[]) {
  return { running: items.filter((item) => item.state === "running").length, complete: items.filter((item) => item.state === "completed").length, total: items.length };
}

export function subagentFinished(item: SubagentListItem): boolean {
  return item.state !== "queued" && item.state !== "running";
}

/** One delegated task of a `subagent` tool call, from the stored run or from the call arguments. */
export interface SubagentCallTask {
  title: string;
  state?: SubagentRun["tasks"][number]["state"];
  sessionLink?: string;
  resultLeafEntryId?: string;
  startedAt?: string;
  finishedAt?: string;
  updatedAt?: string;
}

/**
 * Every task of one `subagent` tool call. The run record knows the child Sessions and their
 * states; before the record reaches the browser the call arguments still name all tasks, so a
 * delegation of several tasks never collapses into its first task.
 */
export function subagentCallTasks(call: { arguments?: Record<string, unknown> } | undefined, run: SubagentRun | undefined): SubagentCallTask[] {
  if (run?.tasks.length) return run.tasks.map((task) => ({ title: task.title, state: task.state, sessionLink: task.sessionLink, resultLeafEntryId: task.resultLeafEntryId, startedAt: task.startedAt, finishedAt: task.finishedAt, updatedAt: task.updatedAt }));
  const tasks = call?.arguments?.tasks;
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((task) => task && typeof task === "object" && typeof (task as { title?: unknown }).title === "string" && (task as { title: string }).title ? [{ title: (task as { title: string }).title }] : []);
}

/**
 * Task records carried by one `subagent` tool result. The tool stores the run in `details`; older
 * records only carry the JSON text, which has the same shape.
 */
export function subagentResultTasks(result: { details?: unknown; content?: unknown } | undefined): SubagentRun["tasks"] {
  if (!result) return [];
  const details = result.details;
  if (details && typeof details === "object" && Array.isArray((details as { tasks?: unknown }).tasks)) return (details as { tasks: SubagentRun["tasks"] }).tasks;
  const text = typeof result.content === "string" ? result.content : Array.isArray(result.content) ? result.content.flatMap((block) => block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string" ? [(block as { text: string }).text] : []).join("\n") : "";
  try {
    const parsed = JSON.parse(text) as { tasks?: unknown };
    return parsed && Array.isArray(parsed.tasks) ? parsed.tasks as SubagentRun["tasks"] : [];
  } catch {
    return [];
  }
}

/**
 * How long one delegated task has been running. A finished task reports the time from its start to
 * its end; a running task reports the time from its start to `now`; a task that never started
 * reports nothing.
 */
export function subagentElapsedMs(task: { startedAt?: string; finishedAt?: string }, now: number): number | undefined {
  if (!task.startedAt) return undefined;
  const startedAt = Date.parse(task.startedAt);
  if (!Number.isFinite(startedAt)) return undefined;
  const finishedAt = task.finishedAt ? Date.parse(task.finishedAt) : Number.NaN;
  return Number.isFinite(finishedAt) ? finishedAt - startedAt : now - startedAt;
}

/** Card label for one delegated task state, for example `running` becomes `Running`. */
export function subagentStateLabel(state: SubagentRun["tasks"][number]["state"]): string {
  return state.charAt(0).toUpperCase() + state.slice(1);
}
