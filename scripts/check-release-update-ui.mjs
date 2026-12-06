import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { scryptSync } from "node:crypto";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import { cleanupTmpDirectory } from "./tmp-cleanup.mjs";

const artifact = resolve(process.argv[2] || ".");
const directory = await mkdtemp(join(process.env.TMPDIR || "/tmp", "pi-ark-release-ui-"));
const home = join(directory, "home");
const workspace = { id: "release-ui", name: "Release UI", path: join(directory, "workspace") };
const screenshots = resolve(".tmp/screenshots/release-update");
await mkdir(screenshots, { recursive: true });
const megabytes = 1024 * 1024;
const releaseInfo = (progress) => ({
  version: "0.1.17", coreVersion: "0.1.17", corePath: "/opt/pi-ark/releases/0.1.17/apps/server", agentDir: join(home, "pi-agent"), dataDir: home,
  installPath: "/opt/pi-ark/releases/0.1.17", installedRelease: true, channel: "stable", latestVersion: "0.1.18", latestUrl: "https://github.com/yjr930/pi-ark/releases/tag/v0.1.18",
  updateAvailable: true, updating: false, updateProgress: progress, rollbackAvailable: false,
  commands: { update: "pi-ark update", rollback: "pi-ark rollback", status: "pi-ark status", logs: "pi-ark logs", restart: "pi-ark restart" },
});
const mock = { mode: "fail", progress: undefined, restartCalls: 0, restartResolve: undefined };
const restartCalled = new Promise((resolvePromise) => { mock.restartResolve = resolvePromise; });
let server;
let browser;
let log = "";
try {
  await mkdir(home, { recursive: true });
  await mkdir(workspace.path, { recursive: true });
  const key = join(home, "key.pem"); const cert = join(home, "cert.pem");
  await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost"], { timeout: 30000 });
  const portServer = createServer(); portServer.listen(0, "127.0.0.1"); await once(portServer, "listening");
  const port = portServer.address().port; await new Promise((done, reject) => portServer.close((error) => error ? reject(error) : done()));
  const salt = "release-ui-fixture";
  await writeFile(join(home, "config.json"), JSON.stringify({ listen: { host: "127.0.0.1", port }, tls: { keyPath: key, certPath: cert }, auth: { username: "check", passwordHash: `scrypt$${salt}$${scryptSync("check-password", salt, 64).toString("hex")}` }, workspaces: [workspace] }));
  server = spawn(process.execPath, [join(artifact, "apps/server/dist/index.js")], { cwd: workspace.path, env: { ...process.env, PI_ARK_HOME: home, PI_ARK_AGENT_DIR: join(home, "pi-agent"), PI_CODING_AGENT_DIR: join(home, "pi-agent"), PI_ARK_INSTANCE: "release-check", PI_ARK_BASE_PATH: "/" }, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", (chunk) => { log += chunk; }); server.stderr.on("data", (chunk) => { log += chunk; });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 960 } });
  const base = `https://127.0.0.1:${port}`;
  let healthy = false;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (server.exitCode !== null) throw new Error(log);
    try { healthy = (await context.request.get(`${base}/api/health`, { timeout: 1000 })).ok(); } catch {}
    if (healthy) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(healthy, true, log);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}/`);
  await page.getByLabel("Username").fill("check");
  await page.getByLabel("Password").fill("check-password");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByText("Workspaces", { exact: true }).waitFor();
  await page.route(/\/api\/settings\/release\/restart$/, async (route) => {
    mock.restartCalls += 1;
    mock.restartResolve?.();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ restartScheduled: true }) });
  });
  await page.route(/\/api\/settings\/release\/update$/, async (route) => {
    const running = mock.mode === "ok";
    const timeline = running
      ? [[0, { stage: "checking", message: "Checking the latest Pi-Ark release", receivedBytes: 0, totalBytes: 0 }], [700, { stage: "downloading", message: "Downloaded 13.7 MB of 45.6 MB", targetVersion: "0.1.18", receivedBytes: 13.7 * megabytes, totalBytes: 45.6 * megabytes }], [1500, { stage: "downloading", message: "Downloaded 27.4 MB of 45.6 MB", targetVersion: "0.1.18", receivedBytes: 27.4 * megabytes, totalBytes: 45.6 * megabytes }], [2300, { stage: "verifying", message: "Verifying Pi-Ark 0.1.18", targetVersion: "0.1.18", receivedBytes: 45.6 * megabytes, totalBytes: 45.6 * megabytes }], [2900, { stage: "installing", message: "Installing Pi-Ark 0.1.18", targetVersion: "0.1.18", receivedBytes: 45.6 * megabytes, totalBytes: 45.6 * megabytes }], [3500, { stage: "ready", message: "Pi-Ark 0.1.18 is ready to restart", targetVersion: "0.1.18", receivedBytes: 45.6 * megabytes, totalBytes: 45.6 * megabytes }]]
      : [[0, { stage: "downloading", message: "Downloaded 4.2 MB of 45.6 MB", targetVersion: "0.1.18", receivedBytes: 4.2 * megabytes, totalBytes: 45.6 * megabytes }], [400, { stage: "downloading", message: "The update failed", targetVersion: "0.1.18", receivedBytes: 4.2 * megabytes, totalBytes: 45.6 * megabytes, error: "Release download returned HTTP 404" }]];
    for (const [delay, progress] of timeline) setTimeout(() => { mock.progress = { log: [], updatedAt: Date.now(), ...progress }; }, delay);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, timeline.at(-1)[0]));
    if (!running) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Pi-Ark update failed: Release download returned HTTP 404" }) });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(releaseInfo(mock.progress)) });
  });
  await page.route(/\/api\/settings\/release(\?.*)?$/, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(releaseInfo(mock.progress)) });
  });
  await page.route("**/api/health", (route) => route.abort());

  await page.locator(".sidebar-navigation").getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Maintenance", exact: true }).click();
  const updateButton = page.getByRole("button", { name: "Update to 0.1.18", exact: true });
  await expect(updateButton).toBeVisible();

  await updateButton.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Update Pi-Ark?", exact: true })).toBeVisible();
  const chrome = await dialog.evaluate((card) => { const style = getComputedStyle(card); const title = card.querySelector("h2"); return { padding: style.padding, gap: style.gap, radius: Number.parseFloat(style.borderRadius), titleSize: title ? Number.parseFloat(getComputedStyle(title).fontSize) : 0, buttonHeights: [...card.querySelectorAll(".dialog-actions > button")].map((button) => button.getBoundingClientRect().height) }; });
  assert.equal(chrome.padding, "16px");
  assert.equal(chrome.gap, "14px");
  assert.equal(chrome.radius, 12);
  assert.equal(chrome.titleSize, 14);
  assert.ok(chrome.buttonHeights.length >= 2 && chrome.buttonHeights.every((height) => Math.abs(height - 34) <= 0.5));
  await dialog.getByRole("button", { name: "Update Pi-Ark", exact: true }).click();
  await expect(dialog.getByText("Update failed", { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(dialog.getByText("Release download returned HTTP 404", { exact: true })).toBeVisible();
  await expect(dialog.locator(".release-update-step.failed")).toHaveCount(1);
  await page.screenshot({ path: join(screenshots, "update-failed.png") });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  mock.mode = "ok";
  mock.progress = undefined;
  await updateButton.click();
  await expect(dialog.getByRole("heading", { name: "Update Pi-Ark?", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Update Pi-Ark", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Updating Pi-Ark…", exact: true })).toBeVisible();
  await expect(dialog.getByText("Download the release", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/· \d+%/)).toBeVisible({ timeout: 10000 });
  await expect(dialog.locator(".release-update-meter > i")).toBeVisible();
  await page.screenshot({ path: join(screenshots, "update-downloading.png") });
  await expect(dialog.getByRole("heading", { name: "Update ready", exact: true })).toBeVisible({ timeout: 20000 });
  await expect(dialog.getByText("The service restarts 5 seconds after you click Restart now.", { exact: false })).toBeVisible();
  await expect(dialog.locator(".release-update-step.done")).toHaveCount(4);
  await page.screenshot({ path: join(screenshots, "update-ready.png") });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const restartToUpdate = page.getByRole("button", { name: "Restart to update", exact: true });
  await expect(restartToUpdate).toBeVisible();
  await restartToUpdate.click();
  await expect(dialog.getByRole("heading", { name: "Update ready", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Restart now", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Restarting in 5 seconds", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Restarting in 4 seconds", exact: true })).toBeVisible({ timeout: 4000 });
  assert.equal(mock.restartCalls, 0, "the restart request waits for the countdown");
  await page.evaluate(() => { window.__releaseUpdateMarker = "kept"; });
  await restartCalled;
  assert.equal(mock.restartCalls, 1);
  await expect(dialog.getByRole("button", { name: "Restarting Pi-Ark", exact: true })).toBeVisible({ timeout: 5000 });
  await page.screenshot({ path: join(screenshots, "update-restarting.png") });
  assert.equal(await page.evaluate(() => window.__releaseUpdateMarker), "kept", "the page does not reload before the service answers");
  console.log("release update UI checks passed", { screenshots });
} finally {
  await browser?.close().catch(() => undefined);
  server?.kill("SIGTERM");
  await new Promise((done) => setTimeout(done, 500));
  if (server && server.exitCode === null) server.kill("SIGKILL");
  await cleanupTmpDirectory(directory);
}
