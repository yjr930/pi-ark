import { Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ModelPreferences, ModelPreset, ModelPresetModelReference, ModelPresetSettings, ModelPresetTier } from "../types";
import { Select } from "./Select";

const INHERIT = "";
const THINKING_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type ThinkingLevel = (typeof THINKING_ORDER)[number];

function referenceValue(model: ModelPresetModelReference | null): string {
  return model ? `${model.provider}\u0000${model.id}` : INHERIT;
}

function parseReference(value: string): ModelPresetModelReference | null {
  if (!value) return null;
  const index = value.indexOf("\u0000");
  return { provider: value.slice(0, index), id: value.slice(index + 1) };
}

function newId(): string {
  return crypto.randomUUID();
}

function nearestLevel(levels: ThinkingLevel[], requested: ThinkingLevel | undefined): ThinkingLevel {
  if (requested && levels.includes(requested)) return requested;
  return levels.includes("medium") ? "medium" : levels[0] || "off";
}

/** Editor for the global model presets: named tier menus that a Session delegates with. */
export function ModelPresetEditor({ presets, models, disabled, onSave }: { presets: ModelPresetSettings; models: ModelPreferences["models"]; disabled: boolean; onSave: (next: ModelPresetSettings) => Promise<void> }) {
  const [draft, setDraft] = useState<ModelPresetSettings>(presets);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setDraft(presets); }, [presets]);
  const modelOptions = useMemo(() => {
    const enabled = models.filter((model) => model.enabled);
    return [
      { value: INHERIT, label: "Same as main Session", description: "Uses the main Session model and thinking level" },
      ...enabled.map((model) => ({ value: referenceValue({ provider: model.provider, id: model.id }), label: model.name || model.id, description: `${model.providerName} · ${model.id}`, status: model.reasoning ? "reasoning" : undefined })),
    ];
  }, [models]);
  const levelOptions = useMemo(() => new Map(models.map((model) => [referenceValue({ provider: model.provider, id: model.id }), model.thinkingLevels as ThinkingLevel[]])), [models]);
  const problems = validate(draft, levelOptions);

  function updatePreset(presetId: string, update: (preset: ModelPreset) => ModelPreset) {
    setDraft((current) => ({ ...current, presets: current.presets.map((preset) => preset.id === presetId ? update(preset) : preset) }));
  }

  function updateTier(presetId: string, tierId: string, update: (tier: ModelPresetTier) => ModelPresetTier) {
    updatePreset(presetId, (preset) => ({ ...preset, tiers: preset.tiers.map((tier) => tier.id === tierId ? update(tier) : tier) }));
  }

  function addTier(presetId: string) {
    updatePreset(presetId, (preset) => ({ ...preset, tiers: [...preset.tiers, { id: newId(), name: preset.tiers.length === 0 ? "inherit" : `tier-${preset.tiers.length + 1}`, description: "", model: null }] }));
  }

  function removeTier(presetId: string, tierId: string) {
    updatePreset(presetId, (preset) => ({ ...preset, tiers: preset.tiers.filter((tier) => tier.id !== tierId) }));
  }

  function addPreset() {
    const id = newId();
    setDraft((current) => ({
      ...current,
      presets: [...current.presets, { id, name: `Preset ${current.presets.length + 1}`, tiers: [{ id: newId(), name: "inherit", description: "", model: null }] }],
      defaultPresetId: current.defaultPresetId || id,
    }));
  }

  function removePreset(presetId: string) {
    setDraft((current) => {
      const presetsNext = current.presets.filter((preset) => preset.id !== presetId);
      return { presets: presetsNext, defaultPresetId: current.defaultPresetId === presetId ? presetsNext[0]?.id || "" : current.defaultPresetId };
    });
  }

  async function save() {
    setSaving(true);
    try { await onSave(draft); }
    catch { /* The Settings notice shows the server message. */ }
    finally { setSaving(false); }
  }

  return <div className="model-presets">
    <div className="model-presets-heading">
      <label className="model-presets-default"><span>Default preset</span><Select ariaLabel="Default model preset" value={draft.defaultPresetId} options={draft.presets.map((preset) => ({ value: preset.id, label: preset.name }))} disabled={disabled || saving} onChange={(value) => setDraft((current) => ({ ...current, defaultPresetId: value }))} /></label>
      <div className="model-presets-actions">
        <button type="button" className="secondary-button" disabled={disabled || saving} onClick={addPreset}><Plus size={13} />Add preset</button>
        <button type="button" className="primary-button" disabled={disabled || saving || problems.length > 0} onClick={() => void save()}>{saving ? "Saving" : "Save presets"}</button>
      </div>
    </div>
    {draft.presets.map((preset) => <div className="model-preset" key={preset.id}>
      <div className="model-preset-heading">
        <input className="model-preset-name" aria-label="Preset name" value={preset.name} disabled={disabled || saving} onChange={(event) => updatePreset(preset.id, (current) => ({ ...current, name: event.target.value }))} />
        <span className="model-preset-summary">{preset.tiers.length} {preset.tiers.length === 1 ? "tier" : "tiers"}{preset.id === draft.defaultPresetId ? " · default" : ""}</span>
        <button type="button" className="secondary-button" title="Delete preset" aria-label={`Delete preset ${preset.name}`} disabled={disabled || saving || draft.presets.length === 1} onClick={() => removePreset(preset.id)}><Trash2 size={13} /></button>
      </div>
      <div className="model-preset-tiers">
        <div className="model-preset-tier model-preset-tier-head" aria-hidden="true"><span>Tier</span><span>Description for the Agent</span><span>Model</span><span>Thinking level</span><span /></div>
        {preset.tiers.map((tier) => {
          const levels = tier.model ? levelOptions.get(referenceValue(tier.model)) || [] : [];
          return <div className="model-preset-tier" key={tier.id}>
            <input aria-label={`Tier name in ${preset.name}`} value={tier.name} disabled={disabled || saving} onChange={(event) => updateTier(preset.id, tier.id, (current) => ({ ...current, name: event.target.value }))} />
            <input aria-label={`Tier description in ${preset.name}`} title={tier.description} placeholder="When the Agent should choose this tier" value={tier.description} disabled={disabled || saving} onChange={(event) => updateTier(preset.id, tier.id, (current) => ({ ...current, description: event.target.value }))} />
            <Select ariaLabel={`Tier model in ${preset.name}`} searchable value={referenceValue(tier.model)} options={modelOptions} disabled={disabled || saving} onChange={(value) => updateTier(preset.id, tier.id, (current) => {
              const model = parseReference(value);
              if (!model) return { ...current, model: null, thinkingLevel: undefined };
              const supported = levelOptions.get(value) || [];
              return { ...current, model, thinkingLevel: nearestLevel(supported, current.thinkingLevel) };
            })} />
            {tier.model ? <Select ariaLabel={`Tier thinking level in ${preset.name}`} value={tier.thinkingLevel || ""} options={levels.map((level) => ({ value: level, label: level }))} disabled={disabled || saving || levels.length === 0} onChange={(value) => updateTier(preset.id, tier.id, (current) => ({ ...current, thinkingLevel: value as ThinkingLevel }))} /> : <span className="model-preset-inherit">Inherits main Session</span>}
            <button type="button" className="secondary-button" title="Delete tier" aria-label={`Delete tier ${tier.name} in ${preset.name}`} disabled={disabled || saving || preset.tiers.length === 1} onClick={() => removeTier(preset.id, tier.id)}><Trash2 size={13} /></button>
          </div>;
        })}
      </div>
      <button type="button" className="secondary-button model-preset-add-tier" disabled={disabled || saving} onClick={() => addTier(preset.id)}><Plus size={13} />Add tier</button>
    </div>)}
    {problems.length > 0 && <p className="model-preset-problem">{problems[0]}</p>}
  </div>;
}

