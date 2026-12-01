import { Pencil, Plus, Star, Trash2 } from "lucide-react";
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

/** Model presets: a list selects one preset, the card below shows it and edits it on demand. */
export function ModelPresetEditor({ presets, models, disabled, onSave }: { presets: ModelPresetSettings; models: ModelPreferences["models"]; disabled: boolean; onSave: (next: ModelPresetSettings) => Promise<void> }) {
  const [draft, setDraft] = useState<ModelPresetSettings>(presets);
  const [selectedId, setSelectedId] = useState(presets.presets[0]?.id || "");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setDraft(presets);
    setEditing(false);
    setSelectedId((current) => presets.presets.some((preset) => preset.id === current) ? current : presets.presets[0]?.id || "");
  }, [presets]);
  const modelLabels = useMemo(() => new Map(models.map((model) => [referenceValue({ provider: model.provider, id: model.id }), { label: model.name || model.id, provider: model.providerName }])), [models]);
  const modelOptions = useMemo(() => {
    const enabled = models.filter((model) => model.enabled);
    return [
      { value: INHERIT, label: "Same as main Session", description: "Uses the main Session model and thinking level" },
      ...enabled.map((model) => ({ value: referenceValue({ provider: model.provider, id: model.id }), label: model.name || model.id, description: `${model.providerName} · ${model.id}`, status: model.reasoning ? "reasoning" : undefined })),
    ];
  }, [models]);
  const levelOptions = useMemo(() => new Map(models.map((model) => [referenceValue({ provider: model.provider, id: model.id }), model.thinkingLevels as ThinkingLevel[]])), [models]);
  const selected = draft.presets.find((preset) => preset.id === selectedId) || draft.presets[0];
  const defaultPreset = draft.presets.find((preset) => preset.id === draft.defaultPresetId) || draft.presets[0];
  const problems = editing ? validate({ ...draft, presets: selected ? [selected] : [] }, levelOptions) : [];
  const busy = disabled || saving;

  function updatePreset(update: (preset: ModelPreset) => ModelPreset) {
    if (!selected) return;
    setDraft((current) => ({ ...current, presets: current.presets.map((preset) => preset.id === selected.id ? update(preset) : preset) }));
  }

  function updateTier(tierId: string, update: (tier: ModelPresetTier) => ModelPresetTier) {
    updatePreset((preset) => ({ ...preset, tiers: preset.tiers.map((tier) => tier.id === tierId ? update(tier) : tier) }));
  }

  function addTier() {
    updatePreset((preset) => ({ ...preset, tiers: [...preset.tiers, { id: newId(), name: `tier-${preset.tiers.length + 1}`, description: "", model: null }] }));
  }

  function removeTier(tierId: string) {
    updatePreset((preset) => ({ ...preset, tiers: preset.tiers.filter((tier) => tier.id !== tierId) }));
  }

  function addPreset() {
    const id = newId();
    setDraft((current) => ({ ...current, presets: [...current.presets, { id, name: `Preset ${current.presets.length + 1}`, tiers: [{ id: newId(), name: "tier-1", description: "", model: null }] }] }));
    setSelectedId(id);
    setEditing(true);
  }

  function removePreset() {
    if (!selected) return;
    setDraft((current) => {
      const remaining = current.presets.filter((preset) => preset.id !== selected.id);
      return { presets: remaining, defaultPresetId: current.defaultPresetId === selected.id ? remaining[0]?.id || "" : current.defaultPresetId };
    });
    setSelectedId(draft.presets.find((preset) => preset.id !== selected.id)?.id || "");
    setEditing(false);
  }

  function makeDefault() {
    if (!selected || selected.id === draft.defaultPresetId) return;
    setDraft((current) => ({ ...current, defaultPresetId: selected.id }));
    setEditing(true);
  }

  function cancel() {
    setDraft(presets);
    setEditing(false);
  }

  async function save() {
    setSaving(true);
    try { await onSave(draft); setEditing(false); }
    catch { /* The Settings notice shows the server message. */ }
    finally { setSaving(false); }
  }

  return <div className="model-presets">
    <div className="model-presets-heading">
      <p className="model-presets-default">Default preset <strong>{defaultPreset?.name || "None"}</strong></p>
      <button type="button" className="secondary-button" disabled={busy || editing} onClick={addPreset}><Plus size={13} />Add preset</button>
    </div>
    <div className="model-preset-tabs" role="tablist" aria-label="Model presets">
      {draft.presets.map((preset) => <button type="button" role="tab" aria-selected={preset.id === selected?.id} className={preset.id === selected?.id ? "selected" : ""} disabled={busy || editing} onClick={() => { setDraft(presets); setSelectedId(preset.id); }} key={preset.id}>
        <span>{preset.name || "Untitled preset"}</span><Small>{preset.tiers.length}</Small>
      </button>)}
    </div>
    {selected && <div className="model-preset">
      <div className="model-preset-heading">
        {editing ? <input className="model-preset-name" aria-label="Preset name" value={selected.name} disabled={busy} onChange={(event) => updatePreset((preset) => ({ ...preset, name: event.target.value }))} /> : <strong className="model-preset-title">{selected.name || "Untitled preset"}</strong>}
        <button type="button" className={`model-preset-star ${selected.id === draft.defaultPresetId ? "selected" : ""}`} aria-pressed={selected.id === draft.defaultPresetId} aria-label={selected.id === draft.defaultPresetId ? `${selected.name} is the default preset` : `Use ${selected.name} as the default preset`} title={selected.id === draft.defaultPresetId ? "Default preset" : "Set as default"} disabled={busy} onClick={makeDefault}><Star size={15} fill={selected.id === draft.defaultPresetId ? "currentColor" : "none"} /></button>
        {editing ? <button type="button" className="secondary-button" title="Delete preset" aria-label={`Delete preset ${selected.name}`} disabled={busy || draft.presets.length === 1} onClick={removePreset}><Trash2 size={13} /></button> : <button type="button" className="secondary-button model-preset-edit" disabled={busy} onClick={() => setEditing(true)}><Pencil size={13} />Edit</button>}
      </div>
      <div className="model-preset-tiers">
        <div className="model-preset-tier model-preset-tier-head" aria-hidden="true"><span>Tier</span><span>Description for the Agent</span><span>Model</span><span>Thinking level</span><span /></div>
        {selected.tiers.map((tier) => editing ? <div className="model-preset-tier" key={tier.id}>
          <input aria-label={`Tier name in ${selected.name}`} value={tier.name} disabled={busy} onChange={(event) => updateTier(tier.id, (current) => ({ ...current, name: event.target.value }))} />
          <input aria-label={`Tier description in ${selected.name}`} title={tier.description} placeholder="When the Agent should choose this tier" value={tier.description} disabled={busy} onChange={(event) => updateTier(tier.id, (current) => ({ ...current, description: event.target.value }))} />
          <Select ariaLabel={`Tier model in ${selected.name}`} searchable value={referenceValue(tier.model)} options={modelOptions} disabled={busy} onChange={(value) => updateTier(tier.id, (current) => {
            const model = parseReference(value);
            if (!model) return { ...current, model: null, thinkingLevel: undefined };
            const supported = levelOptions.get(value) || [];
            return { ...current, model, thinkingLevel: nearestLevel(supported, current.thinkingLevel) };
          })} />
          {tier.model ? <Select ariaLabel={`Tier thinking level in ${selected.name}`} value={tier.thinkingLevel || ""} options={(levelOptions.get(referenceValue(tier.model)) || []).map((level) => ({ value: level, label: level }))} disabled={busy} onChange={(value) => updateTier(tier.id, (current) => ({ ...current, thinkingLevel: value as ThinkingLevel }))} /> : <span className="model-preset-inherit">Inherits main Session</span>}
          <button type="button" className="secondary-button" title="Delete tier" aria-label={`Delete tier ${tier.name} in ${selected.name}`} disabled={busy || selected.tiers.length === 1} onClick={() => removeTier(tier.id)}><Trash2 size={13} /></button>
        </div> : <div className="model-preset-tier model-preset-tier-read" key={tier.id}>
          <strong title={tier.name}>{tier.name}</strong>
          <span title={tier.description}>{tier.description}</span>
          <span>{tier.model ? `${modelLabels.get(referenceValue(tier.model))?.label || tier.model.id} · ${tier.model.provider}` : "Same as main Session"}</span>
          <span>{tier.model ? tier.thinkingLevel : "Inherits main Session"}</span>
          <span />
        </div>)}
      </div>
      {editing && <div className="model-preset-edit-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={addTier}><Plus size={13} />Add tier</button>
        <div>
          <button type="button" className="secondary-button" disabled={saving} onClick={cancel}>Cancel</button>
          <button type="button" className="primary-button" disabled={busy || problems.length > 0} onClick={() => void save()}>{saving ? "Saving" : "Save presets"}</button>
        </div>
      </div>}
      {problems.length > 0 && <p className="model-preset-problem">{problems[0]}</p>}
    </div>}
  </div>;
}

