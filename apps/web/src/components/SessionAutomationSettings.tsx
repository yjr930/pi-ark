import { LoaderCircle, RotateCcw, Save, Wand2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { ModelPreferences, SessionAutomationSettings as AutomationSettings } from "../types";
import { Select } from "./Select";

const MAX_PROMPT_LENGTH = 4000;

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

/** Session titles, grouping, and the naming prompt, shared by all workspaces. */
export function SessionAutomationSettings({ settings, models, disabled, onSaved }: { settings: AutomationSettings; models: ModelPreferences["models"]; disabled: boolean; onSaved: (settings: AutomationSettings, message: string) => void }) {
  const [draft, setDraft] = useState(settings);
  const [promptDraft, setPromptDraft] = useState(settings.autoName.prompt);
  const [defaultPrompt, setDefaultPrompt] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setDraft(settings);
    setPromptDraft(settings.autoName.prompt);
  }, [settings]);

  useEffect(() => {
    let current = true;
    void api.sessionAutomation().then((response) => { if (current) setDefaultPrompt(response.defaultPrompt); }).catch(() => undefined);
    return () => { current = false; };
  }, []);

  const busy = disabled || saving;
  const modelValue = referenceValue(draft.utilityModel);
  const modelOptions = [
    { value: "", label: "Same as the Session", description: "Uses the Session model for naming and grouping requests" },
    ...models.filter((model) => model.enabled).map((model) => ({ value: referenceValue({ provider: model.provider, id: model.id }), label: model.name || model.id, description: `${model.providerName} · ${model.id}`, status: model.reasoning ? "reasoning" : undefined })),
  ];
  const promptChanged = promptDraft !== settings.autoName.prompt;
  const promptValid = promptDraft.trim().length > 0 && promptDraft.length <= MAX_PROMPT_LENGTH;

  async function save(next: AutomationSettings, message: string): Promise<void> {
    setSaving(true); setError("");
    try {
      const response = await api.saveSessionAutomation(next);
      setDraft(response.settings);
      setPromptDraft(response.settings.autoName.prompt);
      onSaved(response.settings, message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Cannot save session automation");
    } finally {
      setSaving(false);
    }
  }

  return <section className="settings-section">
    <div className="settings-section-title"><Wand2 size={17} /><div><h3>Session automation</h3><p>Model generated titles and grouping for ordinary Sessions, plus the prompt used for titles.</p></div></div>
    <label className="settings-field"><span>Utility model</span><Select ariaLabel="Utility model" value={modelValue} options={modelOptions} onChange={(value) => void save({ ...draft, utilityModel: parseReference(value) }, value ? "Utility model saved." : "Utility model follows the Session model.")} disabled={busy} /><small>Used for naming and grouping requests. Same as the Session reuses the Session model.</small></label>
    <div className="settings-rows">
      <div className="settings-row"><div><strong>Automatic session titles</strong><span>Generate a title after the first, second, and third turn. Sessions you rename keep your title.</span></div><Toggle checked={draft.autoName.enabled} label="Automatic session titles" onChange={(enabled) => void save({ ...draft, autoName: { ...draft.autoName, enabled } }, enabled ? "Automatic session titles enabled." : "Automatic session titles disabled.")} /></div>
      <div className="settings-row"><div><strong>Automatic session grouping</strong><span>Move an ungrouped Session into one existing group when the model finds a fitting group.</span></div><Toggle checked={draft.autoGroup.enabled} label="Automatic session grouping" onChange={(enabled) => void save({ ...draft, autoGroup: { enabled } }, enabled ? "Automatic session grouping enabled." : "Automatic session grouping disabled.")} /></div>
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
