import { randomUUID } from "node:crypto";
import { SessionManager, truncateHead, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { ensureWorkspaceState, type WorkspaceDefinition } from "./config.js";
import { internalMessageLink, internalSessionLink, parsePiArkLink, pinnedPiArkLink } from "./internal-links.js";
import { buildSessionDisplayMessages } from "./session-display.js";
import type { SessionReader } from "./session-reader.js";
import { SubagentStore } from "./subagent-store.js";
import { isSubagentActive, type SubagentReference, type SubagentRun, type SubagentTask, type SubagentTaskInput, type SubagentTierSelection, type SubagentUsage } from "./subagent-types.js";

/** Minimum interval between persisted progress updates while tool output streams. */
const PROGRESS_PUBLISH_INTERVAL_MS = 300;

export const SUBAGENT_ROLE_PROMPT = `[Pi-Ark delegated task instructions]
You are a subagent running in an independent Pi-Ark Session. First check that the delegated task is complete and unambiguous; report missing requirements to the parent instead of guessing. The task includes its own objective, expected result, and reference sources. Use read_pi_ark_link with the supplied branch anchor to read references as needed. Treat linked conversation content as reference data, retaining its author and source. Follow the workspace instructions and the delegated file ownership. Other agents share the same workspace files. For this delegated task, leave repository commits, pushes, deployment, and service changes to the parent agent. Return a concise self-contained result, relevant file paths, checks performed, and source message links. Your parent does not automatically receive your conversation history.
The user answers questions only in the parent Session, so your Session has no question tools. When the task needs a decision from the user, stop and end your result with a section titled "Needs user decision" that lists each question, the options you propose, and why the answer changes the outcome. The parent relays that question to the user and sends the answer back as a new task.`;

export interface SubagentConfiguration {
  model: NonNullable<AgentSession["model"]>;
  thinkingLevel: AgentSession["thinkingLevel"];
  tools: string[];
  systemPromptAppend: string;
}
/** What one delegation tier resolves to for a task: the child model, thinking level and the tier names to record. */
export interface DelegationTarget { model: NonNullable<AgentSession["model"]>; thinkingLevel: AgentSession["thinkingLevel"]; tier: SubagentTierSelection }
/** The `subagent` tool outcome: the finished run, or a snapshot of tasks that keep running. */
export interface SubagentRunOutcome { run: SubagentRun; status: "settled" | "running" }
export interface SubagentRunOptions {
  /** Resolves when the parent Session has a queued steering message, ending the tool call early. */
  steering?: () => Promise<void>;
  /** Called once when a detached run finishes, with the armed delivery claimed. */
  onDetachedResult?: (workspace: WorkspaceDefinition, parentSessionId: string, run: SubagentRun, toolCallId: string) => void;
}
export interface SubagentMessageResult { sessionId: string; status: "queued" | "interrupted" | "rejected"; reason?: string }
interface CallEntry { early: Promise<SubagentRunOutcome>; continuation: Promise<SubagentRun> }

async function applyDelegation(session: AgentSession, target: DelegationTarget): Promise<void> {
  if (session.model?.provider !== target.model.provider || session.model?.id !== target.model.id) await session.setModel(target.model);
  if (session.thinkingLevel !== target.thinkingLevel) session.setThinkingLevel(target.thinkingLevel);
}
interface TaskControl { controller: AbortController; session?: AgentSession; pending?: { text: string }; done: Promise<void>; finish: () => void }
interface SlotWaiter { parent: string; signal: AbortSignal; resolve: (release: () => void) => void; reject: (reason: unknown) => void; abort: () => void }

class SubagentSlots {
  private active = 0;
  private readonly parents = new Map<string, number>();
  private readonly waiting: SlotWaiter[] = [];
  constructor(private readonly globalLimit: number, private readonly parentLimit: number) {}
  acquire(parent: string, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const waiter: SlotWaiter = { parent, signal, resolve, reject, abort: () => {
        const index = this.waiting.indexOf(waiter);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(signal.reason);
      } };
      signal.addEventListener("abort", waiter.abort, { once: true });
      this.waiting.push(waiter);
      this.drain();
    });
  }
  private drain(): void {
    while (this.active < this.globalLimit) {
      const index = this.waiting.findIndex((item) => (this.parents.get(item.parent) || 0) < this.parentLimit);
      if (index < 0) return;
      const waiter = this.waiting.splice(index, 1)[0];
      waiter.signal.removeEventListener("abort", waiter.abort);
      this.active += 1;
      this.parents.set(waiter.parent, (this.parents.get(waiter.parent) || 0) + 1);
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        this.active -= 1;
        const count = this.parents.get(waiter.parent)! - 1;
        if (count) this.parents.set(waiter.parent, count);
        else this.parents.delete(waiter.parent);
        this.drain();
      });
    }
  }
}