function Small({ children }: { children: number }) {
  return <em className="model-preset-tier-count">{children}</em>;
}

function validate(presets: ModelPresetSettings, levelOptions: Map<string, ThinkingLevel[]>): string[] {
  const problems: string[] = [];
  for (const preset of presets.presets) {
    const name = preset.name.trim();
    if (!name) problems.push("The preset needs a name.");
    if (preset.tiers.length === 0) problems.push(`Preset ${name || "unnamed"} needs at least one tier.`);
    const tierNames = new Set<string>();
    for (const tier of preset.tiers) {
      const tierName = tier.name.trim();
      if (!tierName) problems.push(`A tier in preset ${name || "unnamed"} needs a name.`);
      else if (tierNames.has(tierName.toLowerCase())) problems.push(`Preset ${name || "unnamed"} has two tiers named ${tierName}.`);
      tierNames.add(tierName.toLowerCase());
      if (!tier.description.trim()) problems.push(`Tier ${tierName || "unnamed"} needs a description.`);
      if (tier.model && !tier.thinkingLevel) problems.push(`Tier ${tierName || "unnamed"} needs a thinking level.`);
      if (tier.model && tier.thinkingLevel && !(levelOptions.get(referenceValue(tier.model)) || []).includes(tier.thinkingLevel)) problems.push(`Tier ${tierName || "unnamed"} uses a thinking level this model does not support.`);
    }
  }
  return problems;
}
