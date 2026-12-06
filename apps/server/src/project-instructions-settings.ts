export const MAX_PROJECT_INSTRUCTIONS_APPEND = 20000;

export type ProjectInstructionsMode = "system" | "message";

export interface ProjectInstructionsSettings {
  mode: ProjectInstructionsMode;
  append: string;
}

export function defaultProjectInstructionsSettings(): ProjectInstructionsSettings {
  return { mode: "system", append: "" };
}

function isProjectInstructionsMode(value: unknown): value is ProjectInstructionsMode {
  return value === "system" || value === "message";
}

/** Reads the stored mode, mapping the former boolean switch onto the two modes. */
function storedMode(raw: Record<string, unknown>): ProjectInstructionsMode | undefined {
  if (isProjectInstructionsMode(raw.mode)) return raw.mode;
  if (typeof raw.enabled === "boolean") return raw.enabled ? "message" : "system";
  return undefined;
}

/** Reads stored settings, falling back to defaults for fields that are missing or invalid. */
export function normalizeProjectInstructionsSettings(input: unknown): ProjectInstructionsSettings {
  const defaults = defaultProjectInstructionsSettings();
  if (!input || typeof input !== "object" || Array.isArray(input)) return defaults;
  const raw = input as Record<string, unknown>;
  return {
    mode: storedMode(raw) ?? defaults.mode,
    append: typeof raw.append === "string" ? raw.append.trim().slice(0, MAX_PROJECT_INSTRUCTIONS_APPEND) : defaults.append,
  };
}

/** Validates a Settings save request. Every field the page sends must be present and valid. */
export function validateProjectInstructionsSettings(input: unknown): ProjectInstructionsSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Object.assign(new Error("Invalid project instructions settings"), { statusCode: 400 });
  const raw = input as Record<string, unknown>;
  if (!isProjectInstructionsMode(raw.mode)) throw Object.assign(new Error("Project instructions mode must be system or message"), { statusCode: 400 });
  if (typeof raw.append !== "string") throw Object.assign(new Error("Project instructions append must be text"), { statusCode: 400 });
  const append = raw.append.trim();
  if (append.length > MAX_PROJECT_INSTRUCTIONS_APPEND) throw Object.assign(new Error(`Project instructions append must be ${MAX_PROJECT_INSTRUCTIONS_APPEND} characters or fewer`), { statusCode: 400 });
  return { mode: raw.mode, append };
}
