/** Placeholder in the naming prompt that receives the conversation digest. */
export const AUTO_NAME_PLACEHOLDER = "{{conversation}}";

export const DEFAULT_AUTO_NAME_PROMPT = `Write a title for the conversation below.
Use the language the user writes in.
Describe the concrete task or subject, 2 to 6 words.
Return only the title on one line, with no quotes and no trailing punctuation.

Conversation:
{{conversation}}`;

const MAX_PROMPT_LENGTH = 4000;

export interface SessionAutomationModelReference {
  provider: string;
  id: string;
}

export interface SessionAutomationSettings {
  autoName: { enabled: boolean; prompt: string };
  autoGroup: { enabled: boolean };
  /** Model for naming and grouping requests. `null` follows the Session model. */
  utilityModel: SessionAutomationModelReference | null;
}

export function defaultSessionAutomationSettings(): SessionAutomationSettings {
  return { autoName: { enabled: true, prompt: DEFAULT_AUTO_NAME_PROMPT }, autoGroup: { enabled: false }, utilityModel: null };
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
  const prompt = typeof autoName.prompt === "string" ? autoName.prompt.trim() : "";
  return {
    autoName: {
      enabled: typeof autoName.enabled === "boolean" ? autoName.enabled : defaults.autoName.enabled,
      prompt: prompt && prompt.length <= MAX_PROMPT_LENGTH && prompt.includes(AUTO_NAME_PLACEHOLDER) ? prompt : defaults.autoName.prompt,
    },
    autoGroup: { enabled: typeof autoGroup.enabled === "boolean" ? autoGroup.enabled : defaults.autoGroup.enabled },
    utilityModel: modelReference(raw.utilityModel),
  };
}

/** Validates a Settings save request. Every field the page sends must be present and valid. */
export function validateSessionAutomationSettings(input: unknown): SessionAutomationSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Object.assign(new Error("Invalid session automation settings"), { statusCode: 400 });
  const raw = input as Record<string, unknown>;
  const autoName = raw.autoName && typeof raw.autoName === "object" && !Array.isArray(raw.autoName) ? raw.autoName as Record<string, unknown> : undefined;
  const autoGroup = raw.autoGroup && typeof raw.autoGroup === "object" && !Array.isArray(raw.autoGroup) ? raw.autoGroup as Record<string, unknown> : undefined;
  if (typeof autoName?.enabled !== "boolean") throw Object.assign(new Error("Automatic session titles must be on or off"), { statusCode: 400 });
  if (typeof autoGroup?.enabled !== "boolean") throw Object.assign(new Error("Automatic session grouping must be on or off"), { statusCode: 400 });
  if (typeof autoName.prompt !== "string") throw Object.assign(new Error("The naming prompt must be text"), { statusCode: 400 });
  const prompt = autoName.prompt.trim();
  if (!prompt) throw Object.assign(new Error("The naming prompt must not be empty"), { statusCode: 400 });
  if (prompt.length > MAX_PROMPT_LENGTH) throw Object.assign(new Error(`The naming prompt must be ${MAX_PROMPT_LENGTH} characters or fewer`), { statusCode: 400 });
  if (!prompt.includes(AUTO_NAME_PLACEHOLDER)) throw Object.assign(new Error(`The naming prompt must contain ${AUTO_NAME_PLACEHOLDER}`), { statusCode: 400 });
  if (raw.utilityModel !== null && raw.utilityModel !== undefined) {
    const reference = modelReference(raw.utilityModel);
    if (!reference) throw Object.assign(new Error("Utility model must be a provider and model"), { statusCode: 400 });
  }
  return { autoName: { enabled: autoName.enabled, prompt }, autoGroup: { enabled: autoGroup.enabled }, utilityModel: modelReference(raw.utilityModel) };
}
