import { FileText, LoaderCircle, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { ProjectInstructionFile, ProjectInstructionsResponse, ProjectInstructionsSettings as InstructionsSettings } from "../types";

function Toggle({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} className={`settings-toggle ${checked ? "enabled" : ""}`} onClick={() => onChange(!checked)}><span /></button>;
}

/** Project instruction files delivered to every new Session, either inside the system prompt or as one hidden message, plus the user text appended in message mode. */
export function ProjectInstructionsSettings({ settings, files, preview, disabled, onSaved }: { settings: InstructionsSettings; files: ProjectInstructionFile[]; preview: string; disabled: boolean; onSaved: (response: ProjectInstructionsResponse, message: string) => void }) {
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { setDraft(settings); }, [settings]);

  const busy = disabled || saving;
  const messageMode = draft.mode === "message";
  const changed = draft.mode !== settings.mode || draft.append !== settings.append;

  async function save(): Promise<void> {
    setSaving(true); setError("");
    try {
      const response = await api.saveProjectInstructions({ mode: draft.mode, append: draft.append });
      setDraft(response.settings);
      onSaved(response, response.settings.mode === "message" ? "Project instructions saved. New Sessions receive the instruction message." : "Project instructions saved. New Sessions read the instruction files from the system prompt.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Cannot save project instructions");
    } finally {
      setSaving(false);
    }
  }

  return <section className="settings-section">
    <div className="settings-section-title"><FileText size={17} /><div><h3>Project instructions</h3><p>Instruction files passed to the Agent in each Session. Pi-Ark reads the AGENTS.md, AGENTS.override.md and CLAUDE.md family files from the Workspace and its parent directories.</p></div></div>
    <div className="settings-rows">
      <div className="settings-row"><div><strong>Inject project instructions as a Session message</strong><span>On: each new Session receives one hidden message built from the detected files and your additional instructions. Off: the instruction files are part of the system prompt, and the result appears in the Preview effective prompt block above.</span></div><Toggle label="Inject project instructions as a Session message" checked={messageMode} disabled={busy} onChange={(checked) => setDraft({ ...draft, mode: checked ? "message" : "system" })} /></div>
    </div>
    <div className="project-instructions-files">
      <span>Detected files</span>
      {files.length === 0 ? <p>No project instruction files were found in the scanned Workspace or its parent directories.</p> : <ul>{files.map((file) => <li key={file.path}><code>{file.path}</code><span>{file.characters} characters</span>{file.empty && <em>empty</em>}</li>)}</ul>}
    </div>
    <label className="settings-field settings-prompt-field"><span>Additional instructions after the generated text</span><textarea className="settings-textarea" rows={6} value={draft.append} disabled={busy || !messageMode} onChange={(event) => setDraft({ ...draft, append: event.target.value })} placeholder="Add your own instructions for the Agent" /><small>{messageMode ? "Placed after the generated text that lists the detected files. New Sessions include it at the end of the instruction message." : "This text applies to the Session message mode only. In system prompt mode, use Global system prompt append for text added to the system prompt."}</small></label>
    <div className="system-prompt-editor-actions">
      <button type="button" className="secondary-button" disabled={busy || !changed} onClick={() => { setDraft(settings); setError(""); }}>Cancel</button>
      <button type="button" className="primary-button" disabled={busy || !changed} onClick={() => void save()}>{saving ? <LoaderCircle size={14} /> : <Save size={14} />}Save project instructions</button>
    </div>
    {messageMode
      ? <details className="settings-prompt-preview"><summary><FileText size={14} />Preview injected instructions</summary>
        <div className="system-prompt-view"><div className="system-prompt-toolbar"><span className="system-prompt-mode">Injected message text</span></div><pre>{preview || "Save project instructions to load the text of the instruction message."}</pre></div>
      </details>
      : <div className="project-instructions-note"><FileText size={14} /><p>Instruction files are delivered through the system prompt in this mode. Expand Preview effective prompt above to read the prompt that new Sessions receive.</p></div>}
    {error && <div className="dialog-error">{error}</div>}
  </section>;
}
