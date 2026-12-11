import { LoaderCircle, RotateCcw, Save, Wand2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { ModelPreferences, SessionAutomationSettings as AutomationSettings } from "../types";
import { Select } from "./Select";

const MAX_PROMPT_LENGTH = 4000;
const MIN_IDLE_COMPACT_MINUTES = 5;
const MAX_IDLE_COMPACT_MINUTES = 1440;
const DEFAULT_IDLE_COMPACT: AutomationSettings["idleCompact"] = { enabled: false, minutes: 50, maxMinutes: 59 };

function idleCompactOf(settings: AutomationSettings): AutomationSettings["idleCompact"] {
  return { ...DEFAULT_IDLE_COMPACT, ...settings.idleCompact };
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} className={`settings-toggle ${checked ? "enabled" : ""}`} onClick={() => onChange(!checked)}><span /></button>;
}

function referenceValue(reference: { provider: string; id: string } | null): string {
  return reference ? `${reference.provider}\u0000${reference.id}` : "";
}

function parseReference(value: string): { provider: string; id: string } | null {
  if (!value) return null;
  const index = value.indexOf("\u0000");
  return { provider: value.slice(0, index), id: value.slice(index + 1) };
}

/** Session titles, grouping, idle compaction, and the naming prompt, shared by all workspaces. */
export function SessionAutomationSettings({ settings, models, disabled, onSaved }: { settings: AutomationSettings; models: ModelPreferences["models"]; disabled: boolean; onSaved: (settings: AutomationSettings, message: string) => void }) {
  const [draft, setDraft] = useState(settings);
  const [promptDraft, setPromptDraft] = useState(settings.autoName.prompt);
  const [minutesDraft, setMinutesDraft] = useState(String(idleCompactOf(settings).minutes));
  const [upperDraft, setUpperDraft] = useState(String(idleCompactOf(settings).maxMinutes));
  const [minutesError, setMinutesError] = useState("");
  const [upperError, setUpperError] = useState("");
  const [defaultPrompt, setDefaultPrompt] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const next = { ...settings, idleCompact: idleCompactOf(settings) };
    setDraft(next);
    setPromptDraft(settings.autoName.prompt);
    setMinutesDraft(String(next.idleCompact.minutes));
    setUpperDraft(String(next.idleCompact.maxMinutes));
    setMinutesError("");
    setUpperError("");
  }, [settings]);

  useEffect(() => {
    let current = true;
    void api.sessionAutomation().then((response) => { if (current) setDefaultPrompt(response.defaultPrompt); }).catch(() => undefined);
    return () => { current = false; };
  }, []);

  const busy = disabled || saving;
  const idleCompact = idleCompactOf(draft);
  const modelValue = referenceValue(draft.utilityModel);
  const modelOptions = [
    { value: "", label: "Same as the Session", description: "Uses the Session model for naming and grouping requests" },
    ...models.filter((model) => model.enabled).map((model) => ({ value: referenceValue({ provider: model.provider, id: model.id }), label: model.name || model.id, description: `${model.providerName} · ${model.id}`, status: model.reasoning ? "reasoning" : undefined })),
  ];
  const promptChanged = promptDraft !== settings.autoName.prompt;
  const promptValid = promptDraft.trim().length > 0 && promptDraft.length <= MAX_PROMPT_LENGTH;

  function commitIdleMinutes(): void {
    const minutes = Number(minutesDraft.trim());
    if (!Number.isInteger(minutes) || minutes < MIN_IDLE_COMPACT_MINUTES || minutes > MAX_IDLE_COMPACT_MINUTES) {
      setMinutesError(`Enter a whole number of minutes from ${MIN_IDLE_COMPACT_MINUTES} to ${MAX_IDLE_COMPACT_MINUTES}.`);
      setMinutesDraft(String(idleCompact.minutes));
      return;
    }
    if (minutes >= idleCompact.maxMinutes) {
      setMinutesError(`The value must be less than Upper limit for inactive time (${idleCompact.maxMinutes} minutes).`);
      setMinutesDraft(String(idleCompact.minutes));
      return;
    }
    setMinutesError("");
    setMinutesDraft(String(minutes));
    if (minutes === idleCompact.minutes) return;
    void save({ ...draft, idleCompact: { ...idleCompact, minutes } }, "Idle compaction time saved.");
  }

  function commitIdleUpper(): void {
    const maxMinutes = Number(upperDraft.trim());
    if (!Number.isInteger(maxMinutes) || maxMinutes < MIN_IDLE_COMPACT_MINUTES || maxMinutes > MAX_IDLE_COMPACT_MINUTES) {
      setUpperError(`Enter a whole number of minutes from ${MIN_IDLE_COMPACT_MINUTES} to ${MAX_IDLE_COMPACT_MINUTES}.`);
      setUpperDraft(String(idleCompact.maxMinutes));
      return;
    }
    if (maxMinutes <= idleCompact.minutes) {
      setUpperError(`The value must be greater than Inactive time before compaction (${idleCompact.minutes} minutes).`);
      setUpperDraft(String(idleCompact.maxMinutes));
      return;
    }
    setUpperError("");
    setUpperDraft(String(maxMinutes));
    if (maxMinutes === idleCompact.maxMinutes) return;
    void save({ ...draft, idleCompact: { ...idleCompact, maxMinutes } }, "Idle compaction upper limit saved.");
  }

  async function save(next: AutomationSettings, message: string): Promise<void> {
    setSaving(true); setError("");
    try {
      const response = await api.saveSessionAutomation(next);
      const saved = { ...response.settings, idleCompact: idleCompactOf(response.settings) };
      setDraft(saved);
      setPromptDraft(saved.autoName.prompt);
      setMinutesDraft(String(saved.idleCompact.minutes));
      setUpperDraft(String(saved.idleCompact.maxMinutes));
      setMinutesError("");
      setUpperError("");
      onSaved(saved, message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Cannot save session automation");
    } finally {
      setSaving(false);
    }
  }

  return <section className="settings-section">
    <div className="settings-section-title"><Wand2 size={17} /><div><h3>Session automation</h3><p>Model generated titles, session grouping, and idle compaction of inactive Sessions.</p></div></div>
    <label className="settings-field"><span>Utility model</span><Select ariaLabel="Utility model" value={modelValue} options={modelOptions} onChange={(value) => void save({ ...draft, utilityModel: parseReference(value) }, value ? "Utility model saved." : "Utility model follows the Session model.")} disabled={busy} /><small>Used for naming and grouping requests. Same as the Session reuses the Session model.</small></label>
    <div className="settings-rows">
      <div className="settings-row"><div><strong>Automatic session titles</strong><span>Generate a title after the first, second, and third turn. Sessions you rename keep your title.</span></div><Toggle checked={draft.autoName.enabled} label="Automatic session titles" onChange={(enabled) => void save({ ...draft, autoName: { ...draft.autoName, enabled } }, enabled ? "Automatic session titles enabled." : "Automatic session titles disabled.")} /></div>
      <div className="settings-row"><div><strong>Automatic session grouping</strong><span>Move an ungrouped Session into one existing group when the model finds a fitting group.</span></div><Toggle checked={draft.autoGroup.enabled} label="Automatic session grouping" onChange={(enabled) => void save({ ...draft, autoGroup: { enabled } }, enabled ? "Automatic session grouping enabled." : "Automatic session grouping disabled.")} /></div>
      <div className="settings-row"><div><strong>Compact inactive Sessions</strong><span>Pi-Ark compacts the Session when it has been inactive for at least Inactive time before compaction and less than Upper limit for inactive time. Compaction runs as background work, including for Sessions that are not open in the browser.</span></div><Toggle checked={idleCompact.enabled} label="Compact inactive Sessions" onChange={(enabled) => void save({ ...draft, idleCompact: { ...idleCompact, enabled } }, enabled ? "Idle compaction enabled." : "Idle compaction disabled.")} /></div>
    </div>
    <div className="settings-grid idle-compact-times">
      <div className="settings-field"><span>Inactive time before compaction</span><input aria-label="Inactive time before compaction in minutes" type="number" min={MIN_IDLE_COMPACT_MINUTES} max={MAX_IDLE_COMPACT_MINUTES} step={1} value={minutesDraft} disabled={busy} aria-invalid={minutesError ? true : undefined} onChange={(event) => { setMinutesDraft(event.target.value); if (minutesError) setMinutesError(""); }} onBlur={commitIdleMinutes} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} /><small>Minutes without activity before Pi-Ark summarizes the Session context. Range: {MIN_IDLE_COMPACT_MINUTES}–{MAX_IDLE_COMPACT_MINUTES} minutes. Default: {DEFAULT_IDLE_COMPACT.minutes} minutes. The field accepts changes with Compact inactive Sessions on or off.</small>{minutesError && <div className="dialog-error" role="alert">{minutesError}</div>}</div>
      <div className="settings-field"><span>Upper limit for inactive time</span><input aria-label="Upper limit for inactive time in minutes" type="number" min={MIN_IDLE_COMPACT_MINUTES} max={MAX_IDLE_COMPACT_MINUTES} step={1} value={upperDraft} disabled={busy} aria-invalid={upperError ? true : undefined} onChange={(event) => { setUpperDraft(event.target.value); if (upperError) setUpperError(""); }} onBlur={commitIdleUpper} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} /><small>Sessions whose inactivity reaches this limit are not compacted, because the provider prompt cache has expired. Must be greater than Inactive time before compaction. Range: {MIN_IDLE_COMPACT_MINUTES}–{MAX_IDLE_COMPACT_MINUTES} minutes. Default: {DEFAULT_IDLE_COMPACT.maxMinutes} minutes.</small>{upperError && <div className="dialog-error" role="alert">{upperError}</div>}</div>
    </div>
    <label className="settings-field settings-prompt-field"><span>Naming prompt</span><textarea className="settings-textarea" rows={6} value={promptDraft} disabled={busy} onChange={(event) => setPromptDraft(event.target.value)} /><small>The instruction is sent as an extra user message after the conversation. The Session does not store it, and later requests do not include it.</small></label>
    <div className="system-prompt-editor-actions">
      <button type="button" className="secondary-button" disabled={busy || !defaultPrompt || promptDraft === defaultPrompt} onClick={() => setPromptDraft(defaultPrompt)}><RotateCcw size={14} />Reset to default</button>
      <button type="button" className="secondary-button" disabled={busy || !promptChanged} onClick={() => setPromptDraft(settings.autoName.prompt)}>Cancel</button>
      <button type="button" className="primary-button" disabled={busy || !promptChanged || !promptValid} onClick={() => void save({ ...draft, autoName: { ...draft.autoName, prompt: promptDraft } }, "Naming prompt saved.")}>{saving ? <LoaderCircle size={14} /> : <Save size={14} />}Save naming prompt</button>
    </div>
    {promptDraft.length > MAX_PROMPT_LENGTH && <div className="dialog-error">The naming prompt must be {MAX_PROMPT_LENGTH} characters or fewer.</div>}
    {error && <div className="dialog-error">{error}</div>}
  </section>;
}