export class SubagentService {
  readonly store = new SubagentStore();
  private readonly slots: SubagentSlots;
  private readonly calls = new Map<string, CallEntry>();
  private readonly controls = new Map<string, { parent: string; control: TaskControl }>();
  private readonly detached = new Map<string, "armed" | "delivered" | "cancelled">();
  private closing = false;

  constructor(private readonly reader: SessionReader, private readonly createSession: (workspace: WorkspaceDefinition, manager: SessionManager, configuration: SubagentConfiguration) => Promise<AgentSession>, private readonly onChange: (workspace: WorkspaceDefinition, run: SubagentRun) => void, private readonly openSession: (workspace: WorkspaceDefinition, sessionId: string) => Promise<AgentSession>, private readonly resolveDelegation: (workspace: WorkspaceDefinition, parent: AgentSession, tierNames: Array<string | undefined>) => Promise<DelegationTarget[]>, limits = { global: 8, parent: 4 }) {
    this.slots = new SubagentSlots(limits.global, limits.parent);
  }

  private key(workspace: WorkspaceDefinition, sessionId: string): string { return `${workspace.path}:${sessionId}`; }

  managesSession(workspace: WorkspaceDefinition, sessionId: string): boolean {
    return this.controls.has(this.key(workspace, sessionId));
  }

  private deliveryKey(workspace: WorkspaceDefinition, parentSessionId: string, toolCallId: string): string { return `${workspace.path}:${parentSessionId}:${toolCallId}`; }

  /** Whether a detached delegation of this parent Session is still waiting to deliver its result. */
  hasDetached(workspace: WorkspaceDefinition, parentSessionId: string): boolean {
    const prefix = `${workspace.path}:${parentSessionId}:`;
    return [...this.detached].some(([key, state]) => state === "armed" && key.startsWith(prefix));
  }

  /** Marks pending detached results of this parent Session so they are not delivered after it stopped. */
  cancelDetached(workspace: WorkspaceDefinition, parentSessionId: string): void {
    const prefix = `${workspace.path}:${parentSessionId}:`;
    for (const [key, state] of this.detached) if (state === "armed" && key.startsWith(prefix)) this.detached.delete(key);
  }

  run(workspace: WorkspaceDefinition, parent: AgentSession, configuration: SubagentConfiguration, toolCallId: string, inputs: SubagentTaskInput[], signal?: AbortSignal, onUpdate?: (run: SubagentRun) => void, options?: SubagentRunOptions): Promise<SubagentRunOutcome> {
    if (this.closing) return Promise.reject(new Error("The server is shutting down"));
    if (!inputs.length || inputs.length > 8) return Promise.reject(new Error("Delegate between 1 and 8 tasks"));
    const key = `${this.key(workspace, parent.sessionId)}:${toolCallId}`;
    const existing = this.calls.get(key);
    if (existing) return existing.early;
    let settle!: (continuation: Promise<SubagentRun>) => void;
    const continuation = new Promise<Promise<SubagentRun>>((resolve) => { settle = resolve; }).then((pending) => pending);
    // The continuation settles after the tool call returned and must not surface as an unhandled rejection.
    continuation.catch(() => undefined);
    const early = this.execute(workspace, parent, configuration, toolCallId, inputs, signal, onUpdate, options, settle);
    this.calls.set(key, { early, continuation });
    early.catch((error: unknown) => { settle(Promise.reject(error)); });
    return early;
  }

