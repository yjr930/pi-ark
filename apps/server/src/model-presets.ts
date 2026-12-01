import { randomUUID } from "node:crypto";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type PresetThinkingLevel = (typeof THINKING_LEVELS)[number];

export const DEFAULT_MODEL_PRESET_ID = "inherit";
export const DEFAULT_MODEL_PRESET_TIER = "inherit";
export const MAX_MODEL_PRESETS = 20;
export const MAX_MODEL_PRESET_TIERS = 12;

export interface ModelPresetModelReference { provider: string; id: string }

export interface ModelPresetTier {
  id: string;
  /** Tier name the Agent passes to the subagent tool. */
  name: string;
  /** Text shown to the Agent so it can choose a tier for a delegation. */
  description: string;
  /** null uses the main Session model and thinking level. */
  model: ModelPresetModelReference | null;
  /** Required when the tier names a model; a tier that inherits the main Session inherits its thinking level too. */
  thinkingLevel?: PresetThinkingLevel;
}

export interface ModelPreset { id: string; name: string; tiers: ModelPresetTier[] }

export interface ModelPresetSettings { defaultPresetId: string; presets: ModelPreset[] }

/** The preset every installation starts with: a single tier that inherits the main Session. */
export function defaultModelPresetSettings(): ModelPresetSettings {
  return {
    defaultPresetId: DEFAULT_MODEL_PRESET_ID,
    presets: [{
      id: DEFAULT_MODEL_PRESET_ID,
      name: "Inherit main Session",
      tiers: [{
        id: DEFAULT_MODEL_PRESET_TIER,
        name: DEFAULT_MODEL_PRESET_TIER,
        description: "Use the main Session model and thinking level. Choose this tier when the task does not need a different model.",
        model: null,
      }],
    }],
  };
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function thinkingLevel(value: unknown): PresetThinkingLevel | undefined {
  return THINKING_LEVELS.includes(value as PresetThinkingLevel) ? value as PresetThinkingLevel : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function modelReference(value: unknown): ModelPresetModelReference | null {
  const raw = record(value);
  if (!raw) return null;
  const provider = text(raw.provider, 120);
  const id = text(raw.id, 200);
  return provider && id ? { provider, id } : null;
}

function normalizeTier(value: unknown): ModelPresetTier | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const name = text(raw.name, 40);
  const description = text(raw.description, 500);
  if (!name) return undefined;
  const model = modelReference(raw.model);
  const level = thinkingLevel(raw.thinkingLevel);
  if (model && !level) return undefined;
  return { id: text(raw.id, 64) || randomUUID(), name, description, model, ...(model && level ? { thinkingLevel: level } : {}) };
}

function normalizePreset(value: unknown): ModelPreset | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const name = text(raw.name, 80);
  if (!name || !Array.isArray(raw.tiers)) return undefined;
  const tiers = raw.tiers.slice(0, MAX_MODEL_PRESET_TIERS).map(normalizeTier).filter((tier): tier is ModelPresetTier => Boolean(tier));
  if (tiers.length === 0) return undefined;
  return { id: text(raw.id, 64) || randomUUID(), name, tiers };
}

export function normalizeModelPresetSettings(input: unknown): ModelPresetSettings {
  const raw = record(input);
  const presets = Array.isArray(raw?.presets) ? raw.presets.slice(0, MAX_MODEL_PRESETS).map(normalizePreset).filter((preset): preset is ModelPreset => Boolean(preset)) : [];
  if (presets.length === 0) return defaultModelPresetSettings();
  const defaultPresetId = presets.some((preset) => preset.id === raw?.defaultPresetId) ? String(raw?.defaultPresetId) : presets[0].id;
  return { defaultPresetId, presets };
}

function fail(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

/** Validates a full preset list from the browser, keeping ids stable and names distinct. */
export function validateModelPresetSettings(input: unknown): ModelPresetSettings {
  const raw = record(input);
  if (!Array.isArray(raw?.presets)) fail("Model presets must be a list");
  if (raw.presets.length === 0) fail("Add at least one model preset");
  if (raw.presets.length > MAX_MODEL_PRESETS) fail(`A maximum of ${MAX_MODEL_PRESETS} model presets is supported`);
  const presetIds = new Set<string>();
  const presets = raw.presets.map((value, index) => {
    const preset = record(value);
    if (!preset) fail(`Model preset ${index + 1} is invalid`);
    const name = text(preset.name, 80);
    if (!name) fail(`Model preset ${index + 1} needs a name`);
    if (!Array.isArray(preset.tiers) || preset.tiers.length === 0) fail(`Model preset "${name}" needs at least one tier`);
    if (preset.tiers.length > MAX_MODEL_PRESET_TIERS) fail(`Model preset "${name}" supports up to ${MAX_MODEL_PRESET_TIERS} tiers`);
    const tierNames = new Set<string>();
    const tiers = preset.tiers.map((value, tierIndex) => {
      const tier = record(value);
      if (!tier) fail(`Tier ${tierIndex + 1} in model preset "${name}" is invalid`);
      const tierName = text(tier.name, 40);
      if (!tierName) fail(`Tier ${tierIndex + 1} in model preset "${name}" needs a name`);
      if (tierNames.has(tierName.toLowerCase())) fail(`Model preset "${name}" has two tiers named "${tierName}"`);
      tierNames.add(tierName.toLowerCase());
      const description = text(tier.description, 500);
      if (!description) fail(`Tier "${tierName}" in model preset "${name}" needs a description`);
      const model = modelReference(tier.model ?? null);
      if (!model) {
        if (tier.model !== undefined && tier.model !== null) fail(`Tier "${tierName}" in model preset "${name}" needs a model or "Same as main Session"`);
        return { id: text(tier.id, 64) || randomUUID(), name: tierName, description, model: null } satisfies ModelPresetTier;
      }
      const level = thinkingLevel(tier.thinkingLevel);
      if (!level) fail(`Tier "${tierName}" in model preset "${name}" needs a thinking level`);
      return { id: text(tier.id, 64) || randomUUID(), name: tierName, description, model, thinkingLevel: level } satisfies ModelPresetTier;
    });
    const presetId = text(preset.id, 64) || randomUUID();
    if (presetIds.has(presetId)) fail(`Model preset "${name}" appears twice`);
    presetIds.add(presetId);
    return { id: presetId, name, tiers } satisfies ModelPreset;
  });
  const names = presets.map((preset) => preset.name.toLowerCase());
  const duplicateName = names.find((name, index) => names.indexOf(name) !== index);
  if (duplicateName) fail(`Two model presets are named "${duplicateName}"`);
  const defaultPresetId = raw.defaultPresetId === undefined ? presets[0].id : String(raw.defaultPresetId);
  if (!presetIds.has(defaultPresetId)) fail("The default model preset must be one of the presets");
  return { defaultPresetId, presets };
}

/** Selects the preset a Session delegates with, falling back to the global default. */
export function resolveModelPreset(settings: ModelPresetSettings, presetId: string | undefined): ModelPreset {
  return settings.presets.find((preset) => preset.id === presetId) || settings.presets.find((preset) => preset.id === settings.defaultPresetId) || settings.presets[0];
}

export function resolveModelPresetTier(preset: ModelPreset, tierName: string | undefined): ModelPresetTier {
  const requested = text(tierName, 40);
  const tier = preset.tiers.find((candidate) => candidate.name.toLowerCase() === requested.toLowerCase());
  if (tier) return tier;
  const available = preset.tiers.map((candidate) => candidate.name).join(", ");
  throw Object.assign(new Error(`Unknown model tier. Use one of: ${available}`), { statusCode: 400 });
}
