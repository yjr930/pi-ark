import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { subagentResult, type SubagentRunOutcome } from "../subagents.js";
import type { SubagentRun, SubagentTaskInput } from "../subagent-types.js";

export const SUBAGENT = "subagent";
export interface SubagentTierMenu { preset: { id: string; name: string }; tiers: Array<{ name: string; description: string }> }

function tierMenuText(menu: SubagentTierMenu): string {
  const tiers = menu.tiers.map((tier) => `- ${tier.name}: ${tier.description}`).join("\n");
  return `Every task must name a model tier from the model preset "${menu.preset.name}":\n${tiers}\nChoose the tier that fits the task; the tier sets the child Session model and thinking level.`;
}

export function createSubagentTool(dispatch: (toolCallId: string, tasks: SubagentTaskInput[], signal?: AbortSignal, onUpdate?: (run: SubagentRun) => void) => Promise<SubagentRunOutcome>, menu: SubagentTierMenu) {
  const tierNames = menu.tiers.map((tier) => tier.name).join(", ");
  return defineTool({
    name: SUBAGENT,
    label: "Subagents",
    description: `Delegate 1–8 self-contained tasks to persistent child Pi-Ark Sessions. Tasks share workspace files. ${tierMenuText(menu)} Omit the sessionId property to create a child; never pass a placeholder such as none or __new__. Provide a returned sessionId to continue an idle child of this parent with its existing context and configuration; a new tier applies to that turn. Up to 4 tasks per parent and 8 per server execute concurrently. The call streams progress and normally waits for all tasks. When a steering message is queued for this Session while the tasks run, the call returns with status running and the tasks keep working; their finished results arrive later as a user message starting with [Delegation result]. While a returned status is running, do not call subagent again for those children; send further instructions with subagent_message. Handle a [Delegation result] message by its sessionId and resultLink. Supply an objective, expected result, file ownership, and optional Pi-Ark reference links with their purposes. Results include sessionId, status, up to 4096 bytes or 200 lines per task, session links, and final Message links; use read_pi_ark_link for full results or evidence. Child sessions have independent conversation context. A child cannot ask the user: when a result contains a Needs user decision section, ask the user yourself with the question tool and send the answer back as a new task to the same sessionId.`,
    promptSnippet: "Delegate self-contained tasks to persistent subagent Sessions",
    promptGuidelines: [
      `Every delegated task needs a tier from the model preset "${menu.preset.name}"; the tier sets the child Session model and thinking level.`,
      "Use subagent for independent tasks with complete instructions and explicit expected results. Parallel editing tasks must have disjoint file ownership; coordinate shared-file changes sequentially.",
      "Use subagent references to share source messages. The subagent does not inherit your conversation. Keep commit, push, deployment, and service changes coordinated by the parent.",
      "To send another task to an existing subagent, pass its returned sessionId with complete task instructions and expectedResult. Each delegation keeps its own result links.",
      "To start a new subagent, leave the sessionId property out of the task object; placeholders such as none or __new__ are rejected.",
      "A result with status running means a steering message ended the wait and the tasks keep working. Do not call subagent again for those sessionIds; their finished results arrive later as a [Delegation result] message.",
      "Send further instructions into a running child with subagent_message instead of delegating to it again.",
      "When a [Delegation result] message arrives, read each task by its sessionId and resultLink and decide the next step from those results.",
      "After subagent completes, use read_pi_ark_link with the returned resultLink and leafEntryId to read full results or verify evidence as needed.",
      "Relay a child's Needs user decision section to the user with the question tool, then send the answer back as a new task to the same sessionId.",
    ],
    parameters: Type.Object({ tasks: Type.Array(Type.Object({
      sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "Continue an existing idle child Session of this parent; leave this property out to create a new child. Placeholders such as none or __new__ are rejected" })),
      title: Type.String({ minLength: 1, maxLength: 120 }),
      task: Type.String({ minLength: 1, maxLength: 16000 }),
      expectedResult: Type.String({ minLength: 1, maxLength: 4000 }),
      tier: Type.String({ minLength: 1, maxLength: 40, description: `Model tier for this task. One of: ${tierNames}` }),
      references: Type.Optional(Type.Array(Type.Object({ link: Type.String({ maxLength: 1024 }), purpose: Type.String({ minLength: 1, maxLength: 1000 }), leafEntryId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })) }), { maxItems: 8 })),
    }), { minItems: 1, maxItems: 8 }) }),
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async execute(toolCallId, input, signal, onUpdate) {
      const { run, status } = await dispatch(toolCallId, input.tasks, signal, (current) => onUpdate?.({ content: [{ type: "text", text: JSON.stringify(subagentResult(current)) }], details: current }));
      const result = { ...subagentResult(run), status };
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: run, isError: status === "settled" && run.tasks.some((task) => task.state !== "completed") };
    },
  });
}
