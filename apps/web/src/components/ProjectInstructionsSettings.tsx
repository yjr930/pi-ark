import { FileText, LoaderCircle, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { ProjectInstructionFile, ProjectInstructionsResponse, ProjectInstructionsSettings as InstructionsSettings } from "../types";

/** Project instruction files read into every new Session, plus the user text appended after them. */
export function ProjectInstructionsSettings({ settings, files, preview, disabled, onSaved }: { settings: InstructionsSettings; files: ProjectInstructionFile[]; preview: string; disabled: boolean; onSaved: (response: ProjectInstructionsResponse, message: string) => void }) {
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { setDraft(settings); }, [settings]);

  const busy = disabled || saving;
  const changed = draft.enabled !== settings.enabled || draft.append !== settings.append;

  async function save(): Promise<void> {
    setSaving(true); setError("");
    try {
      const response = await api.saveProjectInstructions({ enabled: draft.enabled, append: draft.append });
      setDraft(response.settings);
      onSaved(response, "Project instructions saved. New Sessions use this text.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Cannot save project instructions");
    } finally {
      setSaving(false);
    }
  }

  return <section className="settings-section">
    <div className="settings-section-title"><FileText size={17} /><div><h3>Project instructions</h3><p>Instruction files passed to the Agent as one message in each Session. Your own text is appended after them.</p></div></div>
    <div className="settings-rows">
      <label className="settings-row project-instructions-toggle"><div><strong>Read project instruction files</strong><span>Read AGENTS.md, AGENTS.override.md and CLAUDE.md family files from the Workspace and its parent directories.</span></div><input type="checkbox" checked={draft.enabled} disabled={busy} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} /></label>
    </div>
    <div className="project-instructions-files">
      <span>Detected files</span>
      {files.length === 0 ? <p>No project instruction files were found in the scanned Workspace or its parent directories.</p> : <ul>{files.map((file) => <li key={file.path}><code>{file.path}</code><span>{file.characters} characters</span>{file.empty && <em>empty</em>}</li>)}</ul>}
    </div>
    <label className="settings-field settings-prompt-field"><span>Additional instructions after the generated text</span><textarea className="settings-textarea" rows={6} value={draft.append} disabled={busy} onChange={(event) => setDraft({ ...draft, append: event.target.value })} placeholder="Add your own instructions for the Agent" /><small>Placed after the generated text that lists the detected files. New Sessions include it at the end of the instruction message.</small></label>
    <div className="system-prompt-editor-actions">
      <button type="button" className="secondary-button" disabled={busy || !changed} onClick={() => { setDraft(settings); setError(""); }}>Cancel</button>
      <button type="button" className="primary-button" disabled={busy || !changed} onClick={() => void save()}>{saving ? <LoaderCircle size={14} /> : <Save size={14} />}Save project instructions</button>
    </div>
    <details className="settings-prompt-preview"><summary><FileText size={14} />Preview injected instructions</summary>
      <div className="system-prompt-view"><div className="system-prompt-toolbar"><span className="system-prompt-mode">Injected message text</span></div><pre>{preview || "The next Session receives no project instruction message."}</pre></div>
    </details>
    {error && <div className="dialog-error">{error}</div>}
  </section>;
}
