export const DEFAULT_AUTO_NAME_PROMPT = `Name this session with a concise title in the same language as the conversation.
Reply with the title only on one line, 2 to 6 words, without quotes and without trailing punctuation.`;

const MAX_PROMPT_LENGTH = 4000;

export const DEFAULT_IDLE_COMPACT_MINUTES = 50;
export const DEFAULT_IDLE_COMPACT_MAX_MINUTES = 59;
export const MIN_IDLE_COMPACT_MINUTES = 5;
export const MAX_IDLE_COMPACT_MINUTES = 1440;

export interface SessionAutomationModelReference {
  provider: string;
  id: string;
}

export interface SessionAutomationSettings {
  autoName: { enabled: boolean; prompt: string };
  autoGroup: { enabled: boolean };
  /** Automated context compaction of Sessions whose inactivity is inside the configured window. */
  idleCompact: { enabled: boolean; minutes: number; maxMinutes: number };
  /** Model for naming and grouping requests. `null` follows the Session model. */
  utilityModel: SessionAutomationModelReference | null;
}

export function defaultSessionAutomationSettings(): SessionAutomationSettings {
  return { autoName: { enabled: true, prompt: DEFAULT_AUTO_NAME_PROMPT }, autoGroup: { enabled: false }, idleCompact: { enabled: false, minutes: DEFAULT_IDLE_COMPACT_MINUTES, maxMinutes: DEFAULT_IDLE_COMPACT_MAX_MINUTES }, utilityModel: null };
}

/** Whether an idle compaction interval is an integer inside the accepted range. */
export function validIdleCompactMinutes(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= MIN_IDLE_COMPACT_MINUTES && (value as number) <= MAX_IDLE_COMPACT_MINUTES;
}

/**
 * Reads the inactivity window of idle compaction. A stored pair whose upper limit is not above its
 * lower threshold falls back to the default pair, so it never produces an empty window.
 */
function normalizeIdleCompactWindow(raw: Record<string, unknown>, defaults: { minutes: number; maxMinutes: number }): { minutes: number; maxMinutes: number } {
  const minutes = validIdleCompactMinutes(raw.minutes) ? raw.minutes : defaults.minutes;
  const maxMinutes = validIdleCompactMinutes(raw.maxMinutes) ? raw.maxMinutes : defaults.maxMinutes;
  return maxMinutes > minutes ? { minutes, maxMinutes } : { minutes: DEFAULT_IDLE_COMPACT_MINUTES, maxMinutes: DEFAULT_IDLE_COMPACT_MAX_MINUTES };
}

function modelReference(value: unknown): SessionAutomationModelReference | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  return provider && id ? { provider, id } : null;
}

/** Reads stored settings, falling back to defaults for fields that are missing or invalid. */
export function normalizeSessionAutomationSettings(input: unknown): SessionAutomationSettings {
  const defaults = defaultSessionAutomationSettings();
  if (!input || typeof input !== "object" || Array.isArray(input)) return defaults;
  const raw = input as Record<string, unknown>;
  const autoName = raw.autoName && typeof raw.autoName === "object" && !Array.isArray(raw.autoName) ? raw.autoName as Record<string, unknown> : {};
  const autoGroup = raw.autoGroup && typeof raw.autoGroup === "object" && !Array.isArray(raw.autoGroup) ? raw.autoGroup as Record<string, unknown> : {};
  const idleCompact = raw.idleCompact && typeof raw.idleCompact === "object" && !Array.isArray(raw.idleCompact) ? raw.idleCompact as Record<string, unknown> : {};
  const prompt = typeof autoName.prompt === "string" ? autoName.prompt.trim() : "";
  return {
    autoName: {
      enabled: typeof autoName.enabled === "boolean" ? autoName.enabled : defaults.autoName.enabled,
      prompt: prompt && prompt.length <= MAX_PROMPT_LENGTH ? prompt : defaults.autoName.prompt,
    },
    autoGroup: { enabled: typeof autoGroup.enabled === "boolean" ? autoGroup.enabled : defaults.autoGroup.enabled },
    idleCompact: {
      enabled: typeof idleCompact.enabled === "boolean" ? idleCompact.enabled : defaults.idleCompact.enabled,
      ...normalizeIdleCompactWindow(idleCompact, defaults.idleCompact),
    },
    utilityModel: modelReference(raw.utilityModel),
  };
}

/** Validates a Settings save request. Every field the page sends must be present and valid. */
export function validateSessionAutomationSettings(input: unknown): SessionAutomationSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Object.assign(new Error("Invalid session automation settings"), { statusCode: 400 });
  const raw = input as Record<string, unknown>;
  const autoName = raw.autoName && typeof raw.autoName === "object" && !Array.isArray(raw.autoName) ? raw.autoName as Record<string, unknown> : undefined;
  const autoGroup = raw.autoGroup && typeof raw.autoGroup === "object" && !Array.isArray(raw.autoGroup) ? raw.autoGroup as Record<string, unknown> : undefined;
  const idleCompact = raw.idleCompact && typeof raw.idleCompact === "object" && !Array.isArray(raw.idleCompact) ? raw.idleCompact as Record<string, unknown> : undefined;
  if (typeof autoName?.enabled !== "boolean") throw Object.assign(new Error("Automatic session titles must be on or off"), { statusCode: 400 });
  if (typeof autoGroup?.enabled !== "boolean") throw Object.assign(new Error("Automatic session grouping must be on or off"), { statusCode: 400 });
  if (typeof idleCompact?.enabled !== "boolean") throw Object.assign(new Error("Automatic compaction of inactive sessions must be on or off"), { statusCode: 400 });
  const idleMinutes = idleCompact?.minutes;
  const idleMaxMinutes = idleCompact?.maxMinutes;
  if (!validIdleCompactMinutes(idleMinutes)) throw Object.assign(new Error(`The idle compaction start must be an integer from ${MIN_IDLE_COMPACT_MINUTES} to ${MAX_IDLE_COMPACT_MINUTES} minutes`), { statusCode: 400 });
  if (!validIdleCompactMinutes(idleMaxMinutes)) throw Object.assign(new Error(`The idle compaction limit must be an integer from ${MIN_IDLE_COMPACT_MINUTES} to ${MAX_IDLE_COMPACT_MINUTES} minutes`), { statusCode: 400 });
  if (idleMaxMinutes <= idleMinutes) throw Object.assign(new Error("The idle compaction limit must be greater than its start"), { statusCode: 400 });
  if (typeof autoName.prompt !== "string") throw Object.assign(new Error("The naming prompt must be text"), { statusCode: 400 });
  const prompt = autoName.prompt.trim();
  if (!prompt) throw Object.assign(new Error("The naming prompt must not be empty"), { statusCode: 400 });
  if (prompt.length > MAX_PROMPT_LENGTH) throw Object.assign(new Error(`The naming prompt must be ${MAX_PROMPT_LENGTH} characters or fewer`), { statusCode: 400 });
  if (raw.utilityModel !== null && raw.utilityModel !== undefined) {
    const reference = modelReference(raw.utilityModel);
    if (!reference) throw Object.assign(new Error("Utility model must be a provider and model"), { statusCode: 400 });
  }
  return { autoName: { enabled: autoName.enabled, prompt }, autoGroup: { enabled: autoGroup.enabled }, idleCompact: { enabled: idleCompact.enabled, minutes: idleMinutes, maxMinutes: idleMaxMinutes }, utilityModel: modelReference(raw.utilityModel) };
}
