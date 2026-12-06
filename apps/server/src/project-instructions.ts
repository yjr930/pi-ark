import { loadProjectContextFiles } from "@earendil-works/pi-coding-agent";
import { loadGlobalPreferences, piArkAgentDir, type WorkspaceDefinition } from "./config.js";
import { PROJECT_INSTRUCTIONS_TYPE, type InstructionFileSummary } from "./project-instructions-message.js";
import type { ProjectInstructionsSettings } from "./project-instructions-settings.js";

export { PROJECT_INSTRUCTIONS_TYPE, type InstructionFileSummary } from "./project-instructions-message.js";

const HEADER = [
  "Project instruction files are attached to this session below. They are the rule source for this session.",
  "",
  "Order and precedence, from highest to lowest:",
  "- A file closer to the working directory takes precedence over files in parent directories.",
  "- In the same directory, AGENTS.override.md replaces AGENTS.md or CLAUDE.md.",
  "- A request the user makes in this conversation takes precedence over these files when the two conflict.",
  "",
  'Files marked empty="true" contain no rules. Read every file before acting.',
].join("\n");

const NO_FILES = "No project instruction files were found for this session (AGENTS.override.md, AGENTS.md, CLAUDE.md family).";

/** Reads the project instruction files with the same discovery the pi SDK uses for context files. */
export function scanInstructionFiles(cwd: string): Array<{ path: string; content: string }> {
  return loadProjectContextFiles({ cwd, agentDir: piArkAgentDir });
}

function fileBlock(file: { path: string; content: string }): string {
  const empty = file.content.trim().length === 0;
  if (empty) return `<file path="${file.path}" characters="0" empty="true"></file>`;
  const content = file.content.endsWith("\n") ? file.content : `${file.content}\n`;
  return `<file path="${file.path}" characters="${file.content.length}">\n${content}</file>`;
}

export function renderProjectInstructions(files: Array<{ path: string; content: string }>, append: string): string {
  const sections = [files.length === 0 ? NO_FILES : [HEADER, ...files.map(fileBlock)].join("\n\n")];
  const extra = append.trim();
  if (extra) sections.push(`Additional instructions from the user's settings:\n${extra}`);
  return sections.join("\n\n");
}

function summarize(files: Array<{ path: string; content: string }>): InstructionFileSummary[] {
  return files.map((file) => ({ path: file.path, characters: file.content.trim().length === 0 ? 0 : file.content.length, empty: file.content.trim().length === 0 }));
}

export function projectInstructionsContent(workspace: WorkspaceDefinition, settings: ProjectInstructionsSettings): { content: string; files: InstructionFileSummary[] } {
  const files = scanInstructionFiles(workspace.path);
  return { content: renderProjectInstructions(files, settings.append), files: summarize(files) };
}

export async function loadProjectInstructionsSettings(): Promise<ProjectInstructionsSettings> {
  return (await loadGlobalPreferences()).agent.projectInstructions;
}
