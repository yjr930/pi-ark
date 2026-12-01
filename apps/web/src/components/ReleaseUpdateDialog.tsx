import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, Download, LoaderCircle, RotateCw } from "lucide-react";
import { api } from "../api";
import { withBasePath } from "../base-path";
import type { ReleaseUpdateProgress, ReleaseUpdateStage } from "../types";

const steps = [
  { stage: "checking", title: "Check the latest release" },
  { stage: "downloading", title: "Download the release" },
  { stage: "verifying", title: "Verify the release" },
  { stage: "installing", title: "Install the release" },
  { stage: "ready", title: "Restart Pi-Ark" },
] as const;

const order: ReleaseUpdateStage[] = ["checking", "downloading", "verifying", "installing", "ready"];
const restartDelaySeconds = 5;
const megabyte = 1024 * 1024;

type Phase = "confirm" | "running" | "ready" | "counting" | "restarting" | "failed";

interface ReleaseUpdateDialogProps {
  version?: string;
  initialProgress?: ReleaseUpdateProgress;
  onClose: () => void;
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / megabyte).toFixed(1)} MB`;
}

function initialPhase(progress?: ReleaseUpdateProgress): Phase {
  if (!progress || progress.stage === "idle") return "confirm";
  if (progress.error) return "confirm";
  if (progress.stage === "ready") return "ready";
  if (progress.stage === "restarting") return "restarting";
  return "running";
}

export function ReleaseUpdateDialog({ version, initialProgress, onClose }: ReleaseUpdateDialogProps) {
  const [phase, setPhase] = useState<Phase>(() => initialPhase(initialProgress));
  const [progress, setProgress] = useState<ReleaseUpdateProgress | undefined>(initialProgress);
  const [countdown, setCountdown] = useState<number | null>(null);
  const mounted = useRef(true);
  const restartRequested = useRef(false);
  const targetVersion = progress?.targetVersion || version;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (phase !== "running") return;
    const timer = setInterval(() => {
      void api.releaseInfo().then((info) => {
        if (!mounted.current) return;
        if (info.updateProgress) setProgress(info.updateProgress);
        if (info.updateProgress?.error) setPhase("failed");
        else if (info.updateProgress?.stage === "ready") setPhase("ready");
      }).catch(() => undefined);
    }, 800);
    return () => clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown > 0) {
      const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(timer);
    }
    if (restartRequested.current) return;
    restartRequested.current = true;
    setPhase("restarting");
    void api.restartRelease().catch(() => undefined);
    void waitForRestart();
  }, [countdown]);

  async function start() {
    setPhase("running");
    setCountdown(null);
    restartRequested.current = false;
    setProgress({ stage: "checking", message: "Checking the latest Pi-Ark release", receivedBytes: 0, totalBytes: 0, log: [], updatedAt: Date.now() });
    try {
      const result = await api.updateRelease();
      if (!mounted.current) return;
      setProgress(result.updateProgress);
      setPhase(result.updateProgress?.error ? "failed" : "ready");
    } catch (error) {
      const info = await api.releaseInfo().catch(() => undefined);
      if (!mounted.current) return;
      if (info?.updateProgress) setProgress(info.updateProgress);
      else setProgress((current) => ({ ...(current ?? { stage: "checking", message: "", receivedBytes: 0, totalBytes: 0, log: [], updatedAt: Date.now() }), error: error instanceof Error ? error.message : String(error) }));
      setPhase("failed");
    }
  }

  async function waitForRestart() {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    for (let attempt = 0; attempt < 150; attempt += 1) {
      if (!mounted.current) return;
      try {
        const response = await fetch(withBasePath("/api/health"), { cache: "no-store", credentials: "same-origin" });
        if (response.ok) { window.location.reload(); return; }
      } catch { /* the service is still restarting */ }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (mounted.current) {
      setProgress((current) => ({ ...(current ?? { stage: "restarting", message: "", receivedBytes: 0, totalBytes: 0, log: [], updatedAt: Date.now() }), error: "Pi-Ark did not answer after the restart. Check the service status." }));
      setPhase("failed");
    }
  }

  function close() {
    if (phase === "running" || phase === "counting" || phase === "restarting") return;
    onClose();
  }

  function stepState(index: number): "done" | "active" | "pending" | "failed" {
    const activeIndex = Math.max(0, order.indexOf(progress?.stage ?? "checking"));
    if (index < activeIndex) return "done";
    if (index > activeIndex) return "pending";
    return phase === "failed" ? "failed" : "active";
  }

  function stepDetail(index: number) {
    if (stepState(index) !== "active" || !progress) return undefined;
    if (index !== 1) return progress.stage === "checking" || progress.stage === "verifying" || progress.stage === "installing" ? <span className="release-update-detail">{progress.message}</span> : undefined;
    if (progress.stage !== "downloading") return undefined;
    const percent = progress.totalBytes > 0 ? Math.min(100, Math.round((progress.receivedBytes / progress.totalBytes) * 100)) : undefined;
    return <div className="release-update-download">
      <div className={`release-update-meter${percent === undefined ? " indeterminate" : ""}`} role="progressbar" aria-label="Download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={percent === undefined ? undefined : { width: `${percent}%` }} /></div>
      <span>{progress.receivedBytes > 0 ? formatMegabytes(progress.receivedBytes) : "Starting download"}{progress.totalBytes > 0 ? ` of ${formatMegabytes(progress.totalBytes)}` : ""}{percent === undefined ? "" : ` · ${percent}%`}</span>
    </div>;
  }

  const title = phase === "confirm" ? "Update Pi-Ark?" : phase === "failed" ? "Update failed" : phase === "ready" ? "Update ready" : phase === "running" ? "Updating Pi-Ark…" : "Restarting Pi-Ark…";
  const description = phase === "confirm"
    ? `Pi-Ark will install release ${targetVersion ?? "the latest release"}, switch the current release atomically, and preserve this data directory. The service restarts only after you confirm.`
    : phase === "ready"
      ? `${targetVersion ? `Release ${targetVersion} is` : "The new release is"} installed. The service restarts ${restartDelaySeconds} seconds after you click Restart now.`
      : phase === "failed"
        ? "The release update did not finish. The running release stays unchanged."
        : phase === "running"
          ? "Keep this page open. The release installs first; the restart waits for your confirmation."
          : "The page reloads automatically when the new release answers.";

  return <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="dialog-card compact-dialog release-update-dialog" role="dialog" aria-modal="true" aria-labelledby="release-update-title">
      <div className="dialog-header no-close">
        <div className={`dialog-icon${phase === "failed" ? " danger" : ""}`}>{phase === "confirm" ? <Download size={18} /> : phase === "failed" ? <CircleAlert size={18} /> : phase === "ready" ? <Check size={18} /> : <LoaderCircle size={18} className="model-refresh-spin" />}</div>
        <div><h2 id="release-update-title">{title}</h2><p>{description}</p></div>
      </div>
      {phase !== "confirm" && <ol className="release-update-steps">
        {steps.map((step, index) => <li key={step.stage} className={`release-update-step ${stepState(index)}`}>
          <span className="release-update-marker">{stepState(index) === "done" ? <Check size={12} /> : stepState(index) === "failed" ? <CircleAlert size={12} /> : index + 1}</span>
          <div>
            <strong>{step.title}</strong>
            {stepDetail(index)}
            {index === 4 && stepState(index) === "active" && phase !== "failed" && <span className="release-update-detail">{phase === "counting" || phase === "restarting" ? `Restarting in ${countdown ?? 0} seconds` : `Restarts ${restartDelaySeconds} seconds after you confirm`}</span>}
          </div>
        </li>)}
      </ol>}
      {progress?.error && <p className="dialog-error release-update-error">{progress.error}</p>}
      {phase === "confirm" && <div className="dialog-actions">
        <button type="button" className="secondary-button" onClick={close}>Cancel</button>
        <button type="button" className="primary-button" onClick={() => void start()}><Download size={14} />Update Pi-Ark</button>
      </div>}
      {phase === "running" && <div className="dialog-actions">
        <button type="button" className="primary-button" disabled><LoaderCircle size={14} />Updating Pi-Ark</button>
      </div>}
      {phase === "ready" && <div className="dialog-actions">
        <button type="button" className="secondary-button" onClick={close}>Close</button>
        <button type="button" className="primary-button" onClick={() => { setPhase("counting"); setCountdown(restartDelaySeconds); }}><RotateCw size={14} />Restart now</button>
      </div>}
      {phase === "counting" && <div className="dialog-actions">
        <button type="button" className="primary-button" disabled><LoaderCircle size={14} />Restarting in {countdown ?? restartDelaySeconds} seconds</button>
      </div>}
      {phase === "restarting" && <div className="dialog-actions">
        <button type="button" className="primary-button" disabled><LoaderCircle size={14} />Restarting Pi-Ark</button>
      </div>}
      {phase === "failed" && <div className="dialog-actions">
        <button type="button" className="secondary-button" onClick={close}>Close</button>
        <button type="button" className="primary-button" onClick={() => void start()}><RotateCw size={14} />Try again</button>
      </div>}
    </div>
  </div>;
}
