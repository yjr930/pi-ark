import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { loadApprovalSettings, normalizeApprovalSettings, type ApprovalSettings } from "../config.js";
import { detectDeleteCommand, formatApprovalDenialReason, formatAutoDenyReason, type ToolApprovalDecision } from "../tool-approvals.js";

export interface DeleteApprovalInput {
  sessionId: string;
  toolCallId: string;
  /** Set when a script-issued call, such as a codemode script, runs the command. */
  parentToolCallId?: string;
  command: string;
  matched: string;
  signal?: AbortSignal;
}

export type DeleteApprovalDispatch = (input: DeleteApprovalInput) => Promise<ToolApprovalDecision>;
export type DeleteApprovalSettingsLoader = () => Promise<ApprovalSettings>;

/** Applies the effective global or workspace rule before a bash delete command runs. */
export function createDeleteApprovalExtension(request: DeleteApprovalDispatch, loadSettings: DeleteApprovalSettingsLoader = loadApprovalSettings): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", async (event, ctx) => {
      if (event.toolName !== "bash") return undefined;
      const command = event.input.command;
      if (typeof command !== "string" || !command.trim()) return undefined;
      const detection = detectDeleteCommand(command);
      if (!detection) return undefined;
      const settings = await loadSettings().catch(() => normalizeApprovalSettings(undefined));
      if (settings.deleteCommands === "off") return undefined;
      if (settings.deleteCommands === "deny") return { block: true, reason: formatAutoDenyReason(command, settings.deleteCommandsDenyMessage) };
      const decision = await request({ sessionId: ctx.sessionManager.getSessionId(), toolCallId: event.toolCallId, ...(event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {}), command, matched: detection.matched, signal: ctx.signal });
      if (decision.approved) return undefined;
      return { block: true, reason: decision.reason || formatApprovalDenialReason(command, "denied") };
    });
  };
}
