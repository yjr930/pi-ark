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
}

/**
 * Every task of one `subagent` tool call. The run record knows the child Sessions and their
 * states; before the record reaches the browser the call arguments still name all tasks, so a
 * delegation of several tasks never collapses into its first task.
 */
export function subagentCallTasks(call: { arguments?: Record<string, unknown> } | undefined, run: SubagentRun | undefined): SubagentCallTask[] {
  if (run?.tasks.length) return run.tasks.map((task) => ({ title: task.title, state: task.state, sessionLink: task.sessionLink, resultLeafEntryId: task.resultLeafEntryId }));
  const tasks = call?.arguments?.tasks;
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((task) => task && typeof task === "object" && typeof (task as { title?: unknown }).title === "string" && (task as { title: string }).title ? [{ title: (task as { title: string }).title }] : []);
}
