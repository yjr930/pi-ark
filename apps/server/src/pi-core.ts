import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { arkHome, piArkAgentDir } from "./config.js";

const exec = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const releasePath = join(projectRoot, "RELEASE.json");
const repository = process.env.PI_ARK_RELEASE_REPOSITORY || "yjr930/pi-ark";

interface ReleaseManifest {
  version: string;
  piCoreVersion: string;
  platform: string;
  architecture: string;
  builtAt: string;
}

function packageRoot(packageName: string): string {
  let current = dirname(fileURLToPath(import.meta.resolve(packageName)));
  while (true) {
    if (existsSync(join(current, "package.json"))) return current;
    const parent = dirname(current);
    if (parent === current) throw new Error(`Cannot locate ${packageName} package root`);
    current = parent;
  }
}

async function jsonFile<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

async function currentVersion(): Promise<string> {
  return (await jsonFile<{ version: string }>(join(projectRoot, "package.json"))).version;
}

async function latestRelease(): Promise<{ version: string; url: string } | undefined> {
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "Pi-Ark" }, signal: AbortSignal.timeout(30000) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`GitHub Releases returned HTTP ${response.status}`);
  const release = await response.json() as { tag_name?: string; html_url?: string };
  if (!release.tag_name) return undefined;
  return { version: release.tag_name.replace(/^v/, ""), url: release.html_url || `https://github.com/${repository}/releases/tag/${release.tag_name}` };
}

function commandMessage(error: unknown): string {
  const message = typeof error === "object" && error !== null && "stderr" in error && typeof error.stderr === "string" && error.stderr.trim() ? error.stderr.trim() : error instanceof Error ? error.message : String(error);
  return message.length > 4000 ? `${message.slice(0, 4000)}…` : message;
}

export function releaseCommandPrefix(cli: string, prefix: string, portable: boolean, nodePath = process.execPath, platform: NodeJS.Platform = process.platform): string {
  if (!portable) return cli;
  const launcher = (platform === "win32" ? win32 : posix).join(prefix, "bin", `${cli}.mjs`);
  if (platform === "win32") return `& '${nodePath.replaceAll("'", "''")}' '${launcher.replaceAll("'", "''")}'`;
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
  return `${quote(nodePath)} ${quote(launcher)}`;
}

export type ReleaseUpdateStage = "idle" | "checking" | "downloading" | "verifying" | "installing" | "ready" | "restarting";

export interface ReleaseUpdateProgress {
  stage: ReleaseUpdateStage;
  message: string;
  targetVersion?: string;
  receivedBytes: number;
  totalBytes: number;
  log: string[];
  error?: string;
  updatedAt: number;
}

const megabyte = 1024 * 1024;

export function idleUpdateProgress(): ReleaseUpdateProgress {
  return { stage: "idle", message: "", receivedBytes: 0, totalBytes: 0, log: [], updatedAt: 0 };
}

/** Maps one status line of `pi-ark update` onto the progress shown in Settings. */
export function applyUpdateLine(progress: ReleaseUpdateProgress, line: string): ReleaseUpdateProgress {
  const next = { ...progress, message: line, log: [...progress.log, line].slice(-40), updatedAt: Date.now() };
  if (line === "Checking the latest Pi-Ark release") return { ...next, stage: "checking" };
  const latest = /^Latest Pi-Ark release: (\S+)$/.exec(line);
  if (latest) return { ...next, stage: "checking", targetVersion: latest[1] };
  if (line.startsWith("Downloading ")) return { ...next, stage: "downloading", receivedBytes: 0, totalBytes: 0 };
  const downloaded = /^Downloaded ([\d.]+) MB(?: of ([\d.]+) MB)?$/.exec(line);
  if (downloaded) {
    return { ...next, stage: "downloading", receivedBytes: Math.round(Number(downloaded[1]) * megabyte), totalBytes: downloaded[2] ? Math.round(Number(downloaded[2]) * megabyte) : progress.totalBytes };
  }
  if (line.startsWith("Verifying ")) return { ...next, stage: "verifying" };
  if (line.startsWith("Installing ")) return { ...next, stage: "installing" };
  const updated = /^Pi-Ark updated to (\S+)$/.exec(line);
  if (updated) return { ...next, stage: "ready", targetVersion: updated[1], message: `Pi-Ark ${updated[1]} is ready to restart` };
  const current = /^Pi-Ark (\S+) is already current$/.exec(line);
  if (current) return { ...next, stage: "ready", targetVersion: current[1], message: `Pi-Ark ${current[1]} is already current` };
  return next;
}

export class PiCoreService {
  private updating = false;
  private restartTimer?: NodeJS.Timeout;
  private progress: ReleaseUpdateProgress = idleUpdateProgress();

