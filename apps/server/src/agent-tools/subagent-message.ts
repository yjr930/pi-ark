import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { SubagentMessageResult } from "../subagents.js";

export const SUBAGENT_MESSAGE = "subagent_message";

export type SubagentMessageDispatch = (sessionIds: string[], message: string, mode: "steer" | "interrupt") => Promise<{ results: SubagentMessageResult[] }>;

export function createSubagentMessageTool(dispatch: SubagentMessageDispatch) {
  return defineTool({
    name: SUBAGENT_MESSAGE,
    label: "Subagent message",
    description: "Send one message into child Sessions of this Session that a running delegation still owns. Mode steer queues the text as a steering message of the child Session, so the child reads it at its next turn boundary and finishes its current work first. Mode interrupt aborts the child's current round and prompts the same child Session and delegation task again with the message as an update, so the earlier round stays in the child transcript. The result has one entry per target with status queued, interrupted, or rejected; reason is queued when the task has not started yet, unknown when the target is not a child of this Session, unavailable when the server is shutting down, finished when the task already ended, handled when input handling consumed the text, and otherwise the error text that prevented the delivery. Queued tasks accept a message only after they start running.",
    promptSnippet: "Send a message into a running subagent Session",
    promptGuidelines: [
      "Call subagent_message when a child that returned status running needs more information or a corrected instruction; do not call subagent again for a child that is still running.",
      "Use mode steer to add information that the child can pick up after its current work; use mode interrupt when the current direction is wrong and the child must switch now.",
      "Name only sessionIds of tasks in status running. A rejected target with reason queued means the task has not started; send the message after it starts running.",
      "A result entry with status queued or interrupted means the message was accepted; the child's own answer arrives later in its transcript and in the delegation result.",
    ],
    parameters: Type.Object({
      message: Type.String({ minLength: 1, maxLength: 16000, description: "Text delivered to the child Session" }),
      sessionIds: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { minItems: 1, maxItems: 8, uniqueItems: true, description: "Child Sessions of this Session that are running" }),
      mode: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("interrupt")], { description: "steer queues the message for the child's next turn boundary; interrupt aborts the child's current round and prompts it again. Defaults to steer" })),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async execute(_toolCallId, input) {
      const { results } = await dispatch(input.sessionIds, input.message, input.mode ?? "steer");
      return { content: [{ type: "text", text: JSON.stringify({ results }, null, 2) }], details: { results }, isError: results.every((result) => result.status === "rejected") };
    },
  });
}
