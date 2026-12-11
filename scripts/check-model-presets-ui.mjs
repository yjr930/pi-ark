import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scryptSync } from "node:crypto";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cleanupTmpDirectory } from "./tmp-cleanup.mjs";

const artifact = resolve(process.argv[2] || ".");
try { await access(join(artifact, "apps/server/dist/index.js")); }
catch { throw new Error(`Artifact at ${artifact} does not contain apps/server/dist/index.js`); }
const viewportInput = process.env.PI_ARK_CHECK_VIEWPORT || "1440x1000";
const viewportMatch = /^(\d+)x(\d+)$/.exec(viewportInput.trim());
if (!viewportMatch || Number(viewportMatch[1]) < 1 || Number(viewportMatch[2]) < 1) throw new Error(`Set PI_ARK_CHECK_VIEWPORT to <width>x<height>, received ${viewportInput}`);
const viewport = { width: Number(viewportMatch[1]), height: Number(viewportMatch[2]) };
const screenshotName = (name) => `${name}-${viewport.width}x${viewport.height}.png`;
const directory = await mkdtemp(join(tmpdir(), "pi-ark-model-presets-ui-"));
const home = join(directory, "home");
const workspace = { id: "model-presets-ui", name: "Model presets UI", path: join(directory, "workspace") };
const sessionDir = join(workspace.path, ".pi-ark", "sessions");
const metadataPath = join(workspace.path, ".pi-ark", "sessions-meta.json");
const screenshots = resolve(process.env.PI_ARK_CHECK_SCREENSHOT_DIR || join(import.meta.dirname, "..", ".tmp", "screenshots", "model-presets-ui"));
const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const answer = (text) => ({ role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "openai", model: "fixture", usage, stopReason: "stop", timestamp: Date.now() });
const tier = { id: "inherit", name: "inherit", description: "Use the main Session model.", model: null };
const presets = {
  defaultPresetId: "focused-review",
  presets: [
    { id: "focused-review", name: "Focused review", tiers: [tier] },
    { id: "deep-analysis", name: "Deep analysis", tiers: [tier] },
  ],
};
const targetPreset = presets.presets[1];
let server;
let browser;
let page;
let serverLog = "";
let phase = "fixture setup";
const browserErrors = [];

function rectText(rect) {
  const round = (value) => Math.round(value * 10) / 10;
  const width = rect.width ?? Math.max(0, rect.right - rect.left);
  const height = rect.height ?? Math.max(0, rect.bottom - rect.top);
  return `left=${round(rect.left)} top=${round(rect.top)} width=${round(width)} height=${round(height)}`;
}