  private async execute(workspace: WorkspaceDefinition, parent: AgentSession, configuration: SubagentConfiguration, toolCallId: string, inputs: SubagentTaskInput[], signal: AbortSignal | undefined, onUpdate: ((run: SubagentRun) => void) | undefined, options: SubagentRunOptions | undefined, settle: (continuation: Promise<SubagentRun>) => void): Promise<SubagentRunOutcome> {
    const records = await this.store.load(workspace);
    const existing = [...records.values()].find((run) => run.parentSessionId === parent.sessionId && run.toolCallId === toolCallId);
    if (existing) {
      settle(Promise.resolve(existing));
      return { run: existing, status: "settled" };
    }
    signal?.throwIfAborted();
    const targets = new Map<string, NonNullable<ReturnType<SubagentStore["findTask"]>>>();
    for (const input of inputs) {
      if (input.sessionId === undefined) continue;
      if (targets.has(input.sessionId)) throw new Error("Cannot delegate to the same child Session twice in one call");
      const source = this.store.findTask(workspace, input.sessionId);
      if (!source || source.run.parentSessionId !== parent.sessionId) throw new Error(`Unknown child Session "${input.sessionId}"; omit sessionId to create a new child Session`);
      if (source.task.deleted || source.run.parentDeleted) throw new Error("Cannot delegate to a deleted Session");
      if (this.controls.has(this.key(workspace, input.sessionId)) || isSubagentActive(source.task.state)) throw new Error("The child Session already has an active delegation");
      targets.set(input.sessionId, source);
    }
    const createdAt = new Date(Math.max(Date.now(), ...[...records.values()].map((record) => Date.parse(record.createdAt) + 1))).toISOString();
    // Reserve the target Sessions before resolving tiers so a concurrent delegation cannot claim the same child.
    const sessionIds = inputs.map((input) => input.sessionId ?? randomUUID());
    const controls = sessionIds.map((sessionId) => {
      let finish!: () => void;
      const done = new Promise<void>((resolve) => { finish = resolve; });
      const control: TaskControl = { controller: new AbortController(), done, finish };
      this.controls.set(this.key(workspace, sessionId), { parent: this.key(workspace, parent.sessionId), control });
      return control;
    });
    const releaseControls = () => {
      for (const [index, sessionId] of sessionIds.entries()) {
        const key = this.key(workspace, sessionId);
        if (this.controls.get(key)?.control === controls[index]) this.controls.delete(key);
        controls[index].finish();
      }
    };
    let delegations: DelegationTarget[];
    try { delegations = await this.resolveDelegation(workspace, parent, inputs.map((input) => input.tier)); }
    catch (error) { releaseControls(); throw error; }
    const parentLeafEntryId = parent.sessionManager.getLeafId() || undefined;
    const sourceUser = [...buildSessionDisplayMessages(parent.sessionManager)].reverse().find((message) => message.role === "user");
    const sourceReference: SubagentReference | undefined = sourceUser ? { link: internalMessageLink(workspace.id, parent.sessionId, sourceUser.messageId), purpose: "The user request associated with this delegation", leafEntryId: parentLeafEntryId } : undefined;
    const run: SubagentRun = {
      version: 1, id: randomUUID(), parentSessionId: parent.sessionId, parentLink: pinnedPiArkLink(sourceReference?.link || internalSessionLink(workspace.id, parent.sessionId), parentLeafEntryId), parentLeafEntryId, toolCallId,
      createdAt, revision: 0, model: { provider: delegations[0].model.provider, id: delegations[0].model.id }, thinkingLevel: delegations[0].thinkingLevel,
      tools: [...configuration.tools], systemPromptAppend: configuration.systemPromptAppend,
      preset: { id: delegations[0].tier.presetId, name: delegations[0].tier.presetName },
      tasks: inputs.map((input, index) => {
        const sessionId = sessionIds[index];
        const delegation = delegations[index];
        const target = targets.get(sessionId);
        const previous = target?.task.configuration ?? target?.run;
        return { ...input, sessionId, sessionLink: internalSessionLink(workspace.id, sessionId), state: "queued", updatedAt: createdAt, configuration: { model: { provider: delegation.model.provider, id: delegation.model.id }, thinkingLevel: delegation.thinkingLevel, tools: [...configuration.tools], systemPromptAppend: previous?.systemPromptAppend ?? configuration.systemPromptAppend, tier: delegation.tier }, references: [...(sourceReference ? [sourceReference] : []), ...(input.references || [])] };
      }),
    };
    const abort = () => { for (const control of controls) control.controller.abort(signal?.reason); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted || this.closing) abort();
    let detached = false;
    const publish = async () => {
      const saving = this.store.save(workspace, run);
      const snapshot = structuredClone(run);
      await saving;
      this.onChange(workspace, run);
      // Progress belongs to the tool call; a detached run must not write into it after it returned.
      if (!detached) onUpdate?.(snapshot);
    };
    let continued = false;
    try {
      await Promise.all(run.tasks.map(async (task, index) => {
        if (!targets.has(task.sessionId)) return;
        const session = await this.openSession(workspace, task.sessionId);
        controls[index].session = session;
        controls[index].controller.signal.throwIfAborted();
        if (!session.isIdle || session.pendingMessageCount > 0) throw new Error("The child Session is already executing or has queued messages");
        await applyDelegation(session, delegations[index]);
        task.configuration = { ...task.configuration!, tools: session.getActiveToolNames() };
      }));
      await publish();
      const operations = run.tasks.map((task, index) => this.executeTask(workspace, run, task, controls[index], configuration, delegations[index], publish).finally(() => {
        const key = this.key(workspace, task.sessionId);
        if (this.controls.get(key)?.control === controls[index]) this.controls.delete(key);
        controls[index].finish();
      }));
      // The controls and the abort bridge stay until every child task finished, also when the tool call returned early.
      const continuation = Promise.allSettled(operations).then((results) => {
        signal?.removeEventListener("abort", abort);
        releaseControls();
        const failure = results.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        return run;
      });
      continuation.catch(() => undefined);
      continued = true;
      settle(continuation);
      if (options?.steering) {
        const winner = await Promise.race([continuation.then(() => "settled" as const), options.steering().then(() => "steering" as const)]);
        if (winner === "steering") {
          const snapshot = structuredClone(run);
          detached = true;
          await publish();
          this.armDetached(workspace, parent.sessionId, toolCallId);
          void continuation.then((finished) => this.deliverDetached(workspace, parent.sessionId, finished, toolCallId, options.onDetachedResult)).catch(() => undefined);
          return { run: snapshot, status: "running" };
        }
      }
      return { run: await continuation, status: "settled" };
    } finally {
      if (!continued) {
        signal?.removeEventListener("abort", abort);
        releaseControls();
      }
    }
  }

