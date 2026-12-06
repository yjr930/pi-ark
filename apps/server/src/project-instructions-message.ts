/**
 * Message identity of the injected project instructions. Kept in a module without runtime
 * dependencies so the display projection can import it without loading the configuration.
 */
export const PROJECT_INSTRUCTIONS_TYPE = "pi-ark.project-instructions";

export interface InstructionFileSummary {
  path: string;
  characters: number;
  empty: boolean;
}