try {
  await mkdir(home); await mkdir(sessionDir, { recursive: true }); await mkdir(screenshots, { recursive: true });
  const key = join(home, "key.pem"); const cert = join(home, "cert.pem");
  await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost"], { timeout: 30000 });
  const portServer = createServer(); portServer.listen(0, "127.0.0.1"); await once(portServer, "listening");
  const port = portServer.address().port; await new Promise((done, reject) => portServer.close((error) => error ? reject(error) : done()));
  const salt = "model-presets-ui-fixture";
  await writeFile(join(home, "config.json"), JSON.stringify({ listen: { host: "127.0.0.1", port }, tls: { keyPath: key, certPath: cert }, auth: { username: "check", passwordHash: `scrypt$${salt}$${scryptSync("check-password", salt, 64).toString("hex")}` }, workspaces: [workspace], preferences: { modelPresets: presets } }));

  const session = SessionManager.create(workspace.path, sessionDir);
  session.appendSessionInfo("Preset fixture");
  session.appendMessage({ role: "user", content: "Fixture request for the Model preset panel", timestamp: Date.now() });
  session.appendMessage(answer("Fixture answer for the Model preset panel"));

  server = spawn(process.execPath, [join(artifact, "apps/server/dist/index.js")], { cwd: workspace.path, env: { ...process.env, PI_ARK_HOME: home, PI_ARK_AGENT_DIR: join(home, "pi-agent"), PI_CODING_AGENT_DIR: join(home, "pi-agent"), PI_ARK_MIGRATE_AGENT_DIR: join(home, "pi-agent"), PI_ARK_INSTANCE: "model-presets-check", PI_ARK_BASE_PATH: "/" }, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", (chunk) => { serverLog += chunk; }); server.stderr.on("data", (chunk) => { serverLog += chunk; });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport });
  const base = `https://127.0.0.1:${port}`;
  let healthy = false;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (server.exitCode !== null) throw new Error(serverLog);
    try { healthy = (await context.request.get(`${base}/api/health`, { timeout: 1000 })).ok(); } catch {}
    if (healthy) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(healthy, true, serverLog);

  page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error" && !/401 \(Unauthorized\)/.test(message.text())) browserErrors.push(`console: ${message.text()}`); });
  page.on("response", (response) => { if (response.status() >= 500) browserErrors.push(`HTTP ${response.status()}: ${response.url()}`); });

  phase = "session login";
  await page.goto(`${base}/?page=agent&workspace=${workspace.id}&session=${session.getSessionId()}`);
  await page.getByLabel("Username").fill("check"); await page.getByLabel("Password").fill("check-password");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("heading", { name: "Preset fixture", exact: true }).waitFor();
  await page.locator(".composer textarea").waitFor();

  phase = "Model preset menu";
  await page.getByTitle("Session information").click();
  const panel = page.locator(".session-info-panel");
  await expect(panel).toBeVisible();
  const presetCell = panel.locator(".session-preset-cell");
  const trigger = presetCell.getByRole("button", { name: "Session model preset", exact: true });
  await expect(trigger).toBeEnabled();
  await expect(trigger).toContainText("Global default · Focused review");
  await trigger.click();
  const menu = page.getByRole("listbox", { name: "Session model preset" });
  await expect(menu).toHaveCount(1);
  await expect(menu).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.screenshot({ path: join(screenshots, screenshotName("menu-open")) });

  const geometry = await page.evaluate(() => {
    const trigger = document.querySelector('.session-preset-cell [aria-label="Session model preset"]');
    const menu = document.querySelector('[role="listbox"][aria-label="Session model preset"]');
    if (!trigger || !menu) return { trigger: null, menu: null };
    const box = (element) => { const rect = element.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }; };
    const describe = (element) => {
      if (!element) return "none";
      const tag = element.tagName.toLowerCase();
      const classes = typeof element.className === "string" ? element.className.trim().split(/\s+/).filter(Boolean).join(".") : "";
      return classes ? `${tag}.${classes}` : tag;
    };
    const menuRect = box(menu);
    const triggerRect = box(trigger);
    const placement = { dropUp: Boolean(menu.closest(".ark-select")?.classList.contains("drop-up")), opensAbove: menuRect.bottom <= triggerRect.top, triggerTop: triggerRect.top, menuTop: menuRect.top, menuBottom: menuRect.bottom };
    let visible = { left: menuRect.left, top: menuRect.top, right: menuRect.right, bottom: menuRect.bottom };
    const clippingAncestors = [];
    for (let node = menu.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const clipsX = style.overflowX !== "visible";
      const clipsY = style.overflowY !== "visible";
      if (!clipsX && !clipsY) continue;
      const rect = node.getBoundingClientRect();
      const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0;
      const borderTop = Number.parseFloat(style.borderTopWidth) || 0;
      const clip = { left: rect.left + borderLeft, top: rect.top + borderTop, right: rect.left + borderLeft + node.clientWidth, bottom: rect.top + borderTop + node.clientHeight };
      if (clipsX) { visible.left = Math.max(visible.left, clip.left); visible.right = Math.min(visible.right, clip.right); }
      if (clipsY) { visible.top = Math.max(visible.top, clip.top); visible.bottom = Math.min(visible.bottom, clip.bottom); }
      clippingAncestors.push({ element: describe(node), overflowX: style.overflowX, overflowY: style.overflowY, clip, clientWidth: node.clientWidth, clientHeight: node.clientHeight, scrollWidth: node.scrollWidth, scrollHeight: node.scrollHeight });
    }
    const viewport = { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight };
    visible = { left: Math.max(visible.left, viewport.left), top: Math.max(visible.top, viewport.top), right: Math.min(visible.right, viewport.right), bottom: Math.min(visible.bottom, viewport.bottom) };
    const options = [...menu.querySelectorAll('[role="option"]')].map((option) => {
      const rect = box(option);
      const x = rect.left + rect.width / 2; const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { label: option.textContent.trim(), rect, center: { x, y }, hit: describe(hit), reachable: Boolean(hit && (hit === option || option.contains(hit))) };
    });
    return { placement, trigger: { text: trigger.textContent.trim(), rect: triggerRect }, menu: { ...menuRect, clientHeight: menu.clientHeight, scrollHeight: menu.scrollHeight }, visible: { left: visible.left, top: visible.top, right: visible.right, bottom: visible.bottom, width: Math.max(0, visible.right - visible.left), height: Math.max(0, visible.bottom - visible.top) }, clippingAncestors, options };
  });
  assert.ok(geometry.menu, "The Model preset menu is not rendered");
  assert.ok(geometry.menu.width > 0 && geometry.menu.height > 0, `The Model preset menu has no size: ${JSON.stringify(geometry.menu)}`);
  const clips = geometry.clippingAncestors.map((ancestor) => `${ancestor.element} overflow ${ancestor.overflowX}/${ancestor.overflowY} clip ${rectText(ancestor.clip)} client ${ancestor.clientWidth}x${ancestor.clientHeight} scroll ${ancestor.scrollWidth}x${ancestor.scrollHeight}`).join("; ");
  const optionStates = geometry.options.map((option) => `${option.label} ${rectText(option.rect)} center=(${Math.round(option.center.x)},${Math.round(option.center.y)}) hit=${option.hit} reachable=${option.reachable}`).join("; ");
  assert.ok(
    geometry.visible.width >= geometry.menu.width - 1 && geometry.visible.height >= geometry.menu.height - 1,
    `The Model preset menu is clipped: menu ${rectText(geometry.menu)}, visible ${rectText(geometry.visible)}, clipping ancestors [${clips || "none"}], options [${optionStates}]`,
  );
  const unreachable = geometry.options.filter((option) => !option.reachable);
  assert.deepEqual(unreachable, [], `The Model preset options are not reachable: ${optionStates}`);
  assert.equal(geometry.options.length, 3, "The menu shows the global default option and both fixture presets");

  phase = "Model preset selection";
  const targetOption = menu.getByRole("option", { name: targetPreset.name, exact: true });
  await expect(targetOption).toBeVisible();
  await targetOption.click();
  await expect(menu).toHaveCount(0);
  await expect(trigger).toContainText(targetPreset.name);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await page.screenshot({ path: join(screenshots, screenshotName("selected")) });
  await expect.poll(async () => {
    try { return JSON.parse(await readFile(metadataPath, "utf8")).sessions?.[session.getSessionId()]?.modelPreset; }
    catch { return undefined; }
  }, { timeout: 10000, message: "The selected model preset is stored in sessions-meta.json" }).toBe(targetPreset.id);

  await expect(page.locator(".global-error")).toHaveCount(0);
  assert.deepEqual(browserErrors, []);
  console.log(`model preset UI checks passed against ${artifact}`, { viewport, placement: geometry.placement, targetPreset: targetPreset.id, screenshots });
} catch (error) {
  console.error(`Model preset UI phase: ${phase}`);
  console.error(`Artifact: ${artifact}`);
  console.error(`Viewport: ${viewport.width}x${viewport.height}`);
  if (browserErrors.length) console.error(browserErrors.join("\n"));
  const errors = serverLog.split("\n").filter((line) => /"level":(?:50|60)/.test(line)); if (errors.length) console.error(errors.slice(-10).join("\n"));
  if (page) await page.screenshot({ path: join(screenshots, screenshotName("failure")) }).catch(() => undefined);
  throw error;
} finally {
  await browser?.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill("SIGTERM"); const timer = setTimeout(() => server.kill("SIGKILL"), 5000); await exited; clearTimeout(timer); }
  await cleanupTmpDirectory(directory);
}
