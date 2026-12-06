import type { AgentMessage, ContentBlock } from "./types";

export type ConversationSegment =
  | { type: "message"; message: AgentMessage; key: string; aiStart?: boolean }
  | { type: "collapsed"; messages: AgentMessage[]; finalMessage: AgentMessage; key: string; toolMessages: number; duration: string; active: boolean; aiStart?: boolean }
  | { type: "warning"; key: string; title: string; detail?: string };

function blocks(content: AgentMessage["content"]): ContentBlock[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : content || [];
}

function mcpToolName(name: string): string | undefined {
  return /^mcp__[\w]+?__([\w]+)$/.exec(name)?.[1];
}

function recordedToolNames(record: unknown): string[] {
  if (!record || typeof record !== "object" || !("calls" in record) || !Array.isArray(record.calls)) return [];
  return record.calls.flatMap((call) => typeof call?.name === "string" && call.name ? [call.name] : []);
}

export function toolCallLabel(call?: ContentBlock, result?: AgentMessage, liveNestedTools: readonly string[] = []): string {
  const name = call?.name || result?.toolName || "Tool";
  const direct = mcpToolName(name);
  if (direct) return `mcp - ${direct}`;
  if (name !== "codemode") return name;
  // The script and session can each record the same calls. Prefer the script's own ordered list.
  const scriptTools = recordedToolNames(result?.details);
  const sessionTools = scriptTools.length ? scriptTools : recordedToolNames(result?.nestedCalls);
  const tools = sessionTools.length ? sessionTools : liveNestedTools;
  return ["[codemode]", tools.map((tool) => {
    const mcp = mcpToolName(tool);
    return mcp ? `mcp@${mcp}` : tool;
  }).join(" | ")].filter(Boolean).join(" ");
}

function hasToolActivity(message: AgentMessage): boolean {
  if (message.role === "toolResult") return message.toolName !== "question_background";
  return blocks(message.content).some((block) => block.type === "toolCall" && block.name !== "question_background");
}

function hasAssistantOutput(message: AgentMessage): boolean {
  return message.role === "assistant" && blocks(message.content).some((block) => block.type === "text" ? Boolean(block.text?.trim()) : block.type === "thinking" ? Boolean(block.thinking?.trim()) : block.type === "image");
}

function isSteeringUser(message: AgentMessage): boolean {
  return message.role === "user" && message.steering === true;
}

function isInstructionsMessage(message: AgentMessage): boolean {
  return message.instructions === true;
}

export type ToolCallGroup = { type: "message"; message: AgentMessage } | { type: "tools"; messages: AgentMessage[]; calls: ContentBlock[] };

export function buildToolCallGroups(messages: AgentMessage[], pairedResults: ReadonlySet<AgentMessage>, hideReasoning = false): ToolCallGroup[] {
  const groups: ToolCallGroup[] = [];
  let current: Extract<ToolCallGroup, { type: "tools" }> | undefined;
  for (const message of messages) {
    if (pairedResults.has(message)) continue;
    const content = blocks(message.content);
    const hiddenReasoningOnly = hideReasoning && message.role === "assistant" && content.some((block) => block.type === "thinking") && content.every((block) => block.type === "thinking" || block.type === "text" && !block.text?.trim());
    if (hiddenReasoningOnly) { if (current) current.messages.push(message); else groups.push({ type: "message", message }); continue; }
    const calls = content.filter((block) => block.type === "toolCall" && block.name !== "question_background");
    const toolOnly = message.role === "assistant" && calls.length > 0 && !calls.some((call) => call.name === "subagent") && content.every((block) => block.type === "toolCall" || block.type === "text" && !block.text?.trim() || block.type === "thinking" && (hideReasoning || !block.thinking?.trim()));
    if (!toolOnly) { current = undefined; groups.push({ type: "message", message }); continue; }
    if (!current) { current = { type: "tools", messages: [], calls: [] }; groups.push(current); }
    current.messages.push(message);
    current.calls.push(...calls);
  }
  return groups;
}