function validate(presets: ModelPresetSettings, levelOptions: Map<string, ThinkingLevel[]>): string[] {
  const problems: string[] = [];
  const presetNames = new Set<string>();
  for (const preset of presets.presets) {
    const name = preset.name.trim();
    if (!name) problems.push("Every preset needs a name.");
    else if (presetNames.has(name.toLowerCase())) problems.push(`Two presets are named ${name}.`);
    presetNames.add(name.toLowerCase());
    if (preset.tiers.length === 0) problems.push(`Preset ${name || "unnamed"} needs at least one tier.`);
    const tierNames = new Set<string>();
    for (const tier of preset.tiers) {
      const tierName = tier.name.trim();
      if (!tierName) problems.push(`A tier in preset ${name || "unnamed"} needs a name.`);
      else if (tierNames.has(tierName.toLowerCase())) problems.push(`Preset ${name || "unnamed"} has two tiers named ${tierName}.`);
      tierNames.add(tierName.toLowerCase());
      if (!tier.description.trim()) problems.push(`Tier ${tierName || "unnamed"} in preset ${name || "unnamed"} needs a description.`);
      if (tier.model && !tier.thinkingLevel) problems.push(`Tier ${tierName || "unnamed"} in preset ${name || "unnamed"} needs a thinking level.`);
      if (tier.model && tier.thinkingLevel && !(levelOptions.get(referenceValue(tier.model)) || []).includes(tier.thinkingLevel)) problems.push(`Tier ${tierName || "unnamed"} in preset ${name || "unnamed"} uses a thinking level this model does not support.`);
    }
  }
  return problems;
}
