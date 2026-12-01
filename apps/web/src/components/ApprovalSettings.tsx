import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { Check, CircleAlert, LoaderCircle, Save, ShieldAlert } from "lucide-react";
import { api } from "../api";
import type { ApprovalSettingsView, DeleteCommandApprovalMode, DeleteCommandApprovalSettings, Workspace } from "../types";
import { Select } from "./Select";

const modeOptions = [
  { value: "on", label: "Ask for approval", description: "Wait for the approval card before running." },
  { value: "off", label: "Allow", description: "Run delete commands without asking." },
  { value: "deny", label: "Auto-deny", description: "Block the command and send the message below." },
];
const scopeOptions = [
  { value: "inherit", label: "Use global default" },
  { value: "custom", label: "Custom" },
];

function modeLabel(mode: DeleteCommandApprovalMode): string {
  return mode === "on" ? "Ask for approval" : mode === "off" ? "Allow" : "Auto-deny";
}

export interface ApprovalSettingsHandle {
  refresh: () => Promise<void>;
}

interface ApprovalSettingsProps {
  active: boolean;
  workspaceId: string;
  workspaces: Workspace[];
  workspacesLoading: boolean;
  onBusyChange: (busy: boolean) => void;
}

function DenyMessageEditor({ value, savedValue, saving, onChange, onSave, onCancel }: { value: string; savedValue: string; saving: boolean; onChange: (value: string) => void; onSave: () => void; onCancel: () => void }) {
  const changed = value.trim() !== savedValue;
  return <>
    <label className="settings-field approval-deny-message"><span>Auto-deny message</span><textarea className="settings-textarea" rows={3} maxLength={2000} value={value} placeholder="Explain why the delete command was blocked" onChange={(event) => onChange(event.target.value)} /><small>The model receives this message followed by the blocked command.</small></label>
    <div className="system-prompt-editor-actions"><button type="button" className="secondary-button" disabled={saving || !changed} onClick={onCancel}>Cancel</button><button type="button" className="primary-button" disabled={saving || !changed || !value.trim()} onClick={onSave}>{saving ? <LoaderCircle size={14} /> : <Save size={14} />}Save message</button></div>
  </>;
}