function durationLabel(messages: AgentMessage[], finalMessage: AgentMessage): string {
  const start = messages.find((message) => message.timestamp)?.timestamp;
  const end = finalMessage.timestamp;
  if (!start || !end || end <= start) return "用时 <1 秒";
  const seconds = Math.max(1, Math.round((end - start) / 1000));
  if (seconds < 60) return `用时 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `用时 ${minutes} 分 ${seconds % 60} 秒`;
}

export function buildConversationSegments(messages: AgentMessage[], active: boolean): ConversationSegment[] {
  const segments: ConversationSegment[] = [];
  let index = 0;
  while (index < messages.length) {
    if (isInstructionsMessage(messages[index])) {
      segments.push({ type: "message", message: messages[index], key: `instructions-${index}` });
      index += 1;
      continue;
    }
    const turnStart = index;
    while (index < messages.length && messages[index].role === "user" && !isSteeringUser(messages[index])) {
      segments.push({ type: "message", message: messages[index], key: `user-${index}` });
      index += 1;
    }
    const responseStart = index;
    let responseEnd = responseStart;
    while (responseEnd < messages.length && !(messages[responseEnd].role === "user" && !isSteeringUser(messages[responseEnd]))) responseEnd += 1;
    const response = messages.slice(responseStart, responseEnd);
    const responseSegments: ConversationSegment[] = [];
    const currentTurn = active && responseEnd === messages.length;
    const lastTool = response.reduce((found, item, itemIndex) => hasToolActivity(item) ? itemIndex : found, -1);
    let finalOutput = -1;
    for (let itemIndex = response.length - 1; itemIndex > lastTool; itemIndex -= 1) if (hasAssistantOutput(response[itemIndex])) { finalOutput = itemIndex; break; }
    if (currentTurn && lastTool >= 0) {
      let collapseEnd = lastTool + 1;
      while (collapseEnd < response.length && isSteeringUser(response[collapseEnd])) collapseEnd += 1;
      const collapsed = response.slice(0, collapseEnd);
      const lastMessage = collapsed[collapsed.length - 1];
      responseSegments.push({ type: "collapsed", messages: collapsed, finalMessage: lastMessage, key: `run-${turnStart}`, toolMessages: collapsed.filter(hasToolActivity).length, duration: durationLabel(collapsed, lastMessage), active: true });
      response.slice(collapseEnd).forEach((item, itemIndex) => responseSegments.push({ type: "message", message: item, key: `final-${turnStart}-${itemIndex}` }));
    } else if (!currentTurn && lastTool >= 0 && finalOutput > 0) {
      const collapsed = response.slice(0, finalOutput);
      responseSegments.push({ type: "collapsed", messages: collapsed, finalMessage: response[finalOutput], key: `run-${turnStart}`, toolMessages: collapsed.filter(hasToolActivity).length, duration: durationLabel(collapsed, response[finalOutput]), active: false });
      response.slice(finalOutput).forEach((item, itemIndex) => responseSegments.push({ type: "message", message: item, key: `final-${turnStart}-${itemIndex}` }));
    } else if (!currentTurn && lastTool >= 0 && response.length > 0) {
      const lastMessage = response[response.length - 1];
      const failure = [...response].reverse().find((message) => message.role === "assistant" && message.stopReason === "error" && message.errorMessage);
      responseSegments.push({ type: "collapsed", messages: response, finalMessage: lastMessage, key: `run-${turnStart}`, toolMessages: response.filter(hasToolActivity).length, duration: durationLabel(response, lastMessage), active: false });
      responseSegments.push({ type: "warning", key: `warning-${turnStart}`, title: "Response interrupted", ...(failure?.errorMessage ? { detail: failure.errorMessage } : {}) });
    } else response.forEach((item, itemIndex) => responseSegments.push({ type: "message", message: item, key: `response-${turnStart}-${itemIndex}` }));
    const firstResponseSegment = responseSegments.find((segment): segment is Extract<ConversationSegment, { type: "message" | "collapsed" }> => segment.type !== "warning" && !(segment.type === "message" && segment.message.role === "user"));
    if (firstResponseSegment) firstResponseSegment.aiStart = true;
    segments.push(...responseSegments);
    index = responseEnd;
  }
  return segments;
}