  async info(checkLatest = false) {
    const corePath = packageRoot("@earendil-works/pi-coding-agent");
    const coreVersion = (await jsonFile<{ version: string }>(join(corePath, "package.json"))).version;
    const manifest = existsSync(releasePath) ? await jsonFile<ReleaseManifest>(releasePath) : undefined;
    const version = manifest?.version || await currentVersion();
    const installPath = await realpath(projectRoot).catch(() => projectRoot);
    const prefix = process.env.PI_ARK_INSTALL_PREFIX || resolve(installPath, "../..");
    const { readReleaseState } = await import(pathToFileURL(join(projectRoot, "scripts/platform.mjs")).href) as { readReleaseState: (prefix: string) => Promise<{ current?: string; previous?: string }> };
    const previous = (await readReleaseState(prefix)).previous;
    const previousManifestPath = previous ? join(previous, "RELEASE.json") : undefined;
    const cli = releaseCommandPrefix(process.env.PI_ARK_CLI_NAME || "pi-ark", prefix, process.env.PI_ARK_PORTABLE === "1" || process.platform !== "linux", process.env.PI_ARK_NODE_PATH || process.execPath);
    const previousVersion = previousManifestPath && existsSync(previousManifestPath) ? (await jsonFile<ReleaseManifest>(previousManifestPath)).version : undefined;
    const latest = checkLatest ? await latestRelease() : undefined;
    const channel = version.includes("-") ? "development" : "stable";
    return {
      version,
      coreVersion,
      corePath,
      agentDir: piArkAgentDir,
      dataDir: arkHome,
      installPath,
      installedRelease: Boolean(manifest),
      channel,
      latestVersion: latest?.version,
      latestUrl: latest?.url,
      updateAvailable: Boolean(channel === "stable" && latest?.version && latest.version !== version),
      updating: this.updating,
      updateProgress: this.progress,
      previousVersion,
      rollbackAvailable: Boolean(previousVersion),
      commands: {
        update: `${cli} update`,
        rollback: `${cli} rollback`,
        status: `${cli} status`,
        logs: `${cli} logs`,
        restart: `${cli} restart`,
      },
    };
  }

  async update() {
    if (this.updating) throw Object.assign(new Error("Pi-Ark update is already in progress"), { statusCode: 409 });
    if (!existsSync(releasePath)) throw Object.assign(new Error("Pi-Ark updates require an installed release"), { statusCode: 409 });
    this.updating = true;
    this.progress = { ...idleUpdateProgress(), stage: "checking", message: "Checking the latest Pi-Ark release", updatedAt: Date.now() };
    try {
      await this.runUpdateCommand();
      if (this.progress.stage !== "ready") this.progress = { ...this.progress, stage: "ready", message: this.progress.targetVersion ? `Pi-Ark ${this.progress.targetVersion} is ready to restart` : "The new release is ready to restart", updatedAt: Date.now() };
      return { ...(await this.info(false)), restartScheduled: false, updateProgress: this.progress };
    } catch (error) {
      const message = commandMessage(error);
      this.progress = { ...this.progress, error: message, message: "The update failed", updatedAt: Date.now() };
      throw Object.assign(new Error(`Pi-Ark update failed: ${message}`), { statusCode: 500 });
    } finally {
      this.updating = false;
    }
  }

  /** Starts the graceful shutdown that boots the installed release, after the user confirmed the restart. */
  async restartAfterUpdate() {
    if (this.updating) throw Object.assign(new Error("Pi-Ark update is already in progress"), { statusCode: 409 });
    if (this.progress.stage !== "ready" || this.progress.error) throw Object.assign(new Error("No installed update is waiting for a restart"), { statusCode: 409 });
    this.progress = { ...this.progress, stage: "restarting", message: "Restarting Pi-Ark", updatedAt: Date.now() };
    this.scheduleRestart(500);
    return { restartScheduled: true };
  }

  private runUpdateCommand(): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      const child = spawn(process.execPath, [join(projectRoot, "scripts/pi-ark.mjs"), "update", "--no-restart"], { cwd: projectRoot, env: process.env });
      let stderr = "";
      let pending = "";
      const consume = (chunk: string) => {
        pending += chunk;
        let index = pending.indexOf("\n");
        while (index >= 0) {
          const line = pending.slice(0, index).trimEnd();
          pending = pending.slice(index + 1);
          if (line) this.progress = applyUpdateLine(this.progress, line);
          index = pending.indexOf("\n");
        }
      };
      const timeout = setTimeout(() => child.kill("SIGKILL"), 600000);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => consume(chunk));
      child.stderr.on("data", (chunk: string) => { stderr += chunk; consume(chunk); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (pending.trim()) this.progress = applyUpdateLine(this.progress, pending.trimEnd());
        if (code === 0) resolvePromise();
        else reject(new Error(stderr.trim() || `pi-ark update exited with code ${code}`));
      });
    });
  }

  async rollback() {
    if (this.updating) throw Object.assign(new Error("Pi-Ark maintenance is already in progress"), { statusCode: 409 });
    if (!existsSync(releasePath)) throw Object.assign(new Error("Pi-Ark rollback requires an installed release"), { statusCode: 409 });
    this.updating = true;
    try {
      await exec(process.execPath, [join(projectRoot, "scripts/pi-ark.mjs"), "rollback", "--no-restart"], { cwd: projectRoot, timeout: 60000, maxBuffer: 1024 * 1024, env: process.env });
      this.scheduleRestart();
      return { ...(await this.info(false)), restartScheduled: true, restartDelaySeconds: 5 };
    } catch (error) {
      throw Object.assign(new Error(`Pi-Ark rollback failed: ${commandMessage(error)}`), { statusCode: 500 });
    } finally {
      this.updating = false;
    }
  }

  private scheduleRestart(delay = 5000) {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => process.emit("SIGTERM", "SIGTERM"), delay);
    this.restartTimer.unref();
  }
}