export const ApprovalSettings = forwardRef<ApprovalSettingsHandle, ApprovalSettingsProps>(function ApprovalSettings({ active, workspaceId, workspaces, workspacesLoading, onBusyChange }, ref) {
  const scope = useId();
  const [selection, setSelection] = useState<{ origin: string; id: string }>();
  const [view, setView] = useState<ApprovalSettingsView | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [globalDraft, setGlobalDraft] = useState("");
  const [workspaceDraft, setWorkspaceDraft] = useState("");
  const loadRevision = useRef(0);
  const selected = workspaces.find((item) => selection?.origin === workspaceId && item.id === selection.id)
    ?? workspaces.find((item) => item.id === workspaceId)
    ?? workspaces[0];
  const selectedId = selected?.id || "";

  const load = useCallback(async () => {
    if (!active) return;
    const revision = ++loadRevision.current;
    setLoading(true);
    try {
      const next = selectedId
        ? await api.workspaceApprovals(selectedId)
        : await api.globalPreferences().then((preferences) => ({ global: preferences.approvals, override: null, effective: preferences.approvals }));
      if (revision !== loadRevision.current) return;
      setView(next);
      setGlobalDraft(next.global.deleteCommandsDenyMessage);
      setWorkspaceDraft((next.override ?? next.global).deleteCommandsDenyMessage);
    } catch (reason) {
      if (revision === loadRevision.current) setNotice({ kind: "error", text: reason instanceof Error ? reason.message : "Cannot load command approval settings" });
    } finally {
      if (revision === loadRevision.current) setLoading(false);
    }
  }, [active, selectedId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!active) setNotice(null); }, [active]);
  useEffect(() => { onBusyChange(loading || saving); }, [loading, saving, onBusyChange]);
  useImperativeHandle(ref, () => ({ refresh: load }), [load]);

  async function saveGlobal(next: DeleteCommandApprovalSettings, success: string): Promise<void> {
    setSaving(true); setNotice(null);
    try {
      const saved = await api.saveApprovalSettings(next);
      setView((current) => current ? { ...current, global: saved, effective: current.override ?? saved } : current);
      setGlobalDraft(saved.deleteCommandsDenyMessage);
      setNotice({ kind: "success", text: success });
    } catch (reason) {
      setNotice({ kind: "error", text: reason instanceof Error ? reason.message : "Cannot save command approval settings" });
    } finally { setSaving(false); }
  }

  async function saveWorkspace(input: { useGlobal: boolean; deleteCommands?: DeleteCommandApprovalMode; deleteCommandsDenyMessage?: string }): Promise<void> {
    if (!selectedId) return;
    setSaving(true); setNotice(null);
    try {
      const next = await api.saveWorkspaceApprovals(selectedId, input);
      setView(next);
      setGlobalDraft(next.global.deleteCommandsDenyMessage);
      setWorkspaceDraft((next.override ?? next.global).deleteCommandsDenyMessage);
      setNotice({ kind: "success", text: input.useGlobal ? "Workspace now uses the global default." : "Workspace command approval saved." });
    } catch (reason) {
      setNotice({ kind: "error", text: reason instanceof Error ? reason.message : "Cannot save workspace command approval" });
    } finally { setSaving(false); }
  }

  const globalTitleId = `${scope}-global`;
  const workspaceTitleId = `${scope}-workspace`;
  const globalMode = view?.global.deleteCommands;
  const override = view?.override ?? null;
  const effectiveMode = override?.deleteCommands ?? globalMode;
  return <div className="approval-settings">
    {notice && <div role="status" className={`settings-notice ${notice.kind}`}>{notice.kind === "success" ? <Check size={15} /> : <CircleAlert size={15} />}{notice.text}</div>}
    <section className="settings-section" aria-labelledby={globalTitleId}>
      <div className="settings-section-title"><ShieldAlert size={17} /><div><h3 id={globalTitleId}>Command approval</h3><p>Delete commands can wait for approval, run without asking, or be denied automatically. Each workspace inherits this global default unless it has an override.</p></div></div>
      {!view ? <div className="settings-inline-loading" role="status">{loading ? <LoaderCircle size={16} className="agent-resource-spin" /> : <CircleAlert size={16} />}{loading ? "Loading command approval…" : "Command approval is unavailable."}</div> : <>
        <div className="approval-global">
          <div className="settings-rows"><div className="settings-row"><div><strong>Global default</strong><span>Current mode: {modeLabel(view.global.deleteCommands)}.</span></div><Select ariaLabel="Global delete command approval" value={view.global.deleteCommands} options={modeOptions} disabled={saving || loading} onChange={(value) => void saveGlobal({ ...view.global, deleteCommands: value as DeleteCommandApprovalMode }, "Global command approval saved.")} /></div></div>
          {view.global.deleteCommands === "deny" && <DenyMessageEditor value={globalDraft} savedValue={view.global.deleteCommandsDenyMessage} saving={saving} onChange={setGlobalDraft} onSave={() => void saveGlobal({ ...view.global, deleteCommandsDenyMessage: globalDraft.trim() }, "Auto-deny message saved.")} onCancel={() => setGlobalDraft(view.global.deleteCommandsDenyMessage)} />}
        </div>
        <div className="approval-subsection approval-workspace" aria-labelledby={workspaceTitleId}>
          <div className="approval-subsection-title"><h4 id={workspaceTitleId}>Workspace overrides</h4><p>Choose a workspace, then inherit the global default or keep its own mode and auto-deny message.</p></div>
          {workspacesLoading ? <div className="settings-inline-loading" role="status"><LoaderCircle size={16} className="agent-resource-spin" />Loading Workspaces…</div> : !selected ? <p className="approval-settings-caption">Open a Workspace to configure an override.</p> : <>
            <div className="settings-field approval-workspace-field"><span>Workspace</span><Select ariaLabel="Workspace for command approval" value={selectedId} options={workspaces.map((item) => ({ value: item.id, label: item.name, description: item.path }))} disabled={saving || loading} onChange={(id) => setSelection({ origin: workspaceId, id })} /></div>
            {view && <>
              <div className="settings-rows"><div className="settings-row"><div><strong>Configuration</strong><span>Global default: {modeLabel(view.global.deleteCommands)} · Effective: {modeLabel(effectiveMode || "on")}</span></div><Select ariaLabel="Workspace command approval scope" value={override ? "custom" : "inherit"} options={scopeOptions} disabled={saving || loading} onChange={(value) => {
                if (value === "inherit") { if (override) void saveWorkspace({ useGlobal: true }); return; }
                if (!override) void saveWorkspace({ useGlobal: false, deleteCommands: view.global.deleteCommands, deleteCommandsDenyMessage: view.global.deleteCommandsDenyMessage });
              }} /></div></div>
              {override && <>
                <div className="settings-rows"><div className="settings-row"><div><strong>Delete commands</strong><span>Applies only to {selected.name}.</span></div><Select ariaLabel="Workspace delete command approval" value={override.deleteCommands} options={modeOptions} disabled={saving || loading} onChange={(value) => void saveWorkspace({ useGlobal: false, deleteCommands: value as DeleteCommandApprovalMode, deleteCommandsDenyMessage: override.deleteCommandsDenyMessage })} /></div></div>
                {override.deleteCommands === "deny" && <DenyMessageEditor value={workspaceDraft} savedValue={override.deleteCommandsDenyMessage} saving={saving} onChange={setWorkspaceDraft} onSave={() => void saveWorkspace({ useGlobal: false, deleteCommands: "deny", deleteCommandsDenyMessage: workspaceDraft.trim() })} onCancel={() => setWorkspaceDraft(override.deleteCommandsDenyMessage)} />}
              </>}
            </>}
          </>}
        </div>
      </>}
    </section>
  </div>;
});