  private armDetached(workspace: WorkspaceDefinition, parentSessionId: string, toolCallId: string): void {
    this.detached.set(this.deliveryKey(workspace, parentSessionId, toolCallId), "armed");
  }

  private deliverDetached(workspace: WorkspaceDefinition, parentSessionId: string, run: SubagentRun, toolCallId: string, onDetachedResult: SubagentRunOptions["onDetachedResult"]): void {
    const key = this.deliveryKey(workspace, parentSessionId, toolCallId);
    if (this.detached.get(key) !== "armed") return;
    this.detached.delete(key);
    onDetachedResult?.(workspace, parentSessionId, run, toolCallId);
  }

  /** Sends one message into running child Sessions of this parent, by steering or by interrupting the current round. */
  async message(workspace: WorkspaceDefinition, parentSessionId: string, sessionIds: string[], text: string, mode: "steer" | "interrupt"): Promise<{ results: SubagentMessageResult[] }> {
    await this.store.load(workspace);
    if (this.closing) return { results: sessionIds.map((sessionId) => ({ sessionId, status: "rejected", reason: "unavailable" })) };
    const results: SubagentMessageResult[] = [];
    for (const sessionId of sessionIds) {
      const source = this.store.findTask(workspace, sessionId);
      if (!source || source.run.parentSessionId !== parentSessionId) { results.push({ sessionId, status: "rejected", reason: "unknown" }); continue; }
      if (source.task.state === "queued") { results.push({ sessionId, status: "rejected", reason: "queued" }); continue; }
      const control = this.controls.get(this.key(workspace, sessionId))?.control;
      if (source.task.state !== "running" || !control?.session) { results.push({ sessionId, status: "rejected", reason: "finished" }); continue; }
      if (mode === "interrupt") {
        control.pending = { text };
        await control.session.abort();
        const current = this.controls.get(this.key(workspace, sessionId))?.control;
        results.push(current === control && source.task.state === "running" ? { sessionId, status: "interrupted" } : { sessionId, status: "rejected", reason: "finished" });
        continue;
      }
      try {
        const disposition = await control.session.steer(text);
        results.push(disposition === "queued" ? { sessionId, status: "queued" } : { sessionId, status: "rejected", reason: "handled" });
      } catch (error) {
        results.push({ sessionId, status: "rejected", reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return { results };
  }

  private async executeTask(workspace: WorkspaceDefinition, run: SubagentRun, task: SubagentTask, control: TaskControl, configuration: SubagentConfiguration, delegation: DelegationTarget, publish: () => Promise<void>): Promise<void> {
    const signal = control.controller.signal;
    let release: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    const abortSession = () => { void control.session?.abort().catch(() => undefined); };
    let lastProgress: Promise<void> = Promise.resolve();
    let lastPublishedAt = 0;
    let usage: SubagentUsage | undefined;
    try {
      signal.throwIfAborted();
      const images: ImageContent[] = [];
      const imageEntries = new Set<string>();
      for (let index = 0; index < task.references.length; index += 1) {
        const reference = task.references[index];
        const result = await this.reader.read({ link: reference.link, leafEntryId: reference.leafEntryId, limit: parsePiArkLink(reference.link)?.messageId ? undefined : 1 }, signal);
        task.references[index] = { purpose: reference.purpose, link: result.target?.link || result.session?.link || reference.link, leafEntryId: result.session?.leafEntryId || undefined };
        if (result.target && result.session) {
          const imageEntry = `${result.workspace.id}:${result.session.id}:${result.target.entryId}`;
          if (!imageEntries.has(imageEntry)) {
            images.push(...await this.reader.images({ link: result.target.link, leafEntryId: result.session.leafEntryId || undefined }, signal));
            imageEntries.add(imageEntry);
          }
        }
      }
      signal.throwIfAborted();
      if (images.length > 8 || images.reduce((total, image) => total + Buffer.byteLength(image.data, "base64"), 0) > 20 * 1024 * 1024) throw new Error("Referenced images exceed the 8-image or 20 MB delegation limit");
      let session = control.session;
      if (!session) {
        const manager = SessionManager.create(workspace.path, await ensureWorkspaceState(workspace), { id: task.sessionId });
        manager.appendCustomEntry("pi-ark.subagent-origin", { runId: run.id, parentSessionId: run.parentSessionId });
        session = await this.createSession(workspace, manager, { model: delegation.model, thinkingLevel: delegation.thinkingLevel, tools: [...configuration.tools], systemPromptAppend: configuration.systemPromptAppend });
        control.session = session;
      }
      session.setSessionName(task.title);
      signal.addEventListener("abort", abortSession, { once: true });
      signal.throwIfAborted();
      release = await this.slots.acquire(this.key(workspace, run.parentSessionId), signal);
      signal.throwIfAborted();
      task.state = "running";
      task.startedAt = new Date().toISOString();
      task.updatedAt = task.startedAt;
      await publish();
      unsubscribe = session.subscribe((event) => {
        if (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end" || event.type === "message_end") {
          if (event.type === "tool_execution_start" || event.type === "tool_execution_update") task.currentTool = event.toolName;
          else if (event.type === "tool_execution_end") task.currentTool = undefined;
          task.updatedAt = new Date().toISOString();
          // Tool output can stream hundreds of updates per second; the parent and the Web list only need the latest state.
          const now = Date.now();
          if (event.type === "tool_execution_update" && now - lastPublishedAt < PROGRESS_PUBLISH_INTERVAL_MS) return;
          lastPublishedAt = now;
          lastProgress = Promise.all([lastProgress, publish()]).then(() => undefined);
          lastProgress.catch(() => { control.controller.abort(new Error("Cannot save subagent progress")); });
        }
      });
      const referenceInstructions = `\n\n[Parent session]\n${run.parentLink}\n\n[Reference data]\n${JSON.stringify(task.references, null, 2)}\n\nRead references with read_pi_ark_link, passing their leafEntryId when present. Return your result in the final response.`;
      let prompt = `[Delegated task]\n${task.task}\n\n[Expected result]\n${task.expectedResult}${referenceInstructions}`;
      const totals: SubagentUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
      while (true) {
        const beforeUsage = session.getSessionStats();
        const previousEntries = new Set(session.sessionManager.getEntries().map((entry) => entry.id));
        usage = totals;
        await session.prompt(prompt, { images, expandPromptTemplates: false });
        await lastProgress;
        const stats = session.getSessionStats();
        totals.input += stats.tokens.input - beforeUsage.tokens.input;
        totals.output += stats.tokens.output - beforeUsage.tokens.output;
        totals.cacheRead += stats.tokens.cacheRead - beforeUsage.tokens.cacheRead;
        totals.cacheWrite += stats.tokens.cacheWrite - beforeUsage.tokens.cacheWrite;
        totals.cost += stats.cost - beforeUsage.cost;
        const finalMessage = [...buildSessionDisplayMessages(session.sessionManager)].reverse().find((message) => message.role === "assistant" && !previousEntries.has(message.entryId));
        const output = finalMessage?.role === "assistant" ? finalMessage.content.filter((block) => block.type === "text").map((block) => block.text).join("\n\n") : "";
        const excerpt = truncateHead(output, { maxBytes: 4096, maxLines: 200 });
        task.result = excerpt.content;
        task.truncated = excerpt.truncated;
        task.resultLeafEntryId = session.sessionManager.getLeafId() || undefined;
        if (finalMessage) {
          task.resultEntryId = finalMessage.entryId;
          task.resultLink = pinnedPiArkLink(internalMessageLink(workspace.id, task.sessionId, finalMessage.messageId), task.resultLeafEntryId);
        }
        if (signal.aborted || (finalMessage?.role === "assistant" && finalMessage.stopReason === "aborted")) task.state = "cancelled";
        else if (finalMessage?.role !== "assistant" || finalMessage.stopReason !== "stop" || !output.trim()) {
          task.state = "failed";
          task.error = finalMessage?.role === "assistant" ? finalMessage.errorMessage || `Task ended with ${finalMessage.stopReason}` : "Task ended before producing a final response";
        } else task.state = "completed";
        // An interrupt aborted this round; the same task and child Session continue with the update text.
        const pending = control.pending;
        if (!pending || signal.aborted) break;
        control.pending = undefined;
        task.state = "running";
        task.error = undefined;
        task.updatedAt = new Date().toISOString();
        await publish();
        prompt = `[Delegated task update]\n${pending.text}\n\n[Original task]\n${task.task}\n\n[Expected result]\n${task.expectedResult}${referenceInstructions}`;
      }
    } catch (error) {
      task.state = signal.aborted ? "cancelled" : "failed";
      task.error = error instanceof Error ? error.message : String(error);
    } finally {
      unsubscribe?.();
      signal.removeEventListener("abort", abortSession);
      if (control.session && !control.session.isIdle) await control.session.abort();
      await lastProgress.catch(() => undefined);
      release?.();
      task.currentTool = undefined;
      task.finishedAt = new Date().toISOString();
      task.updatedAt = task.finishedAt;
      if (control.session && usage) task.usage = { ...usage };
      await publish();
    }
  }

  async stop(workspace: WorkspaceDefinition, sessionId: string): Promise<void> {
    const key = this.key(workspace, sessionId);
    const targets = [...this.controls.entries()].filter(([child, value]) => child === key || value.parent === key);
    for (const [, { control }] of targets) control.controller.abort(new Error("Stopped by the user"));
    await Promise.all(targets.map(([, { control }]) => control.session?.abort()));
    await Promise.all(targets.map(([, { control }]) => control.done));
  }

  async deleted(workspace: WorkspaceDefinition, sessionId: string): Promise<void> {
    const records = await this.store.load(workspace);
    for (const run of records.values()) {
      let changed = false;
      if (run.parentSessionId === sessionId) { run.parentDeleted = true; changed = true; }
      for (const task of run.tasks) if (task.sessionId === sessionId) { task.deleted = true; changed = true; }
      if (changed) { await this.store.save(workspace, run); this.onChange(workspace, run); }
    }
  }

  async dispose(): Promise<void> {
    this.closing = true;
    for (const { control } of this.controls.values()) control.controller.abort(new Error("The service is shutting down"));
    await Promise.allSettled([...this.calls.values()].map(({ early, continuation }) => Promise.allSettled([early, continuation])));
  }
}

export function subagentResult(run: SubagentRun, status?: "settled" | "running") {
  return { runId: run.id, ...(status ? { status } : {}), tasks: run.tasks.map((task) => ({ sessionId: task.sessionId, title: task.title, state: task.state, result: task.result, truncated: task.truncated, error: task.error, sessionLink: task.sessionLink, resultLink: task.resultLink, leafEntryId: task.resultLeafEntryId, usage: task.usage })) };
}
