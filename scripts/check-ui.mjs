import assert from "node:assert/strict";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cleanupTmpDirectory } from "./tmp-cleanup.mjs";

const baseURL = process.env.PI_ARK_CHECK_URL;
const username = process.env.PI_ARK_CHECK_USERNAME || "check";
const password = process.env.PI_ARK_CHECK_PASSWORD || "check-password";
const workspacePath = process.env.PI_ARK_CHECK_WORKSPACE;
const baseOrigin = baseURL ? new URL(baseURL).origin : "";
if (!baseURL || !workspacePath) throw new Error("Set PI_ARK_CHECK_URL and PI_ARK_CHECK_WORKSPACE");
const screenshots = process.env.PI_ARK_CHECK_SCREENSHOT_DIR || join(import.meta.dirname, "..", ".tmp", "screenshots", "ui");
await mkdir(screenshots, { recursive: true });
const filesFixtureName = "pi-ark-ui-test-files";
const filesFixtureDirectory = join(workspacePath, filesFixtureName);
const readableFileFixturePath = join(workspacePath, "pi-ark-ui-test-readable.txt");
await cleanupTmpDirectory(filesFixtureDirectory);
await mkdir(filesFixtureDirectory, { recursive: true });
await writeFile(readableFileFixturePath, "Browser-readable workspace fixture.\n");
await writeFile(join(filesFixtureDirectory, "preview.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
await writeFile(join(filesFixtureDirectory, "oversized.bin"), Buffer.alloc(2 * 1024 * 1024, 1));
await writeFile(join(filesFixtureDirectory, "报告 (final).txt"), "Unicode download fixture.\n");
const sessionFixtureDirectory = join(workspacePath, ".pi-ark", "sessions");
await mkdir(sessionFixtureDirectory, { recursive: true });
const legacySessionSource = process.env.PI_ARK_CHECK_LEGACY_SESSION;
let legacySessionId;
if (legacySessionSource) {
  const source = await readFile(legacySessionSource, "utf8");
  const lines = source.trimEnd().split("\n");
  const header = JSON.parse(lines[0]);
  header.cwd = workspacePath;
  delete header.parentSession;
  lines[0] = JSON.stringify(header);
  legacySessionId = header.id;
  await writeFile(join(sessionFixtureDirectory, legacySessionSource.split("/").at(-1)), `${lines.join("\n")}\n`);
}
const sessionFixture = SessionManager.create(workspacePath, sessionFixtureDirectory);
sessionFixture.appendSessionInfo("Browser UI fixture");
sessionFixture.appendMessage({ role: "user", content: [{ type: "text", text: "Browser folding check" }], timestamp: Date.now() - 4000 });
sessionFixture.appendMessage({ role: "assistant", content: [{ type: "text", text: "Checking the browser fixture" }, { type: "thinking", thinking: "Browser fixture reasoning" }, { type: "toolCall", id: "browser-read-call", name: "read", arguments: { path: "README.md" } }], api: "openai-responses", provider: "openai-codex", model: "gpt-5.6-sol", usage: { input: 120, output: 30, cacheRead: 10, cacheWrite: 0, totalTokens: 160, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: Date.now() - 3000 });
sessionFixture.appendMessage({ role: "toolResult", toolCallId: "browser-read-call", toolName: "read", content: [{ type: "text", text: "Browser fixture tool result" }], isError: false, timestamp: Date.now() - 2000 });
sessionFixture.appendMessage({ role: "assistant", content: [{ type: "text", text: "Final browser answer" }], api: "openai-responses", provider: "openai-codex", model: "gpt-5.6-sol", usage: { input: 180, output: 45, cacheRead: 20, cacheWrite: 0, totalTokens: 245, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() - 1000 });
const sessionFixturePath = sessionFixture.getSessionFile();
if (!sessionFixturePath) throw new Error("Cannot create browser Session fixture");
const compactedSessionFixture = SessionManager.create(workspacePath, sessionFixtureDirectory);
compactedSessionFixture.appendSessionInfo("Compacted history fixture");
for (let index = 0; index < 60; index += 1) {
  compactedSessionFixture.appendMessage({ role: "user", content: `Old history question ${index + 1}`, timestamp: Date.now() - (130 - index * 2) * 1000 });
  compactedSessionFixture.appendMessage({ role: "assistant", content: [{ type: "text", text: `Old history answer ${index + 1}` }], api: "openai-responses", provider: "openai-codex", model: "gpt-5.6-sol", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() - (129 - index * 2) * 1000 });
}
compactedSessionFixture.appendCompaction("## Compact summary\n\nOlder compacted context remains available.", null, 120000, { readFiles: ["README.md"] });
compactedSessionFixture.appendMessage({ role: "user", content: "Question after compact", timestamp: Date.now() - 2000 });
compactedSessionFixture.appendMessage({ role: "assistant", content: [{ type: "text", text: "Answer after compact" }], api: "openai-responses", provider: "openai-codex", model: "gpt-5.6-sol", usage: { input: 20, output: 8, cacheRead: 0, cacheWrite: 0, totalTokens: 28, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() - 1000 });
const compactedSessionFixturePath = compactedSessionFixture.getSessionFile();
if (!compactedSessionFixturePath) throw new Error("Cannot create compacted browser Session fixture");
const failedSessionFixture = SessionManager.create(workspacePath, sessionFixtureDirectory);
failedSessionFixture.appendSessionInfo("Failed model fixture");
failedSessionFixture.appendMessage({ role: "user", content: "First failing run", timestamp: Date.now() - 7000 });
failedSessionFixture.appendMessage({ role: "assistant", content: [{ type: "toolCall", id: "failed-read-call", name: "read", arguments: { path: "README.md" } }], api: "openai-responses", provider: "openai-codex", model: "gpt-5.6-sol", usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: Date.now() - 6000 });
failedSessionFixture.appendMessage({ role: "toolResult", toolCallId: "failed-read-call", toolName: "read", content: [{ type: "text", text: "Failed fixture tool result" }], isError: false, timestamp: Date.now() - 5000 });
failedSessionFixture.appendMessage({ role: "assistant", content: [], api: "openai-responses", provider: "openai-codex", model: "gpt-5.6-sol", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "error", errorMessage: "Connection error: fetch failed", timestamp: Date.now() - 4000 });
failedSessionFixture.appendMessage({ role: "user", content: "继续", timestamp: Date.now() - 3000 });
failedSessionFixture.appendMessage({ role: "assistant", content: [], api: "openai-responses", provider: "openai-codex", model: "gpt-5.6-sol", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "error", errorMessage: "Provider authentication failed: 401", timestamp: Date.now() - 2000 });
const failedSessionFixturePath = failedSessionFixture.getSessionFile();
if (!failedSessionFixturePath) throw new Error("Cannot create failed browser Session fixture");
const loadingSessionFixture = SessionManager.create(workspacePath, sessionFixtureDirectory);
loadingSessionFixture.appendSessionInfo("Uncached loading fixture");
loadingSessionFixture.appendMessage({ role: "user", content: "Loading fixture question", timestamp: Date.now() - 2000 });
loadingSessionFixture.appendMessage({ role: "assistant", content: [{ type: "text", text: "Loading fixture answer" }], api: "openai-responses", provider: "openai-codex", model: "gpt-5.6-sol", usage: { input: 10, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 13, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() - 1000 });
const loadingSessionFixturePath = loadingSessionFixture.getSessionFile();
if (!loadingSessionFixturePath) throw new Error("Cannot create uncached loading browser Session fixture");

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ignoreHTTPSErrors: true });
const page = await context.newPage();
let mockedSubscriptionFlow = null;
let mockedSessionStatuses = [];
let mockedModelPreferences = {
  models: [
    { provider: "openai-codex", providerName: "OpenAI Codex (legacy)", id: "gpt-5.6-sol", name: "GPT-5.6 Sol", reasoning: true, contextWindow: 200000, thinkingLevels: ["low", "medium", "high"], enabled: true },
    { provider: "openai-codex", providerName: "OpenAI Codex (legacy)", id: "gpt-6-sol", name: "GPT-6 Sol", reasoning: true, contextWindow: 200000, thinkingLevels: ["low", "medium", "high", "xhigh"], enabled: true },
    { provider: "openai", providerName: "OpenAI", id: "chat-latest", name: "ChatGPT latest", reasoning: false, contextWindow: 128000, thinkingLevels: ["off"], enabled: false },
  ],
  defaultProvider: "openai-codex",
  defaultModel: "gpt-5.6-sol",
  thinkingLevel: "high",
};
function fixtureMessageId(index) { return `m${index.toString(36).padStart(6, "0")}`; }
function withFixtureMessageIds(messages, start = 0) { return messages.map((message, index) => ({ ...message, messageId: fixtureMessageId(start + index) })); }

async function assertSessionInfoActions(panel) {
  const layout = await panel.evaluate((element) => {
    const panelBounds = element.getBoundingClientRect();
    const button = element.querySelector(".session-info-actions > button");
    const widthControl = element.querySelector(".chat-width-control");
    const text = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    const range = document.createRange(); range.selectNodeContents(text);
    const textLines = [...new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)))];
    return { textLines, whiteSpace: getComputedStyle(button).whiteSpace, panelLeft: panelBounds.left, panelRight: panelBounds.right, viewport: innerWidth, controls: [button, widthControl].map((control) => { const bounds = control.getBoundingClientRect(); return { left: bounds.left, right: bounds.right, top: bounds.top, width: control.clientWidth, contentWidth: control.scrollWidth }; }) };
  });
  assert.equal(layout.whiteSpace, "nowrap");
  assert.equal(layout.textLines.length, 1);
  assert.ok(layout.panelLeft >= 0 && layout.panelRight <= layout.viewport);
  for (const control of layout.controls) {
    assert.ok(control.left > layout.panelLeft && control.right < layout.panelRight);
    assert.ok(control.contentWidth <= control.width + 1);
  }
  if (layout.viewport > 760) assert.ok(Math.abs(layout.controls[0].top - layout.controls[1].top) <= 1);
}

async function assertDialogChrome(dialog, { input = false } = {}) {
  const metrics = await dialog.evaluate((card) => { const style = getComputedStyle(card); const title = card.querySelector("h2"); const buttons = [...card.querySelectorAll(".dialog-actions > button")]; return { padding: style.padding, gap: style.gap, radius: Number.parseFloat(style.borderRadius), titleSize: title ? Number.parseFloat(getComputedStyle(title).fontSize) : 0, buttonHeights: buttons.map((button) => button.getBoundingClientRect().height) }; });
  assert.equal(metrics.padding, "16px");
  assert.equal(metrics.gap, "14px");
  assert.equal(metrics.radius, 12);
  assert.equal(metrics.titleSize, 14);
  assert.ok(metrics.buttonHeights.length >= 2 && metrics.buttonHeights.every((height) => Math.abs(height - 34) <= 0.5));
  if (input) assert.equal((await dialog.locator("input").first().boundingBox()).height, 36);
}

await page.route("**/api/workspaces/*/session-statuses", async (route) => {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ statuses: mockedSessionStatuses.map((status) => ({ runtimeId: "browser-fixture-runtime", ...status })) }) });
});
await page.route("**/api/settings/release?latest=true", async (route) => {
  const response = await route.fetch();
  const info = await response.json();
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...info, installedRelease: true, channel: "stable", latestVersion: "99.0.0", updateAvailable: true }) });
});
await page.route("**/api/settings/model-preferences", async (route) => {
  if (route.request().method() === "PUT") {
    const input = route.request().postDataJSON();
    const enabled = new Set(input.enabledModels);
    mockedModelPreferences = { ...mockedModelPreferences, models: mockedModelPreferences.models.map((model) => ({ ...model, enabled: enabled.has(`${model.provider}/${model.id}`) })), defaultProvider: input.defaultProvider, defaultModel: input.defaultModel, thinkingLevel: input.thinkingLevel };
  }
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockedModelPreferences) });
});
await page.route("**/api/settings/models/refresh", async (route) => {
  const added = ["openai/gpt-9-browser"];
  mockedModelPreferences = { ...mockedModelPreferences, models: [...mockedModelPreferences.models, { provider: "openai", providerName: "OpenAI", id: "gpt-9-browser", name: "GPT-9 Browser", reasoning: true, contextWindow: 400000, thinkingLevels: ["low", "medium", "high"], enabled: false }] };
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ preferences: mockedModelPreferences, added, errors: [] }) });
});
await page.route("**/api/settings/session-models", async (route) => {
  const models = mockedModelPreferences.models.filter((model) => model.enabled).map(({ providerName: _providerName, enabled: _enabled, ...model }) => model);
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ models }) });
});
await page.route("**/api/settings/subscription-logins**", async (route) => {
  const request = route.request();
  const pathname = new URL(request.url()).pathname;
  if (request.method() === "POST" && pathname.endsWith("/subscription-logins")) {
    mockedSubscriptionFlow = { id: "browser-subscription", providerId: "openai-codex", status: "pending", events: [{ id: 1, type: "auth_url", url: "https://example.com/oauth", instructions: "Open the subscription sign-in page." }, { id: 2, type: "device_code", userCode: "OPENAI-CODE", verificationUri: "https://example.com/device" }], prompt: { id: "manual-code", type: "manual_code", message: "Paste the authorization code" } };
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(mockedSubscriptionFlow) });
  }
  if (request.method() === "POST" && pathname.endsWith("/answer")) {
    mockedSubscriptionFlow = { ...mockedSubscriptionFlow, status: "success", prompt: undefined };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockedSubscriptionFlow) });
  }
  if (request.method() === "DELETE") return route.fulfill({ status: 204, body: "" });
  return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockedSubscriptionFlow) });
});
try {
  await page.goto(baseURL);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText("Workspaces", { exact: true }).waitFor();
  if (legacySessionId) {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseOrigin });
    await page.waitForFunction(() => Boolean(new URL(window.location.href).searchParams.get("workspace")));
    const workspaceId = new URL(page.url()).searchParams.get("workspace");
    assert.ok(workspaceId);
    const legacyLink = `pi-ark://workspace/${encodeURIComponent(workspaceId)}/session/${encodeURIComponent(legacySessionId)}/message/2294`;
    await page.getByTitle("Open Pi-Ark session link").click();
    const linkDialog = page.getByRole("dialog", { name: "Open session link" });
    await linkDialog.getByLabel("Pi-Ark session link").fill(legacyLink);
    await linkDialog.getByRole("button", { name: "Open session" }).click();
    const legacyTarget = page.locator(".feed-source-message.permalink-target").filter({ hasText: "用户可见的递增 Message number" });
    await legacyTarget.waitFor({ timeout: 10000 });
    const resolvedLegacyMessageId = await legacyTarget.getAttribute("data-message-id");
    assert.match(resolvedLegacyMessageId, /^m[0-9a-z]{6}$/);
    await legacyTarget.getByRole("button", { name: `Show information for AI message ${resolvedLegacyMessageId}` }).click();
    await legacyTarget.getByRole("button", { name: `Copy internal link for message ${resolvedLegacyMessageId}` }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `pi-ark://workspace/${encodeURIComponent(workspaceId)}/session/${encodeURIComponent(legacySessionId)}/message/${resolvedLegacyMessageId}`);
  }
  const compactedSessionRow = page.locator(".session-list-item").filter({ hasText: "Compacted history fixture" });
  await compactedSessionRow.waitFor();
  await compactedSessionRow.locator(".session-open").click();
  await page.locator(".composer").waitFor();
  const historyPageButton = page.getByRole("button", { name: "Show earlier messages" });
  await historyPageButton.waitFor();
  assert.equal(await page.getByText("Old history question 1", { exact: true }).count(), 0);
  const earlierPermalinkUrl = new URL(page.url());
  earlierPermalinkUrl.searchParams.set("message", "1");
  const earlierPermalinkPage = await page.context().newPage();
  await earlierPermalinkPage.goto(earlierPermalinkUrl.toString());
  await earlierPermalinkPage.locator(".feed-source-message.permalink-target").filter({ hasText: "Old history question 1" }).waitFor();
  await earlierPermalinkPage.close();
  const compactMessage = page.locator('.feed-source-message[data-message-role="compactionSummary"]');
  await compactMessage.waitFor();
  const compactDetails = compactMessage.locator(".feed-tool-details");
  assert.match(await compactDetails.locator(":scope > summary").textContent(), /Compact.*Before 120000.*After.*System prompt.*Summary.*Retained.*Saved/);
  assert.match(await compactDetails.getAttribute("class"), /status-saved/);
  assert.equal(await compactDetails.locator(".feed-tool-status").evaluate((element) => { const probe = document.createElement("span"); probe.style.color = "var(--saved)"; document.body.append(probe); const expected = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(element).color === expected; }), true);
  assert.equal(await compactDetails.getAttribute("open"), null);
  assert.equal(await page.getByText("Older compacted context remains available.", { exact: true }).isVisible(), false);
  await compactDetails.locator(":scope > summary").click();
  assert.match(await compactDetails.locator(".feed-source-links").textContent(), /^\s*Message\s*$/);
  await page.getByText("Older compacted context remains available.", { exact: true }).waitFor();
  await historyPageButton.click();
  await page.getByText("Old history question 1", { exact: true }).waitFor();
  assert.equal(await historyPageButton.count(), 0);

  const failedSessionRow = page.locator(".session-list-item").filter({ hasText: "Failed model fixture" });
  await failedSessionRow.waitFor();
  let failedSocketRoute;
  await page.routeWebSocket(new RegExp(`/ws/agent/[^/]+/${failedSessionFixture.getSessionId()}(?:\\?|$)`), (webSocket) => {
    failedSocketRoute = webSocket;
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => server.send(message));
    server.onMessage((message) => webSocket.send(message));
  });
  await failedSessionRow.locator(".session-open").click();
  const failedInterruptedWarning = page.locator(".turn-warning").filter({ hasText: "Response interrupted" });
  await failedInterruptedWarning.waitFor();
  assert.equal(await failedInterruptedWarning.locator(".turn-warning-copy span").textContent(), "Connection error: fetch failed");
  const failedAssistantError = page.locator(".feed-assistant-error").filter({ hasText: "Provider authentication failed: 401" });
  await failedAssistantError.waitFor();
  const failedAssistantErrorBox = await failedAssistantError.boundingBox();
  assert.ok(failedAssistantErrorBox && failedAssistantErrorBox.height > 20);
  const failedTurn = page.locator(".ai-feed-segment").filter({ has: failedAssistantError });
  assert.equal(await failedTurn.locator(".ai-turn-header").count(), 1);
  assert.equal(await failedAssistantError.locator("span").textContent(), "Provider authentication failed: 401");
  assert.ok(failedSocketRoute, "Failed Session must be connected before the retry check");
  failedSocketRoute.send(JSON.stringify({ type: "agent-event", event: { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 500, errorMessage: "Reconnecting to provider" } }));
  const retryingWarning = page.locator(".turn-warning.retrying");
  await retryingWarning.waitFor({ timeout: 3000 });
  assert.equal(await retryingWarning.locator(".turn-warning-copy strong").textContent(), "Retrying after error (attempt 1 of 3)");
  assert.equal(await retryingWarning.locator(".turn-warning-copy span").textContent(), "Reconnecting to provider");
  failedSocketRoute.send(JSON.stringify({ type: "agent-event", event: { type: "auto_retry_end", success: true, attempt: 1 } }));
  failedSocketRoute.send(JSON.stringify({ type: "agent-event", event: { type: "agent_settled", aborted: false } }));
  await retryingWarning.waitFor({ state: "detached", timeout: 3000 });
  await page.locator(".chat-header .status-dot").filter({ hasText: "Ready" }).waitFor({ timeout: 3000 });
  await page.screenshot({ path: join(screenshots, "chat-error-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".mobile-bar").waitFor();
  const mobileSidebarClose = page.getByRole("button", { name: "Close sidebar" });
  if (await mobileSidebarClose.count()) await mobileSidebarClose.click({ position: { x: 380, y: 400 } });
  assert.equal(await page.locator(".sidebar-scrim").count(), 0);
  await page.waitForTimeout(300);
  await page.locator(".chat-header .status-dot").filter({ hasText: "Ready" }).waitFor();
  const failedMobileBox = await failedAssistantError.boundingBox();
  assert.ok(failedMobileBox && failedMobileBox.x >= 0 && failedMobileBox.x + failedMobileBox.width <= 390.5);
  await page.screenshot({ path: join(screenshots, "chat-error-390.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });

  const fixtureSessionRow = page.locator(".session-list-item").filter({ hasText: "Browser UI fixture" });
  await fixtureSessionRow.waitFor();
  mockedSessionStatuses = [{ id: sessionFixture.getSessionId(), state: "running", statusRevision: 1, updateRevision: 0 }];
  await fixtureSessionRow.getByRole("status", { name: "Session is running" }).waitFor({ timeout: 3000 });
  const workingBadge = page.locator(".workspace-list-item .workspace-working-count").first();
  await workingBadge.waitFor();
  assert.equal((await workingBadge.textContent()).trim(), "\u2460");
  assert.match(await workingBadge.getAttribute("aria-label"), /^1 working session in .+$/);
  assert.equal(await page.locator(".sessions-section .sidebar-section-header .workspace-working-count, .sessions-working-count").count(), 0);
  const workingBadgeStyle = await workingBadge.evaluate((element) => { const style = getComputedStyle(element); return { background: style.backgroundColor, border: style.borderStyle, color: style.color }; });
  assert.equal(workingBadgeStyle.background, "rgba(0, 0, 0, 0)");
  assert.equal(workingBadgeStyle.border, "none");
  assert.notEqual(workingBadgeStyle.color, await page.locator(".workspace-list-item .sidebar-item-copy strong").first().evaluate((element) => getComputedStyle(element).color));
  mockedSessionStatuses = [{ id: sessionFixture.getSessionId(), state: "running", statusRevision: 1, updateRevision: 0 }, { id: "session-fixture-second", state: "running", statusRevision: 1, updateRevision: 0 }];
  await page.waitForFunction(() => document.querySelector(".workspace-list-item .workspace-working-count")?.textContent === "\u2461");
  assert.match(await workingBadge.getAttribute("aria-label"), /^2 working sessions in .+$/);
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Appearance", exact: true }).click();
  const workingCountSwitch = page.getByRole("switch", { name: "Working session count", exact: true });
  assert.equal(await workingCountSwitch.getAttribute("aria-checked"), "true");
  await workingCountSwitch.click();
  await page.waitForFunction(() => !document.querySelector(".workspace-working-count"));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-ark-appearance")).showWorkingCount), false);
  await workingCountSwitch.click();
  await page.waitForFunction(() => document.querySelector(".workspace-working-count")?.textContent === "\u2461");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-ark-appearance")).showWorkingCount), true);
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Agent", exact: true }).click();
  const runningStateMetrics = await fixtureSessionRow.locator(".session-state.running").evaluate((element) => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height, animation: getComputedStyle(element.querySelector("svg")).animationName, color: getComputedStyle(element).color }));
  assert.deepEqual({ width: runningStateMetrics.width, height: runningStateMetrics.height }, { width: 18, height: 18 });
  assert.notEqual(runningStateMetrics.animation, "none");
  mockedSessionStatuses = [{ id: sessionFixture.getSessionId(), state: "ready", statusRevision: 2, updateRevision: 1 }, { id: "session-fixture-second", state: "ready", statusRevision: 2, updateRevision: 1 }];
  await fixtureSessionRow.getByRole("status", { name: "Session has new output" }).waitFor({ timeout: 3000 });
  await workingBadge.waitFor({ state: "detached" });
  assert.notEqual(await fixtureSessionRow.locator(".session-state.unread i").evaluate((element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)");
  mockedSessionStatuses = [{ id: sessionFixture.getSessionId(), state: "running", statusRevision: 3, updateRevision: 1 }];
  await fixtureSessionRow.getByRole("status", { name: "Session is running" }).waitFor({ timeout: 3000 });
  assert.equal(await fixtureSessionRow.locator(".session-state.unread").count(), 0);
  mockedSessionStatuses = [{ id: sessionFixture.getSessionId(), state: "error", statusRevision: 4, updateRevision: 2, errorMessage: "Unviewed fixture error" }];
  await fixtureSessionRow.getByRole("status", { name: "Session has an error" }).waitFor({ timeout: 3000 });
  assert.equal(await fixtureSessionRow.locator(".session-state.unread").count(), 0);
  mockedSessionStatuses = [{ id: sessionFixture.getSessionId(), state: "ready", statusRevision: 5, updateRevision: 2 }];
  await fixtureSessionRow.getByRole("status", { name: "Session has new output" }).waitFor({ timeout: 3000 });
  await fixtureSessionRow.locator(".session-open").click();
  await page.locator(".composer").waitFor();
  await fixtureSessionRow.getByRole("status", { name: "Session has new output" }).waitFor({ state: "detached" });
  mockedSessionStatuses = [{ id: compactedSessionFixture.getSessionId(), state: "error", statusRevision: 1, updateRevision: 1, errorMessage: "Fixture agent error" }, { id: sessionFixture.getSessionId(), state: "ready", statusRevision: 5, updateRevision: 2 }];
  await compactedSessionRow.getByRole("status", { name: "Session has an error" }).waitFor({ timeout: 3000 });
  assert.equal(await compactedSessionRow.locator(".session-state.error").getAttribute("title"), "Fixture agent error");

  const delayedSessionIds = [sessionFixture.getSessionId(), compactedSessionFixture.getSessionId()];
  let reloadPrompts = null;
  await page.routeWebSocket(/\/ws\/agent\//, (webSocket) => {
    const delayInitialSnapshot = delayedSessionIds.some((id) => new URL(webSocket.url()).pathname.endsWith(`/${id}`));
    let initialSnapshot = true;
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => {
      // Record a misrouted reload without invoking a model.
      if (reloadPrompts && JSON.parse(String(message)).type === "prompt") { reloadPrompts.push(String(message)); return; }
      server.send(message);
    });
    server.onMessage((message) => {
      let isSnapshot = false;
      try { isSnapshot = JSON.parse(String(message)).type === "snapshot"; } catch { /* forward non-JSON messages */ }
      if (delayInitialSnapshot && initialSnapshot && isSnapshot) { initialSnapshot = false; setTimeout(() => webSocket.send(message), 1200); }
      else webSocket.send(message);
    });
  });
  await compactedSessionRow.locator(".session-open").click();
  await page.getByText("Answer after compact", { exact: true }).waitFor({ timeout: 5000 });
  await page.locator(".status-dot").filter({ hasText: "Refreshing conversation" }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator(".session-loading").count(), 0);
  await page.locator(".chat-header .status-dot").filter({ hasText: "Error" }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator(".chat-header .status-dot").getAttribute("title"), "Fixture agent error");
  assert.equal(await page.locator(".chat-header .status-dot > i").getAttribute("class"), "error");
  mockedSessionStatuses = [{ id: compactedSessionFixture.getSessionId(), state: "ready", statusRevision: 2, updateRevision: 2 }, { id: sessionFixture.getSessionId(), state: "ready", statusRevision: 5, updateRevision: 2 }];
  await page.locator(".chat-header .status-dot").filter({ hasText: "Ready" }).waitFor({ timeout: 3000 });

  const reloadedPage = await context.newPage();
  try {
    let fixtureUpdate = 2;
    await reloadedPage.route("**/api/workspaces/*/session-statuses", (route) => route.fulfill({ json: { statuses: [
      { id: sessionFixture.getSessionId(), runtimeId: "browser-fixture-runtime", state: "ready", statusRevision: fixtureUpdate + 3, updateRevision: fixtureUpdate },
      { id: failedSessionFixture.getSessionId(), runtimeId: "new-output-on-reload", state: "ready", statusRevision: 2, updateRevision: 1 },
    ] } }));
    await reloadedPage.goto(page.url());
    await reloadedPage.locator(".session-list-item").filter({ hasText: "Failed model fixture" }).getByRole("status", { name: "Session has new output" }).waitFor();
    const reloadedFixtureRow = reloadedPage.locator(".session-list-item").filter({ hasText: "Browser UI fixture" });
    const unreadAfterReload = reloadedFixtureRow.getByRole("status", { name: "Session has new output" });
    assert.equal(await unreadAfterReload.count(), 0);
    fixtureUpdate += 1;
    await unreadAfterReload.waitFor({ timeout: 3000 });
  } finally { await reloadedPage.close(); }

  await fixtureSessionRow.locator(".session-open").click();
  await page.getByText("Final browser answer", { exact: true }).waitFor({ timeout: 5000 });
  await page.locator(".status-dot").filter({ hasText: "Refreshing conversation" }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator(".session-loading").count(), 0);
  await page.locator(".status-dot").filter({ hasText: "Ready" }).waitFor({ timeout: 3000 });

  const restoredRun = page.locator(".run-collapse").last();
  await restoredRun.locator(":scope > summary").click();
  const restoredTool = restoredRun.locator(".feed-tool-details");
  await restoredTool.locator(":scope > summary").click();
  const restoredReasoning = restoredRun.locator(".thinking");
  await restoredReasoning.locator(":scope > summary").click();
  const sessionStateFinalMessage = page.locator(".feed-source-message").filter({ hasText: "Final browser answer" });
  const sessionStateFinalMessageId = await sessionStateFinalMessage.getAttribute("data-message-id");
  await sessionStateFinalMessage.getByRole("button", { name: `Show information for AI message ${sessionStateFinalMessageId}` }).click();
  const restoredComposer = page.locator(".composer textarea");
  await restoredComposer.fill("/com");
  const compactSuggestion = page.locator(".composer-suggest [role='option']").filter({ hasText: "Compact the session context now" });
  await compactSuggestion.waitFor();
  assert.equal(await compactSuggestion.locator(".suggest-label").textContent(), "compact");
  assert.equal(await compactSuggestion.locator(".suggest-status").textContent(), "Built-in");
  await compactSuggestion.click();
  assert.equal(await restoredComposer.inputValue(), "/compact ");
  await page.locator('.composer input[type="file"]').setInputFiles(join(filesFixtureDirectory, "preview.png"));
  const reloadAttachment = page.getByRole("img", { name: "preview.png", exact: true });
  await reloadAttachment.waitFor();

  // The /compact lookup has warmed the slash cache. Add a workspace skill that it cannot see yet.
  const reloadSkillName = "browser-check-reload-resource";
  const skillRoot = join(workspacePath, ".pi-ark", "skills");
  const reloadSkillDirectory = join(skillRoot, reloadSkillName);
  await mkdir(skillRoot, { recursive: true });
  await mkdir(reloadSkillDirectory);
  reloadPrompts = [];
  try {
    await writeFile(join(reloadSkillDirectory, "SKILL.md"), `---\nname: ${reloadSkillName}\ndescription: Browser reload fixture.\n---\n\nBrowser reload fixture.\n`);
    const slashSuggestions = page.getByRole("listbox", { name: "Skills and commands suggestions" });
    await restoredComposer.fill(`/${reloadSkillName}`);
    await slashSuggestions.getByText("No matches", { exact: true }).waitFor();
    await restoredComposer.fill("/relo");
    await slashSuggestions.getByRole("option", { name: /^reload\b.*\bBuilt-in$/ }).waitFor();
    await restoredComposer.press("Enter");
    assert.equal(await restoredComposer.inputValue(), "/reload ");

    const sessionUrl = new URL(page.url());
    const workspaceId = sessionUrl.searchParams.get("workspace");
    const sessionId = sessionFixture.getSessionId();
    assert.ok(workspaceId);
    assert.equal(sessionUrl.searchParams.get("session"), sessionId);
    const reloadUrl = new URL(`api/workspaces/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/reload`, sessionUrl).href;
    const submitReload = () => Promise.all([
      page.waitForResponse((response) => response.url() === reloadUrl && response.request().method() === "POST", { timeout: 10000 }),
      restoredComposer.press("Enter"),
    ]).then(([response]) => response);
    const reloaded = await submitReload();
    assert.equal(reloaded.status(), 204, `Session reload returned HTTP ${reloaded.status()}`);
    await page.getByRole("status").getByText("Session resources reloaded", { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await restoredComposer.inputValue(), "");
    assert.equal(new URL(page.url()).searchParams.get("session"), sessionId);
    await page.locator(".session-list-item.active").getByText("Browser UI fixture", { exact: true }).waitFor();
    const conversation = page.locator(".conversation");
    await conversation.getByText("Final browser answer", { exact: true }).waitFor();
    const userMessages = conversation.locator('[data-message-role="user"]');
    await userMessages.getByText("Browser folding check", { exact: true }).waitFor();
    assert.equal(await userMessages.count(), 1, "reload must not add a user message");
    await reloadAttachment.waitFor();

    await restoredComposer.fill(`/${reloadSkillName}`);
    await slashSuggestions.getByRole("option").getByText(reloadSkillName, { exact: true }).waitFor();

    const busyError = "Wait for the session and queue to finish before reloading";
    await page.route(reloadUrl, (route) => route.fulfill({ status: 409, json: { error: busyError } }), { times: 1 });
    await restoredComposer.fill("/reload ");
    assert.equal((await submitReload()).status(), 409);
    await page.getByRole("status").getByText(`Reload failed: ${busyError}`, { exact: true }).waitFor({ timeout: 5000 });
    await reloadAttachment.waitFor();
    assert.deepEqual(reloadPrompts, [], "reload must not send a model prompt");
  } finally {
    reloadPrompts = null;
    await rm(reloadSkillDirectory, { recursive: true, force: true });
  }
  console.log("browser /reload checks passed");

  await restoredComposer.fill("Session-specific draft");
  await compactedSessionRow.locator(".session-open").click();
  await page.getByText("Answer after compact", { exact: true }).waitFor();
  assert.notEqual(await compactMessage.locator(".feed-tool-details").getAttribute("open"), null);
  assert.equal(await page.locator(".composer textarea").inputValue(), "");
  await fixtureSessionRow.locator(".session-open").click();
  await page.getByText("Final browser answer", { exact: true }).waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "Session-specific draft");
  assert.notEqual(await page.locator(".run-collapse").last().getAttribute("open"), null);
  assert.notEqual(await page.locator(".run-collapse").last().locator(".feed-tool-details").getAttribute("open"), null);
  assert.notEqual(await page.locator(".run-collapse").last().locator(".thinking").getAttribute("open"), null);
  assert.equal(await page.locator(".feed-source-message").filter({ hasText: "Final browser answer" }).getByRole("button", { name: `Hide information for AI message ${sessionStateFinalMessageId}` }).getAttribute("aria-expanded"), "true");
  const foldColors = await page.locator(".run-collapse").last().evaluate((run) => ({ conversation: getComputedStyle(run.closest(".conversation")).backgroundColor, run: getComputedStyle(run.querySelector(":scope > summary")).backgroundColor, tool: getComputedStyle(run.querySelector(".feed-tool-details")).backgroundColor, reasoning: getComputedStyle(run.querySelector(".thinking > summary")).backgroundColor, toolBorder: getComputedStyle(run.querySelector(".feed-tool-details")).borderTopColor }));
  assert.notEqual(foldColors.run, foldColors.conversation);
  assert.notEqual(foldColors.tool, foldColors.conversation);
  assert.equal(foldColors.reasoning, "rgba(0, 0, 0, 0)");
  assert.notEqual(foldColors.toolBorder, foldColors.tool);
  const restoredAttachmentImage = page.locator(".attachment-preview").filter({ hasText: "preview.png" }).locator("img");
  await restoredAttachmentImage.waitFor();
  assert.equal(await restoredAttachmentImage.evaluate((image) => image.complete && image.naturalWidth > 0), true);
  await page.waitForTimeout(400);
  await page.reload();
  await page.locator(".composer textarea").waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "Session-specific draft");
  const reloadedAttachmentImage = page.locator(".attachment-preview").filter({ hasText: "preview.png" }).locator("img");
  await reloadedAttachmentImage.waitFor();
  assert.equal(await reloadedAttachmentImage.evaluate((image) => image.complete && image.naturalWidth > 0), true);
  await page.getByText("Final browser answer", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator(".session-loading").count(), 0);
  await page.locator(".status-dot").filter({ hasText: "Refreshing conversation" }).waitFor({ timeout: 5000 });
  assert.notEqual(await page.locator(".run-collapse").last().getAttribute("open"), null);
  assert.notEqual(await page.locator(".run-collapse").last().locator(".feed-tool-details").getAttribute("open"), null);
  assert.notEqual(await page.locator(".run-collapse").last().locator(".thinking").getAttribute("open"), null);
  assert.equal(await page.locator(".feed-source-message").filter({ hasText: "Final browser answer" }).getByRole("button", { name: `Hide information for AI message ${sessionStateFinalMessageId}` }).getAttribute("aria-expanded"), "true");
  await page.locator(".status-dot").filter({ hasText: "Ready" }).waitFor({ timeout: 3000 });
  await page.getByTitle("Remove preview.png").click();
  await page.locator(".composer textarea").fill("");

  assert.equal(await page.locator(".sidebar-resizer > button").count(), 1);
  assert.equal(await page.locator(".sidebar-footer, .collapsed-workspace-entry").count(), 0);
  assert.equal(await page.locator(".sidebar-brand > button").count(), 0);
  assert.equal(await page.locator(".sidebar").getByText("Sign out", { exact: true }).count(), 0);
  const sidebarOverflow = await page.locator(".sidebar").evaluate((element) => getComputedStyle(element).overflowY);
  const workspaceOverflow = await page.locator(".workspace-list").evaluate((element) => getComputedStyle(element).overflowY);
  const sessionOverflow = await page.locator(".session-list").evaluate((element) => getComputedStyle(element).overflowY);
  assert.equal(sidebarOverflow, "auto");
  assert.equal(workspaceOverflow, "visible");
  assert.equal(sessionOverflow, "visible");
  const workspaceToggle = page.getByRole("button", { name: "Workspaces", exact: true });
  await workspaceToggle.click();
  assert.equal(await workspaceToggle.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(".workspace-list").count(), 0);
  await workspaceToggle.click();
  await page.locator(".workspace-list").waitFor();
  const sidebarBefore = await page.locator(".sidebar").boundingBox();
  const separator = await page.locator(".sidebar-resizer").boundingBox();
  const separatorButton = await page.locator(".sidebar-resizer > button").boundingBox();
  const contentBefore = await page.locator(".content-area").boundingBox();
  assert.ok(sidebarBefore && separator && separatorButton && contentBefore);
  assert.ok(separator.x >= sidebarBefore.x + sidebarBefore.width - 1);
  assert.ok(contentBefore.x >= separator.x + separator.width - 1);
  assert.ok(Math.abs(separatorButton.x + separatorButton.width / 2 - (separator.x + separator.width / 2)) < 1);
  const separatorAlignment = await page.locator(".sidebar-resizer > button").evaluate((button) => { const buttonBox = button.getBoundingClientRect(); const iconBox = button.querySelector("svg").getBoundingClientRect(); return { x: Math.abs((buttonBox.left + buttonBox.width / 2) - (iconBox.left + iconBox.width / 2)), y: Math.abs((buttonBox.top + buttonBox.height / 2) - (iconBox.top + iconBox.height / 2)), padding: getComputedStyle(button).padding }; });
  assert.ok(separatorAlignment.x <= 0.5 && separatorAlignment.y <= 0.5);
  assert.equal(separatorAlignment.padding, "0px");
  const separatorButtonStyle = await page.locator(".sidebar-resizer > button").evaluate((element) => ({ radius: parseFloat(getComputedStyle(element).borderRadius), background: getComputedStyle(element).backgroundColor }));
  assert.ok(separatorButton.width <= 18.5 && separatorButton.height >= 47.5 && separatorButtonStyle.radius >= 10);
  assert.match(separatorButtonStyle.background, /(rgba\(.+, 0\.|\/ 0\.)/);
  await page.mouse.move(separator.x + 4, 300);
  await page.mouse.down();
  await page.mouse.move(separator.x + 84, 300, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const sidebarAfter = await page.locator(".sidebar").boundingBox();
  const savedSidebarWidth = Number(await page.evaluate(() => localStorage.getItem("pi-ark-sidebar-width")));
  assert.ok(sidebarAfter && sidebarAfter.width > sidebarBefore.width + 60);
  assert.ok(savedSidebarWidth > sidebarBefore.width + 60);

  await page.locator(".sidebar-resizer > button").click();
  await page.locator(".app-shell.sidebar-collapsed").waitFor();
  assert.equal(await page.locator(".sidebar").isVisible(), false);
  await page.waitForTimeout(250);
  const collapsedSeparator = await page.locator(".sidebar-resizer").boundingBox();
  const collapsedContent = await page.locator(".content-area").boundingBox();
  assert.ok(collapsedSeparator && collapsedContent && collapsedContent.x >= collapsedSeparator.x + collapsedSeparator.width - 1);
  await page.locator(".sidebar-resizer > button").click();
  await page.locator(".app-shell:not(.sidebar-collapsed)").waitFor();

  await page.locator(".workspace-list-item .row-menu-trigger").first().click();
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  assert.equal(await page.getByRole("dialog", { name: "Rename workspace" }).count(), 0);
  const renameInput = page.getByLabel("Workspace name");
  await renameInput.fill("Renamed workspace");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.locator(".workspace-list-item").getByText("Renamed workspace", { exact: true }).waitFor();

  const firstWorkspaceEntry = page.locator(".workspace-list-entry").first();
  await firstWorkspaceEntry.locator(".row-menu-trigger").click();
  assert.equal(await firstWorkspaceEntry.getByRole("button", { name: "Move up", exact: true }).isDisabled(), true);
  assert.equal(await firstWorkspaceEntry.getByRole("button", { name: "Move down", exact: true }).isDisabled(), true);
  await firstWorkspaceEntry.locator(".row-menu-trigger").click();
  const addedWorkspace = await page.evaluate(async (path) => {
    const response = await fetch("./api/workspaces", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Move target", path }) });
    return response.json();
  }, filesFixtureDirectory);
  await page.reload();
  await page.locator(".workspace-list-entry").nth(1).waitFor();
  assert.deepEqual(await page.locator(".workspace-list-item .sidebar-item-copy strong").allTextContents(), ["Renamed workspace", "Move target"]);
  const moveTargetEntry = page.locator(".workspace-list-entry").nth(1);
  await moveTargetEntry.locator(".row-menu-trigger").click();
  assert.equal(await moveTargetEntry.getByRole("button", { name: "Move down", exact: true }).isDisabled(), true);
  assert.equal(await moveTargetEntry.getByRole("button", { name: "Move up", exact: true }).isDisabled(), false);
  await moveTargetEntry.getByRole("button", { name: "Move up", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".workspace-list-item .sidebar-item-copy strong")?.textContent === "Move target");
  assert.deepEqual(await page.locator(".workspace-list-item .sidebar-item-copy strong").allTextContents(), ["Move target", "Renamed workspace"]);
  await page.reload();
  await page.locator(".workspace-list-item").getByText("Move target", { exact: true }).waitFor();
  assert.deepEqual(await page.locator(".workspace-list-item .sidebar-item-copy strong").allTextContents(), ["Move target", "Renamed workspace"]);
  const movedEntry = page.locator(".workspace-list-entry").first();
  await movedEntry.locator(".row-menu-trigger").click();
  assert.equal(await movedEntry.getByRole("button", { name: "Move up", exact: true }).isDisabled(), true);
  await movedEntry.getByRole("button", { name: "Close", exact: true }).click();
  const moveCloseDialog = page.getByRole("dialog", { name: "Close workspace?" });
  await moveCloseDialog.getByRole("button", { name: "Close workspace", exact: true }).click();
  await page.locator(".workspace-list-entry").nth(1).waitFor({ state: "detached" });
  assert.deepEqual(await page.locator(".workspace-list-item .sidebar-item-copy strong").allTextContents(), ["Renamed workspace"]);
  assert.equal(addedWorkspace.path, filesFixtureDirectory);

  await page.locator(".composer .composer-model .ark-select").waitFor();
  assert.equal(await page.locator(".composer textarea").getAttribute("placeholder"), "Send message here");
  assert.equal(await page.locator(".composer-runtime > span").count(), 0);
  assert.equal(await page.getByTitle("Send").count(), 1);
  assert.equal(await page.getByTitle("Stop").isDisabled(), true);
  const loadingPage = await page.context().newPage();
  await loadingPage.routeWebSocket(/\/ws\/agent\//, (webSocket) => {
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => server.send(message));
    server.onMessage((message) => { let snapshot = false; try { snapshot = JSON.parse(String(message)).type === "snapshot"; } catch {} if (snapshot) setTimeout(() => webSocket.send(message), 1200); else webSocket.send(message); });
  });
  const loadingTarget = new URL(page.url());
  loadingTarget.searchParams.set("session", loadingSessionFixture.getSessionId());
  await loadingPage.goto(loadingTarget.toString());
  await loadingPage.getByRole("status").filter({ hasText: "Loading conversation" }).waitFor();
  assert.equal(await loadingPage.getByText("What are we building?", { exact: true }).count(), 0);
  assert.equal(await loadingPage.locator(".composer").count(), 0);
  assert.equal(await loadingPage.locator(".chat-header button:enabled").count(), 0);
  await loadingPage.locator(".composer").waitFor();
  assert.equal(await loadingPage.getByRole("status").filter({ hasText: "Loading conversation" }).count(), 0);
  await loadingPage.close();
  const activePage = await page.context().newPage();
  let activeSocket;
  let activeSnapshot;
  let activeQueue = Array.from({ length: 6 }, (_, index) => ({ id: `active-queue-${index}`, mode: "followUp", text: `Queued follow-up ${index + 1}` }));
  let activeQueueRevision = 0;
  let activeMessages = withFixtureMessageIds([
    { role: "assistant", content: [{ type: "toolCall", id: "loose-bash-call", name: "bash", arguments: { command: "echo loose tool call" } }], timestamp: 500, entryId: "loose-bash" },
    { role: "toolResult", toolCallId: "loose-bash-call", toolName: "bash", content: [{ type: "text", text: "Loose tool result" }], timestamp: 600, entryId: "loose-bash-result" },
    { role: "assistant", content: [{ type: "toolCall", id: "compact-read-call", name: "read", arguments: { path: "README.md" } }, { type: "toolCall", id: "compact-refresh-call", name: "refresh", arguments: {} }], timestamp: 700, entryId: "compact-multi-tool-call" },
    { role: "toolResult", toolCallId: "compact-read-call", toolName: "read", content: [{ type: "text", text: "Compact read result" }], timestamp: 800, entryId: "compact-read-result" },
    { role: "toolResult", toolCallId: "compact-refresh-call", toolName: "refresh", content: [{ type: "text", text: "Compact refresh result" }], timestamp: 900, entryId: "compact-refresh-result" },
    { role: "assistant", content: [{ type: "text", text: "Parallel tool preface remains visible" }, { type: "toolCall", id: "multi-read-call", name: "read", arguments: { path: "README.md" } }, { type: "toolCall", id: "multi-refresh-call", name: "refresh", arguments: {} }], timestamp: 1000, entryId: "multi-tool-call" },
    { role: "toolResult", toolCallId: "multi-read-call", toolName: "read", content: [{ type: "text", text: "Generic read result" }], timestamp: 1100, entryId: "multi-read-result" },
    { role: "toolResult", toolCallId: "multi-refresh-call", toolName: "refresh", content: [{ type: "text", text: "Generic refresh result" }], timestamp: 1200, entryId: "multi-refresh-result" },
    ...Array.from({ length: 12 }, (_, index) => [
      { role: "user", content: [{ type: "text", text: `History question ${index + 1}` }], timestamp: 1000 + index * 200, entryId: `history-user-${index}` },
      { role: "assistant", content: [{ type: "text", text: `History answer ${index + 1}` }], timestamp: 1100 + index * 200, entryId: `history-answer-${index}` },
    ]).flat(),
    { role: "user", content: [{ type: "text", text: "Active browser turn" }], timestamp: 5000, entryId: "active-user" },
    { role: "assistant", content: [{ type: "text", text: "Reading a file" }, { type: "toolCall", id: "active-read-call", name: "read", arguments: { path: "README.md" } }], timestamp: 5100, entryId: "active-call" },
    { role: "toolResult", toolCallId: "active-read-call", toolName: "read", content: [{ type: "text", text: "Active tool result" }], timestamp: 5200, entryId: "active-result" },
    { role: "assistant", content: [{ type: "thinking", thinking: "Checking the file metadata" }, { type: "toolCall", id: "active-bash-call", name: "bash", arguments: { command: "git status --short" } }], timestamp: 5300, entryId: "active-bash" },
    { role: "toolResult", toolCallId: "active-bash-call", toolName: "bash", content: [{ type: "text", text: ["Active bash result", ...Array.from({ length: 80 }, (_, index) => `status line ${index + 1}`)].join("\n") }], timestamp: 5400, entryId: "active-bash-result" },
    { role: "assistant", content: [{ type: "toolCall", id: "active-refresh-call", name: "refresh", arguments: {} }], timestamp: 5500, entryId: "active-refresh" },
    { role: "toolResult", toolCallId: "active-refresh-call", toolName: "refresh", content: [{ type: "text", text: "Active refresh result" }], timestamp: 5600, entryId: "active-refresh-result" },
  ]);
  await activePage.route("**/api/workspaces/*/sessions/*/queue/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const body = request.postDataJSON?.() || {};
    const operationId = body.operationId || url.searchParams.get("operationId") || undefined;
    if (request.method() === "PATCH") {
      const itemId = decodeURIComponent(pathname.split("/").at(-1));
      const index = activeQueue.findIndex((item) => item.id === itemId);
      if (index < 0) return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "Queued message is no longer available" }) });
      const item = activeQueue[index];
      if (body.mode && body.mode !== item.mode) {
        activeQueue.splice(index, 1);
        item.mode = body.mode;
        let insertAt = activeQueue.length;
        if (item.mode === "steering") {
          insertAt = 0;
          for (let queuedIndex = activeQueue.length - 1; queuedIndex >= 0; queuedIndex -= 1) if (activeQueue[queuedIndex].mode === "steering") { insertAt = queuedIndex + 1; break; }
        }
        activeQueue.splice(insertAt, 0, item);
      } else if (body.direction) {
        const siblings = activeQueue.map((queued, queuedIndex) => queued.mode === item.mode ? queuedIndex : -1).filter((queuedIndex) => queuedIndex >= 0);
        const siblingIndex = siblings.indexOf(index);
        const targetSibling = body.direction === "up" ? siblingIndex - 1 : siblingIndex + 1;
        if (targetSibling >= 0 && targetSibling < siblings.length) [activeQueue[index], activeQueue[siblings[targetSibling]]] = [activeQueue[siblings[targetSibling]], activeQueue[index]];
      }
      activeQueueRevision += 1;
      const state = { queue: activeQueue.map((queued) => ({ ...queued })), queueRevision: activeQueueRevision, confirmedOperationId: operationId };
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (activeSocket) activeSocket.send(JSON.stringify({ type: "queue-state", ...state }));
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
    }
    if (request.method() === "POST" && pathname.endsWith("/queue/merge-follow-ups")) {
      const followUps = activeQueue.filter((item) => item.mode === "followUp");
      if (followUps.length >= 2) activeQueue = [...activeQueue.filter((item) => item.mode !== "followUp"), { id: followUps[0].id, mode: "followUp", text: followUps.map((item) => item.text).join("\n\n") }];
      activeQueueRevision += 1;
      const state = { queue: activeQueue.map((queued) => ({ ...queued })), queueRevision: activeQueueRevision, confirmedOperationId: operationId };
      if (activeSocket) activeSocket.send(JSON.stringify({ type: "queue-state", ...state }));
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
    }
    if (request.method() === "DELETE") {
      const itemId = decodeURIComponent(pathname.split("/").at(-1));
      const item = activeQueue.find((queued) => queued.id === itemId);
      if (!item) return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "Queued message is no longer available" }) });
      activeQueue = activeQueue.filter((queued) => queued.id !== itemId);
      activeQueueRevision += 1;
      const state = { text: item.text, queue: activeQueue.map((queued) => ({ ...queued })), queueRevision: activeQueueRevision, confirmedOperationId: operationId };
      if (activeSocket) activeSocket.send(JSON.stringify({ type: "queue-state", ...state }));
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
    }
    return route.fallback();
  });
  await activePage.routeWebSocket(/\/ws\/agent\//, (webSocket) => {
    activeSocket = webSocket;
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => {
      let command;
      try { command = JSON.parse(String(message)); } catch { server.send(message); return; }
      if (command.type === "prompt") {
        const queuedText = command.text?.trim() || "Review the attached files.";
        setTimeout(() => {
          activeQueue = [...activeQueue, { id: `scheduled-${activeQueue.length}`, mode: "followUp", text: queuedText }];
          activeQueueRevision += 1;
          if (activeSocket) activeSocket.send(JSON.stringify({ type: "queue-state", queue: activeQueue, queueRevision: activeQueueRevision }));
        }, 500);
        return;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      let payload;
      try { payload = JSON.parse(String(message)); } catch { webSocket.send(message); return; }
      if (payload.type !== "snapshot") { webSocket.send(message); return; }
      payload.session.isStreaming = true;
      payload.session.isIdle = false;
      payload.session.messages = activeMessages;
      payload.session.queue = activeQueue;
      payload.session.queueRevision = activeQueueRevision;
      activeSnapshot = payload;
      webSocket.send(JSON.stringify(payload));
    });
  });
  await activePage.goto(page.url());
  const activeRun = activePage.locator(".run-collapse.active");
  await activeRun.locator(":scope > summary").filter({ hasText: "Running" }).waitFor();
  assert.notEqual(await activeRun.getAttribute("open"), null);
  assert.equal(await activeRun.locator(".feed-tool-details[open]").count(), 0);
  const desktopViewport = activePage.viewportSize();
  await activePage.setViewportSize({ width: 390, height: 844 });
  const mobileModel = activePage.getByRole("button", { name: "Session model", exact: true });
  const mobileStop = activePage.locator(".composer .stop-button:enabled");
  await mobileStop.waitFor();
  const [modelBox, chevronBox, stopBox] = await Promise.all([mobileModel.boundingBox(), mobileModel.locator("svg").boundingBox(), mobileStop.boundingBox()]);
  assert.ok(modelBox && chevronBox && stopBox);
  const chevronInset = modelBox.x + modelBox.width - chevronBox.x - chevronBox.width;
  assert.ok(chevronInset >= 0 && chevronInset <= 16 && chevronBox.x >= modelBox.x && chevronBox.x + chevronBox.width <= stopBox.x, JSON.stringify({ modelBox, chevronBox, stopBox }));
  assert.ok(Math.abs(chevronBox.y + chevronBox.height / 2 - (modelBox.y + modelBox.height / 2)) <= 1, "Model chevron is centered in its trigger");
  await mobileModel.click();
  const mobileModelMenu = activePage.locator(".composer-model").getByRole("listbox");
  await mobileModelMenu.waitFor();
  const [menuBox, composerBox] = await Promise.all([mobileModelMenu.boundingBox(), activePage.locator(".composer").boundingBox()]);
  assert.ok(menuBox && composerBox);
  assert.ok(Math.abs(menuBox.x - composerBox.x) <= 2 && Math.abs(menuBox.width - composerBox.width) <= 2 && menuBox.y + menuBox.height <= composerBox.y, JSON.stringify({ menuBox, composerBox }));
  await activePage.keyboard.press("Escape");
  await mobileModelMenu.waitFor({ state: "hidden" });
  await activePage.setViewportSize(desktopViewport);
  const prefixRun = activePage.locator(".run-collapse:not(.active)").first();
  await prefixRun.locator(":scope > summary").waitFor();
  await prefixRun.locator(":scope > summary").click();
  const ordinaryToolRows = prefixRun.locator(".feed-tool-item");
  await ordinaryToolRows.first().waitFor();
  assert.equal(await ordinaryToolRows.count(), 5);
  assert.deepEqual(await ordinaryToolRows.locator(".feed-tool-details > summary code").allTextContents(), ["echo loose tool call", "README.md", "{}", "README.md", "{}"]);
  assert.equal(await ordinaryToolRows.evaluateAll((rows) => rows.every((row) => row.getBoundingClientRect().height <= 34)), true);
  assert.equal(await ordinaryToolRows.evaluateAll((rows) => rows.every((row) => getComputedStyle(row).marginTop === "2px" && getComputedStyle(row).marginBottom === "2px")), true);
  const multiToolMessage = activePage.locator(".feed-ai-message").filter({ hasText: "Parallel tool preface remains visible" });
  await multiToolMessage.getByText("Parallel tool preface remains visible", { exact: true }).waitFor();
  assert.deepEqual(await multiToolMessage.locator(".feed-tool-details > summary code").allTextContents(), ["README.md", "{}"]);
  assert.equal(await multiToolMessage.locator(".feed-text-meta").count(), 0);
  const multiToolMessageId = await multiToolMessage.getAttribute("data-message-id");
  await multiToolMessage.getByRole("button", { name: `Show information for AI message ${multiToolMessageId}` }).click();
  assert.deepEqual(await multiToolMessage.locator(".feed-text-meta .feed-source-links code").allTextContents(), ["AI"]);
  assert.equal(await activePage.getByRole("button", { name: /Copy URL for message/ }).count(), 0);
  assert.equal(await activeRun.getByText("Reading a file", { exact: true }).count(), 1);
  const streamingText = activeRun.locator(".feed-ai-message").filter({ hasText: "Reading a file" });
  assert.equal(await streamingText.locator(".feed-text-meta").count(), 0);
  const streamingToggle = streamingText.getByRole("button", { name: /Show information for AI message/ });
  assert.equal(await streamingToggle.count(), 1);
  await streamingToggle.click();
  assert.equal(await streamingText.locator(".feed-text-meta > .feed-source-links").count(), 1);
  assert.equal(await streamingText.locator(".feed-text-metrics").count(), 0);
  assert.equal(await streamingText.getByRole("button", { name: "Copy Markdown" }).count(), 0);
  assert.equal(await streamingText.getByRole("button", { name: "Fork session" }).count(), 0);
  assert.equal(await streamingText.locator(".feed-text-actions > time").getAttribute("datetime"), new Date(5100).toISOString());
  assert.match(await streamingText.locator(".feed-text-actions > time").textContent(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(await streamingText.getByRole("button", { name: /Hide information for AI message/ }).count(), 1);
  const streamingLayout = await streamingText.evaluate((message) => { const body = message.querySelector(".feed-message-content").getBoundingClientRect(); const footer = message.querySelector(".feed-text-footer").getBoundingClientRect(); return { bodyX: body.x, footerX: footer.x, footerTop: footer.y, bodyBottom: body.bottom }; });
  assert.ok(Math.abs(streamingLayout.bodyX - streamingLayout.footerX) <= 1 && streamingLayout.footerTop >= streamingLayout.bodyBottom - 1);
  assert.equal(await activeRun.locator(".feed-ai-message .thinking").count(), 1);
  const reasoningToolMessage = activeRun.locator(".feed-ai-message:has(.thinking)");
  assert.equal(await reasoningToolMessage.locator(".feed-text-footer").count(), 0);
  assert.equal(await reasoningToolMessage.locator(".feed-text-actions").count(), 0);
  const reasoningRhythm = await activeRun.evaluate((run) => { const summary = getComputedStyle(run.querySelector(".thinking > summary")); const content = getComputedStyle(run.querySelector(".thinking .thinking-markdown")); const text = getComputedStyle(run.querySelector(".message-markdown")); return { summaryLine: Number.parseFloat(summary.lineHeight), contentLine: Number.parseFloat(content.lineHeight), contentSize: Number.parseFloat(content.fontSize), textSize: Number.parseFloat(text.fontSize) }; });
  assert.equal(reasoningRhythm.summaryLine, reasoningRhythm.contentLine);
  assert.ok(reasoningRhythm.contentSize < reasoningRhythm.textSize);
  assert.equal(await activeRun.locator(".feed-tool-item").count(), 3);
  const activeTurnSegment = activeRun.locator("xpath=ancestor::div[contains(@class,'ai-feed-segment')]");
  assert.equal(await activeTurnSegment.locator(":scope > .ai-turn-header").count(), 1);
  assert.equal(await activeTurnSegment.locator(":scope > .ai-turn-header .ai-turn-label").textContent(), "AI");
  assert.equal(await activeTurnSegment.getByRole("status").filter({ hasText: "Response interrupted" }).count(), 0);
  assert.equal(await activePage.getByRole("status").filter({ hasText: "Response interrupted" }).count(), 1);
  assert.equal(await activePage.getByTitle("Send follow-up").count(), 1);
  const activeStop = activePage.getByTitle("Stop");
  assert.equal(await activeStop.isEnabled(), true);
  assert.equal(await activeStop.locator("rect").evaluate((element) => getComputedStyle(element).fill), "rgb(239, 68, 68)");
  await activePage.locator(".message-queue").waitFor();
  assert.equal(await activePage.locator(".queued-message").evaluateAll((rows) => rows.every((row) => row.getBoundingClientRect().height <= 30)), true);
  const activeConversationBox = await activePage.locator(".conversation").boundingBox();
  const activeComposerBox = await activePage.locator(".composer").boundingBox();
  assert.ok(activeConversationBox && activeComposerBox && activeConversationBox.y + activeConversationBox.height <= activeComposerBox.y + 1);
  const activeConversation = activePage.locator(".conversation");
  const stickyUser = activePage.locator(".conversation-sticky-user > button");
  await stickyUser.waitFor();
  const stickyUserBox = await stickyUser.boundingBox();
  assert.ok(stickyUserBox && Math.abs(stickyUserBox.y - activeConversationBox.y) <= 1);
  assert.notEqual(await stickyUser.evaluate((element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)");
  assert.equal(await activePage.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".conversation-sticky-user")), { x: stickyUserBox.x + stickyUserBox.width / 2, y: stickyUserBox.y + stickyUserBox.height / 2 }), true);
  const stickyUserLabel = await stickyUser.getAttribute("aria-label") || "";
  const stickyUserMatch = /message (m[0-9a-z]{6})/.exec(stickyUserLabel);
  assert.ok(stickyUserMatch);
  const stickyUserMessageId = stickyUserMatch[1];
  const bottomScroll = await activeConversation.evaluate((element) => element.scrollTop);
  await stickyUser.locator(".sticky-user-text").click();
  await activePage.waitForTimeout(500);
  const locatedUser = activePage.locator(`.message-user[data-message-id="${stickyUserMessageId}"]`);
  const locatedUserBox = await locatedUser.boundingBox();
  const locatedConversationBox = await activeConversation.boundingBox();
  assert.ok(locatedUserBox && locatedConversationBox && locatedUserBox.y >= locatedConversationBox.y + stickyUserBox.height + 6 && locatedUserBox.y < locatedConversationBox.y + locatedConversationBox.height);
  assert.ok(await activeConversation.evaluate((element) => element.scrollTop) < bottomScroll);
  await activePage.waitForFunction((currentMessageId) => { const match = /message (m[0-9a-z]{6})/.exec(document.querySelector(".conversation-sticky-user > button")?.getAttribute("aria-label") || ""); return Boolean(match && match[1] !== currentMessageId); }, stickyUserMessageId);
  await activeConversation.evaluate((element) => { element.scrollTop = element.scrollHeight; element.dispatchEvent(new Event("scroll")); });
  await activeRun.getByText("Reading a file", { exact: true }).waitFor();
  const toolRows = activeRun.locator(".feed-tool-item");
  assert.equal(await toolRows.count(), 3);
  assert.equal(await toolRows.evaluateAll((rows) => rows.every((row) => row.getBoundingClientRect().height <= 34)), true);
  assert.deepEqual(await toolRows.locator(".feed-tool-details > summary code").allTextContents(), ["README.md", "git status --short", "{}"]);
  assert.deepEqual(await toolRows.locator(".feed-tool-details > summary strong").allTextContents(), ["read", "bash", "refresh"]);
  assert.equal(await activePage.getByText("Execution", { exact: true }).count(), 0);
  assert.equal(await toolRows.first().locator(".feed-source-links button").count(), 2);
  const toolRowLayout = await toolRows.first().evaluate((row) => { const logo = row.querySelector(".feed-tool-logo").getBoundingClientRect(); const details = row.querySelector(".feed-tool-details").getBoundingClientRect(); const content = row.querySelector(".feed-tool-content")?.getBoundingClientRect(); return { logoX: logo.x, logoRight: logo.right, detailsX: details.x, detailsRight: details.right, contentX: content?.x, summaryPosition: getComputedStyle(row.closest(".run-collapse").querySelector(":scope > summary")).position }; });
  assert.ok(toolRowLayout.logoX >= toolRowLayout.detailsX && toolRowLayout.logoRight <= toolRowLayout.detailsRight);
  assert.ok(Math.abs(toolRowLayout.contentX - toolRowLayout.detailsX) <= 1);
  assert.equal(toolRowLayout.summaryPosition, "sticky");
  const firstExecution = toolRows.first().locator(".feed-tool-details");
  assert.equal(await activePage.getByText("Active tool result", { exact: true }).isVisible(), false);
  await firstExecution.locator(":scope > summary").click();
  assert.deepEqual(await firstExecution.locator(".feed-tool-arguments h5").allTextContents(), ["path"]);
  assert.equal(await firstExecution.locator(".feed-tool-arguments pre").textContent(), "README.md");
  assert.equal(await firstExecution.locator(".feed-tool-arguments").getByText(/[{}\"]/, { exact: false }).count(), 0);
  await activePage.getByText("Active tool result", { exact: true }).waitFor();
  const secondExecution = toolRows.nth(1).locator(".feed-tool-details");
  await secondExecution.locator(":scope > summary").click();
  await activePage.getByText(/Active bash result/).waitFor();
  const emptyArgumentsExecution = toolRows.nth(2).locator(".feed-tool-details");
  await emptyArgumentsExecution.locator(":scope > summary").click();
  await emptyArgumentsExecution.getByText("No arguments", { exact: true }).waitFor();
  await activeConversation.evaluate((element) => { const summary = element.querySelector(".run-collapse.active > summary"); const delta = summary.getBoundingClientRect().top - element.getBoundingClientRect().top + 80; element.scrollTop += delta; element.dispatchEvent(new Event("scroll")); });
  await activePage.waitForTimeout(100);
  const activeRunSummary = activeRun.locator(":scope > summary");
  const activeRunSummaryBox = await activeRunSummary.boundingBox();
  const fixedStickyUserBox = await stickyUser.boundingBox();
  assert.ok(activeRunSummaryBox && fixedStickyUserBox && Math.abs(activeRunSummaryBox.y - activeConversationBox.y - fixedStickyUserBox.height) <= 1);
  assert.notEqual(await activeRunSummary.evaluate((element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)");
  assert.equal(await activePage.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".run-collapse > summary")), { x: activeRunSummaryBox.x + activeRunSummaryBox.width / 2, y: activeRunSummaryBox.y + activeRunSummaryBox.height / 2 }), true);
  await activeConversation.evaluate((element) => { element.scrollTop = 0; element.dispatchEvent(new Event("scroll")); });
  activeMessages = [...activeMessages, { role: "assistant", content: [{ type: "text", text: "Live output while reading history" }], timestamp: 5500, entryId: "active-output-one", messageId: fixtureMessageId(activeMessages.length) }];
  activeSnapshot.session.messages = activeMessages;
  activeSocket.send(JSON.stringify(activeSnapshot));
  await activePage.getByText("Live output while reading history", { exact: true }).waitFor();
  await activePage.waitForTimeout(100);
  assert.ok(await activeConversation.evaluate((element) => element.scrollTop <= 1));
  await activeConversation.evaluate((element) => { element.scrollTop = element.scrollHeight; element.dispatchEvent(new Event("scroll")); });
  activeMessages = [...activeMessages, { role: "assistant", content: [{ type: "text", text: "Live output at the bottom" }], timestamp: 5600, entryId: "active-output-two", messageId: fixtureMessageId(activeMessages.length) }];
  activeSnapshot.session.messages = activeMessages;
  activeSocket.send(JSON.stringify(activeSnapshot));
  await activePage.getByText("Live output at the bottom", { exact: true }).waitFor();
  await activePage.waitForTimeout(100);
  assert.ok(await activeConversation.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight <= 1));
  // A collapsed row above the fold grows the content without a new snapshot; the list keeps the newest output in view.
  const growthRow = ordinaryToolRows.first();
  const growthBefore = await activeConversation.evaluate((element) => ({ scrollHeight: element.scrollHeight, scrollTop: element.scrollTop, clientHeight: element.clientHeight }));
  assert.equal(await growthRow.locator(".feed-tool-details").evaluate((element) => element.open), false);
  await growthRow.locator(".feed-tool-details > summary").evaluate((element) => element.click());
  await growthRow.locator(".feed-tool-arguments").waitFor();
  await activePage.waitForTimeout(200);
  const growthAfter = await activeConversation.evaluate((element) => ({ scrollHeight: element.scrollHeight, scrollTop: element.scrollTop, clientHeight: element.clientHeight }));
  const growthGap = growthAfter.scrollHeight - growthAfter.scrollTop - growthAfter.clientHeight;
  assert.ok(growthAfter.scrollHeight > growthBefore.scrollHeight, JSON.stringify({ growthBefore, growthAfter }));
  assert.ok(growthGap <= 1, JSON.stringify({ growthBefore, growthAfter, growthGap }));
  // The composer forwards a wheel that no composer element under the pointer consumes to the message list.
  const queuePanel = activePage.locator(".message-queue");
  const queueScrollable = await queuePanel.evaluate((element) => { element.scrollTop = 0; return element.scrollHeight > element.clientHeight + 1; });
  await activeConversation.evaluate((element) => { element.scrollTop = 0; element.dispatchEvent(new Event("scroll")); });
  await activePage.waitForTimeout(100);
  const readingHistoryScrollTop = await activeConversation.evaluate((element) => element.scrollTop);
  assert.ok(readingHistoryScrollTop <= 1, JSON.stringify({ readingHistoryScrollTop }));
  if (queueScrollable) {
    const queueBox = await queuePanel.boundingBox();
    assert.ok(queueBox);
    await activePage.mouse.move(queueBox.x + queueBox.width / 2, queueBox.y + queueBox.height / 2);
    const queueWheelState = await queuePanel.evaluate((element) => ({ scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }));
    const queueRemaining = queueWheelState.scrollHeight - queueWheelState.clientHeight - queueWheelState.scrollTop;
    await activePage.mouse.wheel(0, Math.min(20, queueRemaining - 1));
    await activePage.waitForTimeout(200);
    const queueWheelScrollTop = await activeConversation.evaluate((element) => element.scrollTop);
    const queueWheelAfter = await queuePanel.evaluate((element) => ({ scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }));
    assert.ok(queueWheelScrollTop <= 1, JSON.stringify({ queueScrollable, queueWheelState, queueRemaining, queueWheelAfter, queueWheelScrollTop }));
    await queuePanel.evaluate((element) => { element.scrollTop = 0; });
  }
  const composerWheelPoint = await activePage.locator(".composer").evaluate((form) => {
    const bounds = form.getBoundingClientRect();
    const scrollable = (element) => element.scrollHeight > element.clientHeight + 1;
    for (let y = Math.round(bounds.top + 5); y < bounds.bottom - 5; y += 4) {
      for (let x = Math.round(bounds.left + 20); x < bounds.right - 60; x += 20) {
        const element = document.elementFromPoint(x, y);
        if (!element || !form.contains(element)) continue;
        let blocked = false;
        for (let node = element; node && node !== form; node = node.parentElement) if (scrollable(node)) { blocked = true; break; }
        if (!blocked) return { x, y, tag: element.tagName, className: typeof element.className === "string" ? element.className : "" };
      }
    }
    return undefined;
  });
  assert.ok(composerWheelPoint, "Composer area has a point outside its scrollable children");
  await activePage.mouse.move(composerWheelPoint.x, composerWheelPoint.y);
  const composerWheelBefore = await activeConversation.evaluate((element) => element.scrollTop);
  await activePage.mouse.wheel(0, 120);
  await activePage.waitForTimeout(200);
  const composerWheelAfter = await activeConversation.evaluate((element) => element.scrollTop);
  assert.ok(composerWheelAfter > composerWheelBefore, JSON.stringify({ composerWheelBefore, composerWheelAfter, composerWheelPoint }));
  // A page of earlier messages keeps the message under the viewport in place.
  const messagesBeforeEarlierPage = activeMessages;
  const earlierPageAnchor = messagesBeforeEarlierPage.find((message) => message.role === "user" && message.content?.[0]?.text === "History question 6");
  assert.ok(earlierPageAnchor?.messageId, "The fixture carries the anchor message");
  delete activeSnapshot.session.messageSliceOffset;
  activeSnapshot.session.messageNumberOffset = 8;
  activeSnapshot.session.hasEarlierMessages = true;
  activeSnapshot.session.messages = messagesBeforeEarlierPage;
  activeSocket.send(JSON.stringify(activeSnapshot));
  await activePage.locator(".conversation-history-page > span").filter({ hasText: "8 earlier messages" }).waitFor();
  await activeConversation.evaluate((element, messageId) => {
    const target = element.querySelector(`.message-user[data-message-id="${messageId}"]`);
    element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - 120;
    element.dispatchEvent(new Event("scroll"));
  }, earlierPageAnchor.messageId);
  await activePage.waitForTimeout(150);
  await activeConversation.evaluate((element) => element.dispatchEvent(new Event("scroll")));
  await activePage.waitForTimeout(50);
  const earlierPageAnchorTop = await activePage.evaluate((messageId) => document.querySelector(`.message-user[data-message-id="${messageId}"]`).getBoundingClientRect().top, earlierPageAnchor.messageId);
  const earlierPageConversationTop = await activeConversation.evaluate((element) => element.getBoundingClientRect().top);
  assert.ok(earlierPageAnchorTop > earlierPageConversationTop, JSON.stringify({ earlierPageAnchorTop, earlierPageConversationTop }));
  const earlierPageMessages = [1, 2, 3, 4].map((index) => ({ role: index % 2 === 1 ? "user" : "assistant", content: [{ type: "text", text: `Earlier page message ${index}` }], timestamp: 100 + index, entryId: `earlier-page-${index}`, messageId: fixtureMessageId(900 + index) }));
  activeSnapshot.session.messageNumberOffset = 4;
  activeSnapshot.session.messages = [...earlierPageMessages, ...messagesBeforeEarlierPage];
  activeSocket.send(JSON.stringify(activeSnapshot));
  await activePage.getByText("Earlier page message 3", { exact: true }).waitFor();
  assert.equal(await activePage.getByText("Earlier page message", { exact: false }).count(), 4);
  await activePage.locator(".conversation-history-page > span").filter({ hasText: "4 earlier messages" }).waitFor();
  await activePage.waitForTimeout(200);
  const earlierPageAnchorAfterTop = await activePage.evaluate((messageId) => document.querySelector(`.message-user[data-message-id="${messageId}"]`).getBoundingClientRect().top, earlierPageAnchor.messageId);
  assert.ok(Math.abs(earlierPageAnchorAfterTop - earlierPageAnchorTop) <= 2, JSON.stringify({ earlierPageAnchorTop, earlierPageAnchorAfterTop }));
  activeSnapshot.session.messageNumberOffset = 0;
  activeSnapshot.session.hasEarlierMessages = false;
  activeSnapshot.session.messages = messagesBeforeEarlierPage;
  activeSocket.send(JSON.stringify(activeSnapshot));
  await activePage.locator(".conversation-history-page").waitFor({ state: "hidden" });
  await activePage.waitForTimeout(150);
  const optimisticQueueRow = activePage.locator(".queued-message").filter({ hasText: "Queued follow-up 1" });
  await optimisticQueueRow.getByRole("button", { name: "Make steering" }).click();
  await optimisticQueueRow.getByText("Steering", { exact: true }).waitFor({ timeout: 5000 });
  await optimisticQueueRow.getByRole("button", { name: "Make follow-up" }).click();
  await optimisticQueueRow.getByText("Follow-up", { exact: true }).waitFor({ timeout: 5000 });
  await activePage.waitForTimeout(700);
  const mergeFollowUps = activePage.getByRole("button", { name: "Merge follow-ups" });
  assert.equal(await mergeFollowUps.isEnabled(), true);
  await mergeFollowUps.click();
  await activePage.waitForFunction(() => document.querySelectorAll(".queued-message").length === 1);
  assert.equal(await mergeFollowUps.isDisabled(), true);
  const mergedQueueText = [2, 3, 4, 5, 6, 1].map((index) => `Queued follow-up ${index}`).join("\n\n");
  const activeTextarea = activePage.locator(".composer textarea");
  await activePage.getByRole("button", { name: "Edit queued message" }).click();
  await activePage.waitForFunction((expectedText) => document.querySelectorAll(".queued-message").length === 0 && document.querySelector(".composer textarea")?.value === expectedText, mergedQueueText);
  assert.equal(await activeTextarea.inputValue(), mergedQueueText);
  activeQueue = [{ id: "active-editable", mode: "followUp", text: "Edit this queued follow-up" }];
  activeQueueRevision += 1;
  activeSnapshot.session.queue = activeQueue;
  activeSnapshot.session.queueRevision = activeQueueRevision;
  activeSocket.send(JSON.stringify(activeSnapshot));
  await activePage.getByRole("button", { name: "Edit queued message" }).waitFor();
  await activeTextarea.fill("Existing composer draft");
  await activePage.getByRole("button", { name: "Edit queued message" }).click();
  const replaceDraftDialog = activePage.getByRole("dialog", { name: "Replace composer draft?" });
  await replaceDraftDialog.waitFor();
  assert.equal(await activeTextarea.inputValue(), "Existing composer draft");
  assert.equal(await activePage.locator(".queued-message").count(), 1);
  await replaceDraftDialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await activeTextarea.inputValue(), "Existing composer draft");
  assert.equal(await activePage.locator(".queued-message").count(), 1);
  await activePage.getByRole("button", { name: "Edit queued message" }).click();
  await activePage.getByRole("dialog", { name: "Replace composer draft?" }).getByRole("button", { name: "Replace draft" }).click();
  await activePage.waitForFunction(() => document.querySelectorAll(".queued-message").length === 0 && document.querySelector(".composer textarea")?.value === "Edit this queued follow-up");
  assert.equal(await activeTextarea.inputValue(), "Edit this queued follow-up");
  await activeTextarea.fill("Optimistic scheduling message");
  await activePage.getByTitle("Send follow-up").click();
  const schedulingRow = activePage.locator(".queued-message.pending").filter({ hasText: "Optimistic scheduling message" });
  await schedulingRow.getByText("Scheduling", { exact: true }).waitFor();
  assert.equal(await schedulingRow.getByRole("button").count(), 0);
  await activePage.waitForFunction(() => !document.querySelector(".queued-message.pending") && [...document.querySelectorAll(".queued-message:not(.pending) > strong")].some((element) => element.textContent === "Optimistic scheduling message"));
  activeMessages = [...activeMessages, { role: "assistant", content: [{ type: "toolCall", id: "active-late-call", name: "bash", arguments: { command: "echo late tool" } }], timestamp: 5700, entryId: "active-late-call-message", messageId: fixtureMessageId(activeMessages.length) }];
  activeSnapshot.session.messages = activeMessages;
  activeSocket.send(JSON.stringify(activeSnapshot));
  const lateRunningTool = activeRun.locator(".feed-tool-details").filter({ hasText: "echo late tool" }).last();
  await lateRunningTool.locator(":scope > summary").filter({ hasText: "echo late tool" }).waitFor();
  assert.equal(await lateRunningTool.getAttribute("open"), null);
  assert.match(await lateRunningTool.getAttribute("class"), /status-running/);
  const runningToolStyle = await lateRunningTool.evaluate((details) => {
    const item = details.closest(".feed-tool-item");
    const probe = document.createElement("span");
    probe.style.color = "var(--warning)";
    document.body.append(probe);
    const warning = getComputedStyle(probe).color;
    probe.remove();
    return { status: getComputedStyle(details.querySelector(".feed-tool-status")).color, itemBackground: getComputedStyle(item).backgroundColor, itemPadding: getComputedStyle(item).paddingLeft, itemShadow: getComputedStyle(item).boxShadow, warning };
  });
  assert.equal(runningToolStyle.status, runningToolStyle.warning);
  assert.equal(runningToolStyle.itemBackground, "rgba(0, 0, 0, 0)");
  assert.equal(runningToolStyle.itemPadding, "0px");
  assert.equal(runningToolStyle.itemShadow, "none");
  const lateToolTime = lateRunningTool.locator(".feed-tool-content > time:last-child");
  assert.equal(await lateToolTime.isVisible(), false);
  await lateRunningTool.locator(":scope > summary").click();
  await lateToolTime.waitFor();
  assert.equal(await lateToolTime.getAttribute("datetime"), new Date(5700).toISOString());
  await lateRunningTool.locator(":scope > summary").click();
  activeMessages = [...activeMessages, { role: "toolResult", toolCallId: "active-late-call", toolName: "bash", content: [{ type: "text", text: "Late tool completed" }], timestamp: 6800, entryId: "active-late-result", messageId: fixtureMessageId(activeMessages.length) }];
  activeSnapshot.session.messages = activeMessages;
  activeSocket.send(JSON.stringify(activeSnapshot));
  await lateRunningTool.locator(".feed-tool-status").filter({ hasText: "Completed" }).waitFor();
  assert.match(await lateRunningTool.getAttribute("class"), /status-completed/);
  assert.notEqual(await lateRunningTool.locator(".feed-tool-status").evaluate((element) => getComputedStyle(element).color), runningToolStyle.warning);
  assert.equal(await lateRunningTool.getAttribute("open"), null);
  assert.equal(await lateToolTime.getAttribute("datetime"), new Date(6800).toISOString());
  await lateRunningTool.locator(":scope > summary").click();
  await lateToolTime.waitFor();
  assert.equal(await lateToolTime.textContent(), await activePage.evaluate(() => { const date = new Date(6800); const pad = (value) => String(value).padStart(2, "0"); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`; }));
  assert.equal(await lateRunningTool.locator(":scope > summary time").count(), 0);
  await lateRunningTool.locator(":scope > summary").click();
  activeMessages = [...activeMessages, { role: "assistant", content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }], stopReason: "stop", timestamp: 7000, entryId: "image-only-answer", messageId: fixtureMessageId(activeMessages.length) }];
  activeSnapshot.session.messages = activeMessages;
  activeSocket.send(JSON.stringify(activeSnapshot));
  const imageOnlyAnswer = activePage.locator('[data-entry-id="image-only-answer"]');
  await imageOnlyAnswer.locator(".feed-text-actions > time").waitFor();
  assert.equal(await imageOnlyAnswer.locator(".feed-text-actions > time").getAttribute("datetime"), new Date(7000).toISOString());
  activeSnapshot.session.isStreaming = false;
  activeSnapshot.session.isIdle = true;
  activeSocket.send(JSON.stringify(activeSnapshot));
  await activePage.waitForFunction(() => document.querySelectorAll(".run-collapse.active").length === 0);
  const settledActiveRun = activePage.locator(".run-collapse:not(.active)").last();
  await settledActiveRun.locator(":scope > summary").filter({ hasText: "用时" }).waitFor();
  assert.equal(await settledActiveRun.getAttribute("open"), null);
  await activePage.locator(".composer textarea").fill("Draft survives reconnect");
  await activePage.locator(".conversation").evaluate((element) => { element.scrollTop = 40; });
  const scrollBeforeReconnect = await activePage.locator(".conversation").evaluate((element) => element.scrollTop);
  await activeSocket.close({ code: 1011, reason: "Browser disconnect fixture" });
  const reconnectingStatus = activePage.locator(".chat-title .status-dot").filter({ hasText: "Reconnecting…" });
  await reconnectingStatus.waitFor();
  assert.equal((await reconnectingStatus.getAttribute("class")).includes("error"), false);
  await activePage.locator(".chat-title .status-dot").filter({ hasText: "AI is working" }).waitFor();
  assert.equal(await activePage.locator(".composer textarea").inputValue(), "Draft survives reconnect");
  assert.equal(await activePage.locator(".conversation").evaluate((element) => element.scrollTop), scrollBeforeReconnect);
  await activeSocket.close({ code: 1008, reason: "Browser disconnect fixture" });
  const disconnectedStatus = activePage.locator(".chat-title .status-dot.error").filter({ hasText: "Disconnected" });
  await disconnectedStatus.waitFor();
  const disconnectedStyle = await disconnectedStatus.evaluate((element) => ({ border: getComputedStyle(element).borderStyle, background: getComputedStyle(element).backgroundColor, color: getComputedStyle(element).color, light: getComputedStyle(element.querySelector("i")).backgroundColor }));
  assert.equal(disconnectedStyle.border, "solid");
  assert.notEqual(disconnectedStyle.background, "rgba(0, 0, 0, 0)");
  assert.equal(disconnectedStyle.light, disconnectedStyle.color);
  await activePage.setViewportSize({ width: 390, height: 844 });
  const disconnectedMobileLayout = await disconnectedStatus.evaluate((element) => { const status = element.getBoundingClientRect(); const light = element.querySelector("i").getBoundingClientRect(); return { viewportWidth: document.documentElement.clientWidth, statusLeft: status.left, statusRight: status.right, lightLeft: light.left, lightRight: light.right, overflow: getComputedStyle(element).overflow }; });
  assert.ok(disconnectedMobileLayout.statusLeft >= 0 && disconnectedMobileLayout.statusRight <= disconnectedMobileLayout.viewportWidth);
  assert.ok(disconnectedMobileLayout.lightLeft >= disconnectedMobileLayout.statusLeft && disconnectedMobileLayout.lightRight <= disconnectedMobileLayout.statusRight);
  assert.equal(disconnectedMobileLayout.overflow, "visible");
  await activePage.close();
  const hiddenReasoningPage = await page.context().newPage();
  await hiddenReasoningPage.addInitScript(() => { window.localStorage.setItem("pi-ark-appearance", JSON.stringify({ theme: "ark-dark", hideReasoning: true, markdownLineBreaks: true, fontScale: 1 })); });
  await hiddenReasoningPage.routeWebSocket(/\/ws\/agent\//, (webSocket) => {
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      let payload;
      try { payload = JSON.parse(String(message)); } catch { webSocket.send(message); return; }
      if (payload.type !== "snapshot") { webSocket.send(message); return; }
      payload.session.isStreaming = true;
      payload.session.isIdle = false;
      payload.session.messages = withFixtureMessageIds([
        { role: "user", content: [{ type: "text", text: "Hide reasoning browser turn" }], timestamp: 1000, entryId: "hidden-reasoning-user" },
        { role: "assistant", content: [{ type: "thinking", thinking: "This reasoning must stay hidden" }, { type: "toolCall", id: "hidden-reasoning-call", name: "bash", arguments: { command: "echo hidden reasoning" } }], timestamp: 2000, entryId: "hidden-reasoning-assistant" },
        { role: "toolResult", toolCallId: "orphan-result-call", toolName: "lookup", content: [{ type: "text", text: "Standalone result" }], timestamp: 2100, entryId: "hidden-standalone-result" },
      ]);
      webSocket.send(JSON.stringify(payload));
    });
  });
  await hiddenReasoningPage.goto(page.url());
  await hiddenReasoningPage.locator(".run-collapse.active").waitFor();
  assert.equal(await hiddenReasoningPage.getByText("Reasoning", { exact: true }).count(), 0);
  assert.equal(await hiddenReasoningPage.getByText("This reasoning must stay hidden", { exact: true }).count(), 0);
  const hiddenReasoningTool = hiddenReasoningPage.locator(".feed-tool-details").filter({ hasText: "echo hidden reasoning" });
  await hiddenReasoningTool.locator(".feed-tool-status").filter({ hasText: "Running" }).waitFor();
  assert.equal(await hiddenReasoningTool.getAttribute("open"), null);
  const standaloneResult = hiddenReasoningPage.locator(".feed-tool-details.status-result").filter({ hasText: "Standalone result" });
  await standaloneResult.waitFor();
  assert.equal(await standaloneResult.locator(".feed-tool-status").evaluate((element) => { const probe = document.createElement("span"); probe.style.color = "var(--info)"; document.body.append(probe); const expected = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(element).color === expected; }), true);
  assert.equal(await hiddenReasoningPage.locator(".feed-text-footer").count(), 0);
  await hiddenReasoningPage.evaluate(() => window.localStorage.removeItem("pi-ark-appearance"));
  await hiddenReasoningPage.close();
  const interruptedPage = await page.context().newPage();
  await interruptedPage.routeWebSocket(/\/ws\/agent\//, (webSocket) => {
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      let payload;
      try { payload = JSON.parse(String(message)); } catch { webSocket.send(message); return; }
      if (payload.type !== "snapshot") { webSocket.send(message); return; }
      payload.session.isStreaming = false;
      payload.session.isIdle = true;
      payload.session.rollbackEntryId = "interrupted-result";
      payload.session.messages = withFixtureMessageIds([
        { role: "user", content: [{ type: "text", text: "Interrupted browser turn" }], timestamp: 1000, entryId: "interrupted-user" },
        { role: "assistant", content: [{ type: "text", text: "Reading a file" }, { type: "toolCall", id: "interrupted-read-call", name: "read", arguments: { path: "README.md" } }], timestamp: 2000, entryId: "interrupted-call" },
        { role: "toolResult", toolCallId: "interrupted-read-call", toolName: "read", content: [{ type: "text", text: "Hidden until the result frame opens" }], isError: true, timestamp: 3000, entryId: "interrupted-result" },
      ]);
      webSocket.send(JSON.stringify(payload));
    });
  });
  await interruptedPage.goto(page.url());
  const interruptedWarning = interruptedPage.getByRole("status").filter({ hasText: "Response interrupted" });
  await interruptedWarning.waitFor();
  assert.equal((await interruptedWarning.textContent())?.trim(), "Response interrupted");
  assert.ok((await interruptedWarning.boundingBox()).height <= 34);
  const interruptedUser = interruptedPage.locator(".feed-user").filter({ hasText: "Interrupted browser turn" });
  assert.equal(await interruptedUser.getByRole("button", { name: "Roll back latest message" }).count(), 1);
  const interruptedRun = interruptedPage.locator(".run-collapse");
  assert.equal(await interruptedRun.count(), 1);
  assert.equal(await interruptedRun.getAttribute("open"), null);
  const interruptedResult = interruptedRun.locator(".feed-tool-item");
  const interruptedResultContent = interruptedResult.getByText("Hidden until the result frame opens", { exact: true });
  assert.equal(await interruptedResultContent.isVisible(), false);
  await interruptedRun.locator(":scope > summary").click();
  assert.equal(await interruptedResult.count(), 1);
  await interruptedRun.getByText("Reading a file", { exact: true }).waitFor();
  const interruptedExecution = interruptedResult.locator(".feed-tool-details");
  assert.match(await interruptedExecution.getAttribute("class"), /status-failed/);
  assert.equal(await interruptedExecution.locator(".feed-tool-status").evaluate((element) => { const probe = document.createElement("span"); probe.style.color = "var(--danger)"; document.body.append(probe); const expected = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(element).color === expected; }), true);
  assert.equal(await interruptedExecution.getAttribute("open"), null);
  assert.equal(await interruptedExecution.locator(":scope > summary code").textContent(), "README.md");
  assert.equal(await interruptedResultContent.isVisible(), false);
  await interruptedExecution.locator(":scope > summary").click();
  assert.match(await interruptedExecution.locator(".feed-source-links").textContent(), /Call.*Result/);
  await interruptedResultContent.waitFor();
  await interruptedPage.close();
  let currentUrl = new URL(page.url());
  assert.equal(currentUrl.searchParams.get("page"), "agent");
  assert.ok(currentUrl.searchParams.get("workspace"));
  assert.ok(currentUrl.searchParams.get("session"));
  const linkedWorkspace = currentUrl.searchParams.get("workspace");
  const linkedSession = currentUrl.searchParams.get("session");
  await page.evaluate(async (workspaceId) => {
    const settingsUrl = new URL("api/settings/preferences", document.baseURI);
    const current = await fetch(settingsUrl).then((response) => response.json());
    const response = await fetch(settingsUrl, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ files: { ...current.files, maxPreviewSizeMb: 1 } }) });
    if (!response.ok) throw new Error(`Cannot configure browser file fixture: ${response.status}`);
  }, linkedWorkspace);
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Files" }).click();
  await page.locator(".file-browser").waitFor();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseOrigin });
  currentUrl = new URL(page.url());
  assert.equal(currentUrl.searchParams.get("page"), "files");
  assert.equal(currentUrl.searchParams.get("workspace"), linkedWorkspace);
  assert.equal(currentUrl.searchParams.get("session"), linkedSession);
  const fileWorkspaceBox = await page.locator(".file-workspace").boundingBox();
  const breadcrumbBox = await page.locator(".breadcrumbs").boundingBox();
  const fileBrowserBefore = await page.locator(".file-browser").boundingBox();
  const fileViewerBox = await page.locator(".file-viewer").boundingBox();
  const fileSeparator = await page.getByRole("separator", { name: "Resize file browser" }).boundingBox();
  assert.ok(fileWorkspaceBox && breadcrumbBox && fileBrowserBefore && fileViewerBox && fileSeparator);
  assert.ok(Math.abs(breadcrumbBox.x - fileWorkspaceBox.x) <= 0.5 && Math.abs(breadcrumbBox.width - fileWorkspaceBox.width) <= 0.5);
  assert.ok(fileBrowserBefore.y >= breadcrumbBox.y + breadcrumbBox.height - 0.5 && fileViewerBox.y >= breadcrumbBox.y + breadcrumbBox.height - 0.5);
  await page.mouse.move(fileSeparator.x + fileSeparator.width / 2, fileSeparator.y + 120);
  await page.mouse.down();
  await page.mouse.move(fileSeparator.x + fileSeparator.width / 2 + 70, fileSeparator.y + 120, { steps: 6 });
  await page.mouse.up();
  const fileBrowserAfter = await page.locator(".file-browser").boundingBox();
  const savedFileBrowserWidth = Number(await page.evaluate(() => localStorage.getItem("pi-ark-files-browser-width")));
  assert.ok(fileBrowserAfter && fileBrowserAfter.width > fileBrowserBefore.width + 50);
  assert.ok(Math.abs(savedFileBrowserWidth - fileBrowserAfter.width) <= 1);
  const firstFileEntry = page.locator(".file-row-shell").first();
  const firstEntryPath = await firstFileEntry.getAttribute("data-entry-path");
  const workspaceAbsolutePath = await page.locator(".page-header p").textContent();
  assert.ok(firstEntryPath && workspaceAbsolutePath);
  await firstFileEntry.locator(".file-row-actions").click();
  await page.getByRole("menuitem", { name: "Copy path", exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${workspaceAbsolutePath.replace(/[\\/]+$/, "")}/${firstEntryPath}`);
  await page.getByRole("menuitem", { name: "Copy relative path", exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), firstEntryPath);
  await page.keyboard.press("Escape");
  const directoryEntry = page.locator('.file-row-shell[data-entry-type="directory"]').first();
  assert.ok(await directoryEntry.count() > 0);
  const directoryPath = await directoryEntry.getAttribute("data-entry-path");
  await directoryEntry.locator(".file-row").click();
  const parentRow = page.getByRole("button", { name: /Up one level/ });
  await parentRow.waitFor();
  assert.equal(await parentRow.isEnabled(), true);
  assert.ok(await page.locator(".breadcrumbs span").count() > 0);
  await parentRow.click();
  assert.equal(await parentRow.isDisabled(), true);
  await page.waitForFunction((path) => [...document.querySelectorAll(".file-row-shell")].some((element) => element.getAttribute("data-entry-path") === path), directoryPath);
  const readableFile = page.locator('.file-row-shell[data-entry-type="file"]').first();
  assert.ok(await readableFile.count() > 0);
  const readablePath = await readableFile.getAttribute("data-entry-path");
  await readableFile.locator(".file-row").click();
  await page.locator(".viewer-title").waitFor();
  assert.equal((await page.locator(".viewer-title span").textContent())?.trim(), readablePath);
  assert.equal(await page.locator(".viewer-title-actions a").count(), 1);
  const filesFixture = page.locator(`.file-row-shell[data-entry-path="${filesFixtureName}"]`);
  await filesFixture.locator(".file-row").click();
  const imageEntry = page.locator(`.file-row-shell[data-entry-path="${filesFixtureName}/preview.png"]`);
  await imageEntry.locator(".file-row").click();
  const previewImage = page.locator('.image-view img[alt="preview.png"]');
  await previewImage.waitFor();
  assert.equal(await previewImage.evaluate((image) => image.naturalWidth), 1);
  const filesViewport = page.viewportSize();
  const hideDirectory = page.getByRole("button", { name: "Hide directory", exact: true });
  assert.equal(await hideDirectory.isVisible(), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await hideDirectory.waitFor();
  assert.equal(await hideDirectory.getAttribute("aria-expanded"), "true");
  const mobileViewer = page.locator(".file-viewer");
  const expandedPreview = await mobileViewer.boundingBox();
  const mobileDirectory = await page.locator(".file-browser").boundingBox();
  const previewUrl = page.url();
  await hideDirectory.click();
  await page.locator(".file-browser").waitFor({ state: "hidden" });
  const showDirectory = page.getByRole("button", { name: "Show directory", exact: true });
  assert.equal(await showDirectory.getAttribute("aria-expanded"), "false");
  const collapsedPreview = await mobileViewer.boundingBox();
  assert.ok(expandedPreview && mobileDirectory && collapsedPreview && collapsedPreview.height >= expandedPreview.height + mobileDirectory.height - 1);
  assert.equal(page.url(), previewUrl);
  assert.equal(await previewImage.isVisible(), true);
  await showDirectory.click();
  await imageEntry.waitFor();
  assert.equal(await hideDirectory.getAttribute("aria-expanded"), "true");
  await page.setViewportSize(filesViewport);
  await imageEntry.locator(".file-row-actions").click();
  assert.equal(await page.getByRole("menuitem", { name: "Download", exact: true }).count(), 1);
  await page.keyboard.press("Escape");
  const unicodeEntry = page.locator(`.file-row-shell[data-entry-path="${filesFixtureName}/报告 (final).txt"]`);
  await unicodeEntry.locator(".file-row-actions").click();
  const unicodeDownloadPromise = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Download", exact: true }).click();
  assert.equal((await unicodeDownloadPromise).suggestedFilename(), "报告 (final).txt");
  const oversizedEntry = page.locator(`.file-row-shell[data-entry-path="${filesFixtureName}/oversized.bin"]`);
  await oversizedEntry.locator(".file-row").click();
  await page.getByRole("heading", { name: "Preview unavailable" }).waitFor();
  assert.match(await page.locator(".viewer-placeholder p").textContent(), /1 MB preview limit/);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download file", exact: true }).click();
  const oversizedDownload = await downloadPromise;
  assert.equal(oversizedDownload.suggestedFilename(), "oversized.bin");
  await page.reload();
  await page.locator(".file-browser").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("page"), "files");
  const persistedFileBrowser = await page.locator(".file-browser").boundingBox();
  assert.ok(persistedFileBrowser && Math.abs(persistedFileBrowser.width - savedFileBrowserWidth) <= 1);
  await page.locator(".session-list-item").first().waitFor();
  assert.equal(await page.locator(".session-list-item.active").count(), 0);
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Agent" }).click();
  await page.waitForFunction(() => new URL(window.location.href).searchParams.get("page") === "agent");
  await page.locator(".composer .composer-model .ark-select").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("page"), "agent");
  assert.equal(await page.locator(".chat-runtime-bar").count(), 0);
  assert.equal(await page.locator(".composer .composer-thinking .ark-select").count(), 1);
  const headerOrder = await page.locator(".chat-header").evaluate((header) => { const title = header.querySelector(".chat-title h2").getBoundingClientRect(); const rename = header.querySelector('[title="Rename session"]').getBoundingClientRect(); const status = header.querySelector(".status-dot").getBoundingClientRect(); const context = header.querySelector(".chat-context-usage").getBoundingClientRect(); const info = header.querySelector('[title="Session information"]').getBoundingClientRect(); return { titleX: title.x, titleRight: title.right, renameX: rename.x, statusX: status.x, contextX: context.x, infoX: info.x }; });
  assert.ok(headerOrder.titleX < headerOrder.renameX && headerOrder.renameX < headerOrder.statusX);
  assert.ok(headerOrder.renameX - headerOrder.titleRight >= 3 && headerOrder.renameX - headerOrder.titleRight <= 8, JSON.stringify(headerOrder));
  assert.ok(headerOrder.contextX < headerOrder.infoX);
  assert.match((await page.locator(".chat-context-usage").textContent()) || "", /^(?:\d+(?:\.\d+)?%|—)$/);
  await page.getByText("Final browser answer", { exact: true }).waitFor();
  assert.equal(await page.locator(".message-markdown").filter({ hasText: "Final browser answer" }).count(), 1);
  const browserFinalMessage = page.locator(".feed-ai-message").filter({ hasText: "Final browser answer" });
  const browserFinalMessageId = await browserFinalMessage.getAttribute("data-message-id");
  assert.match(browserFinalMessageId, /^m[0-9a-z]{6}$/);
  const firstUserMessage = page.locator(".message-user").first();
  assert.equal((await firstUserMessage.locator(".feed-user-label").textContent()).trim(), "User");
  const feedAlignment = await page.locator(".conversation-content").evaluate((conversation) => { const user = conversation.querySelector(".message-user").getBoundingClientRect(); const userHeader = conversation.querySelector(".message-user > .feed-user-header").getBoundingClientRect(); const userContent = conversation.querySelector(".message-user > .feed-message-content").getBoundingClientRect(); const aiHeader = conversation.querySelector(".ai-turn-header").getBoundingClientRect(); const aiContent = conversation.querySelector(".ai-feed-segment.start > .ai-feed-content").getBoundingClientRect(); return { userX: user.x, userHeaderX: userHeader.x, userContentX: userContent.x, aiHeaderX: aiHeader.x, aiContentX: aiContent.x }; });
  assert.ok(Math.abs(feedAlignment.userHeaderX - feedAlignment.userContentX) <= 1);
  assert.ok(feedAlignment.userContentX - feedAlignment.userX >= 6);
  assert.ok(Math.abs(feedAlignment.userContentX - feedAlignment.aiContentX) <= 1);
  assert.ok(Math.abs(feedAlignment.aiHeaderX - feedAlignment.aiContentX) <= 1);
  const runAlignment = await page.locator(".conversation-content").evaluate((conversation) => { const content = conversation.getBoundingClientRect(); const style = getComputedStyle(conversation); const contentLeft = content.left + Number.parseFloat(style.paddingLeft); const run = conversation.querySelector(".ai-feed-content > .run-collapse")?.getBoundingClientRect(); return run ? Math.abs(run.left - contentLeft) : undefined; });
  assert.ok(runAlignment === undefined || runAlignment <= 1);
  assert.equal(await browserFinalMessage.locator(".feed-text-meta").count(), 1);
  await browserFinalMessage.getByRole("button", { name: `Hide information for AI message ${browserFinalMessageId}` }).click();
  assert.equal(await browserFinalMessage.locator(".feed-text-meta").count(), 0);
  assert.equal(await browserFinalMessage.getByRole("button", { name: "Copy Markdown" }).count(), 1);
  assert.equal(await browserFinalMessage.getByRole("button", { name: "Fork session" }).count(), 1);
  const finalMessageTime = browserFinalMessage.locator(".feed-text-actions > time");
  assert.equal(await finalMessageTime.getAttribute("datetime"), new Date(sessionFixture.getBranch().at(-1).message.timestamp).toISOString());
  assert.match(await finalMessageTime.textContent(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  const timeCheckViewport = page.viewportSize();
  for (const viewport of [timeCheckViewport, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    const layout = await browserFinalMessage.locator(".feed-text-actions").evaluate((actions) => { const row = actions.getBoundingClientRect(); const time = actions.querySelector("time").getBoundingClientRect(); const copy = actions.querySelector("button").getBoundingClientRect(); return { rowLeft: row.left, rowRight: row.right, timeLeft: time.left, timeRight: time.right, timeMiddle: time.y + time.height / 2, copyLeft: copy.left, copyMiddle: copy.y + copy.height / 2, viewport: document.documentElement.clientWidth }; });
    assert.ok(Math.abs(layout.rowLeft - layout.timeLeft) <= 1, JSON.stringify(layout));
    assert.ok(layout.timeRight < layout.copyLeft && Math.abs(layout.timeMiddle - layout.copyMiddle) <= 1, JSON.stringify(layout));
    assert.ok(layout.rowLeft >= 0 && layout.rowRight <= layout.viewport, JSON.stringify(layout));
  }
  await page.setViewportSize(timeCheckViewport);
  assert.equal(await browserFinalMessage.getByRole("button", { name: `Show information for AI message ${browserFinalMessageId}` }).count(), 1);
  assert.equal(await browserFinalMessage.getByRole("button", { name: /Copy internal link/ }).count(), 0);
  const finalAiSegment = browserFinalMessage.locator("xpath=ancestor::div[contains(@class,'ai-feed-segment')]");
  assert.equal(await finalAiSegment.locator(":scope > .ai-turn-header").count(), 0);
  assert.equal(await page.locator(".conversation-content .ai-turn-header").count(), 1);
  assert.equal(await page.locator(".conversation-content .ai-turn-label").textContent(), "AI");
  assert.equal(await page.locator(".conversation-content .ai-turn-header button").count(), 0);
  const foldedToolTurn = page.locator(".run-collapse").filter({ hasText: "用时" }).last();
  await foldedToolTurn.locator(":scope > summary").filter({ hasText: "用时" }).waitFor();
  assert.notEqual(await foldedToolTurn.getAttribute("open"), null);
  await foldedToolTurn.locator(":scope > summary").click();
  assert.equal(await foldedToolTurn.getAttribute("open"), null);
  await foldedToolTurn.locator(":scope > summary").click();
  assert.notEqual(await foldedToolTurn.getAttribute("open"), null);
  const browserToolRows = foldedToolTurn.locator(".feed-tool-item");
  assert.equal(await browserToolRows.count(), 1);
  const browserToolAssistant = foldedToolTurn.locator(".feed-source-message").filter({ hasText: "Checking the browser fixture" });
  await browserToolAssistant.getByText("Checking the browser fixture", { exact: true }).waitFor();
  const browserToolAssistantId = await browserToolAssistant.getAttribute("data-message-id");
  assert.equal(await browserToolAssistant.locator(".feed-text-meta").count(), 0);
  await browserToolAssistant.getByRole("button", { name: `Show information for AI message ${browserToolAssistantId}` }).click();
  assert.equal((await browserToolAssistant.locator(".feed-text-meta > .feed-source-links").textContent()).trim(), "AI");
  const browserToolResult = browserToolRows.first();
  const browserToolExecution = browserToolResult.locator(".feed-tool-details");
  assert.match(await browserToolExecution.locator(":scope > summary").textContent(), /read.*README\.md.*Completed/);
  assert.notEqual(await browserToolExecution.getAttribute("open"), null);
  await browserToolExecution.locator(":scope > summary").click();
  assert.equal(await browserToolExecution.getAttribute("open"), null);
  const browserToolResultContent = browserToolResult.getByText("Browser fixture tool result", { exact: true });
  assert.equal(await browserToolResultContent.isVisible(), false);
  await browserToolExecution.locator(":scope > summary").click();
  const browserToolSource = browserToolExecution.locator("xpath=ancestor::article[1]");
  const browserToolMessageId = await browserToolSource.getAttribute("data-message-id");
  const browserToolResultId = await browserToolSource.locator(".message-inline-anchor").getAttribute("data-message-id");
  assert.match(browserToolMessageId, /^m[0-9a-z]{6}$/);
  assert.match(browserToolResultId, /^m[0-9a-z]{6}$/);
  assert.match(await browserToolExecution.locator(".feed-source-links").textContent(), /Call.*Result/);
  await browserToolResultContent.waitFor();
  const browserToolTime = browserToolExecution.locator(".feed-tool-content > time:last-child");
  await browserToolTime.waitFor();
  const browserToolTimestamp = sessionFixture.getBranch().find((entry) => entry.type === "message" && entry.message.role === "toolResult").message.timestamp;
  assert.equal(await browserToolTime.getAttribute("datetime"), new Date(browserToolTimestamp).toISOString());
  assert.match(await browserToolTime.textContent(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(await browserToolExecution.locator(":scope > summary time").count(), 0);
  await foldedToolTurn.locator(":scope > summary").click();
  await browserFinalMessage.getByRole("button", { name: `Show information for AI message ${browserFinalMessageId}` }).click();
  const finalFooter = browserFinalMessage.locator(".feed-text-meta");
  await finalFooter.getByText("gpt-5.6-sol", { exact: true }).waitFor();
  const finalMetrics = await finalFooter.locator(".feed-text-metrics span").allTextContents();
  assert.ok(finalMetrics.some((metric) => /^Context \d+(?:\.\d+)?%$/.test(metric)));
  assert.ok(finalMetrics.some((metric) => /^I\/[\d.]+[A-Za-z]* O\/[\d.]+[A-Za-z]*$/.test(metric)));
  assert.equal(finalMetrics.some((metric) => metric.includes("Input ") || metric.includes("Output ") || /^Context .*\//.test(metric)), false);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseOrigin });
  const footerActionButtons = browserFinalMessage.locator(".feed-text-actions button");
  assert.deepEqual(await footerActionButtons.allTextContents(), Array(await footerActionButtons.count()).fill(""));
  const footerTooltips = await footerActionButtons.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-tooltip")));
  assert.ok(footerTooltips.includes("Copy Markdown"));
  assert.ok(footerTooltips.includes("Fork session"));
  await page.getByTitle("Session information").click();
  const sessionInfoPanel = page.locator(".session-info-panel");
  await assertSessionInfoActions(sessionInfoPanel);
  const retentionRow = sessionInfoPanel.locator("dl > div").filter({ hasText: "Cache retention" });
  assert.match(await retentionRow.innerText(), /Default/);
  await retentionRow.getByRole("button", { name: "long", exact: true }).click();
  await retentionRow.getByText("Session override", { exact: true }).waitFor();
  assert.equal(await retentionRow.locator('button[aria-pressed="true"]').innerText(), "long");
  await sessionInfoPanel.getByRole("button", { name: "Copy session URL" }).click();
  await sessionInfoPanel.getByRole("button", { name: "Session URL copied", exact: true }).waitFor();
  await assertSessionInfoActions(sessionInfoPanel);
  await sessionInfoPanel.screenshot({ path: join(screenshots, "session-information-desktop.png") });
  const copiedSessionUrl = await page.evaluate(() => navigator.clipboard.readText());
  const copiedSessionTarget = new URL(copiedSessionUrl);
  assert.equal(copiedSessionTarget.searchParams.get("page"), "agent");
  assert.equal(copiedSessionTarget.searchParams.get("workspace"), linkedWorkspace);
  assert.equal(copiedSessionTarget.searchParams.get("session"), linkedSession);
  const sessionInfoViewport = page.viewportSize();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= 1);
    const copySessionButton = sessionInfoPanel.getByRole("button", { name: "Copy session URL", exact: true });
    await copySessionButton.waitFor();
    await assertSessionInfoActions(sessionInfoPanel);
    await copySessionButton.click();
    await sessionInfoPanel.getByRole("button", { name: "Session URL copied", exact: true }).waitFor();
    await assertSessionInfoActions(sessionInfoPanel);
    await sessionInfoPanel.screenshot({ path: join(screenshots, `session-information-${width}.png`) });
  }
  await page.setViewportSize(sessionInfoViewport);
  await page.getByTitle("Session information").click();
  const sessionHeaderButtons = page.locator(".sessions-section .sidebar-header-actions > button");
  assert.deepEqual(await sessionHeaderButtons.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))), ["Show archived sessions", "Open Pi-Ark session link", "New session group", "New session"]);
  const activeSessionRow = page.locator(".session-list-item.active").first();
  assert.match(await activeSessionRow.locator(".session-open").getAttribute("title"), /^Last Updated: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.ok((await activeSessionRow.boundingBox()).height <= 33);
  assert.equal(await activeSessionRow.locator(".session-open small").count(), 0);
  await sessionHeaderButtons.nth(2).click();
  const createGroupDialog = page.getByRole("dialog", { name: "Create session group" });
  await createGroupDialog.waitFor();
  await createGroupDialog.getByRole("button", { name: "Cancel" }).click();
  const notebookButton = page.getByRole("button", { name: "Notebook", exact: true });
  await notebookButton.click();
  await page.getByRole("heading", { name: "Notebook", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("page"), "notebook");
  const notebook = page.getByLabel("Workspace notebook");
  await notebook.fill("Browser notebook note");
  await page.locator(".notebook-status").getByText("Saving", { exact: true }).waitFor();
  await page.locator(".notebook-status").getByText("Saved", { exact: true }).waitFor();
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByText("Final browser answer", { exact: true }).waitFor();
  await notebookButton.click();
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Workspace notebook"]')?.value === "Browser notebook note");
  assert.equal(await page.getByLabel("Workspace notebook").inputValue(), "Browser notebook note");
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByText("Final browser answer", { exact: true }).waitFor();
  await page.locator(".session-list-item.active .row-menu-trigger").first().click();
  await page.getByRole("button", { name: "Copy session link", exact: true }).click();
  const copiedInternalSessionLink = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copiedInternalSessionLink, `pi-ark://workspace/${encodeURIComponent(linkedWorkspace)}/session/${encodeURIComponent(linkedSession)}`);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open Pi-Ark session link" }).click();
  const linkDialog = page.getByRole("dialog", { name: "Open session link" });
  await assertDialogChrome(linkDialog, { input: true });
  await linkDialog.getByLabel("Pi-Ark session link").fill(copiedInternalSessionLink);
  await linkDialog.getByRole("button", { name: "Open session" }).click();
  await linkDialog.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Show archived sessions" }).click();
  await page.locator(".archived-sessions").waitFor();
  await page.getByRole("button", { name: "Hide archived sessions" }).click();
  assert.equal(await page.locator(".archived-sessions").count(), 0);
  const finalMessage = browserFinalMessage;
  const latestUserMessage = page.locator(".feed-user.message-user").filter({ hasText: "Browser folding check" });
  const userBandStyle = await latestUserMessage.evaluate((element) => { const style = getComputedStyle(element); const box = element.getBoundingClientRect(); const content = element.closest(".conversation-content"); const contentBox = content.getBoundingClientRect(); const contentStyle = getComputedStyle(content); const contentLeft = contentBox.left + Number.parseFloat(contentStyle.paddingLeft); const contentRight = contentBox.right - Number.parseFloat(contentStyle.paddingRight); const avatar = element.querySelector(".feed-user-avatar"); const aiAvatar = element.parentElement.querySelector(".ai-turn-avatar"); const aiLabel = element.parentElement.querySelector(".ai-turn-label"); return { background: style.backgroundColor, conversation: getComputedStyle(element.closest(".conversation")).backgroundColor, borderTop: style.borderTopStyle, borderRight: style.borderRightStyle, borderBottom: style.borderBottomStyle, borderLeft: style.borderLeftStyle, radius: Number.parseFloat(style.borderRadius), shadow: style.boxShadow, marginTop: Number.parseFloat(style.marginTop), marginBottom: Number.parseFloat(style.marginBottom), paddingTop: Number.parseFloat(style.paddingTop), paddingRight: Number.parseFloat(style.paddingRight), paddingBottom: Number.parseFloat(style.paddingBottom), paddingLeft: Number.parseFloat(style.paddingLeft), leftDelta: Math.abs(box.left - contentLeft), rightDelta: Math.abs(box.right - contentRight), userAvatarSize: avatar.getBoundingClientRect().width, aiAvatarSize: aiAvatar.getBoundingClientRect().width, userColor: getComputedStyle(avatar).color, aiColor: getComputedStyle(aiAvatar).color, userLabelSize: Number.parseFloat(getComputedStyle(element.querySelector(".feed-user-label")).fontSize), aiLabelSize: Number.parseFloat(getComputedStyle(aiLabel).fontSize) }; });
  assert.notEqual(userBandStyle.background, userBandStyle.conversation);
  assert.equal(userBandStyle.borderTop, "solid");
  assert.equal(userBandStyle.borderBottom, "solid");
  assert.equal(userBandStyle.borderRight, "none");
  assert.equal(userBandStyle.borderLeft, "none");
  assert.equal(userBandStyle.radius, 0);
  assert.equal(userBandStyle.shadow, "none");
  assert.ok(userBandStyle.marginTop >= 20 && userBandStyle.marginBottom >= 19);
  assert.ok(userBandStyle.paddingTop >= 18 && userBandStyle.paddingBottom >= 16);
  assert.ok(userBandStyle.paddingLeft >= 6 && userBandStyle.paddingRight >= 6);
  assert.ok(userBandStyle.leftDelta <= 0.5 && userBandStyle.rightDelta <= 0.5);
  assert.ok(userBandStyle.userAvatarSize >= 29 && userBandStyle.aiAvatarSize >= 29);
  assert.ok(userBandStyle.userLabelSize >= 12 && userBandStyle.aiLabelSize >= 12);
  assert.notEqual(userBandStyle.userColor, userBandStyle.aiColor);
  const themeUserPalettes = await latestUserMessage.evaluate((element) => {
    const root = document.documentElement;
    const originalTheme = root.dataset.theme;
    const palettes = ["ark-dark", "graphite", "midnight", "paper", "snow"].map((theme) => {
      root.dataset.theme = theme;
      const style = getComputedStyle(element);
      return { theme, background: style.backgroundColor, conversation: getComputedStyle(element.closest(".conversation")).backgroundColor, separator: style.borderTopColor, user: getComputedStyle(element.querySelector(".feed-user-avatar")).color, ai: getComputedStyle(element.parentElement.querySelector(".ai-turn-avatar")).color };
    });
    root.dataset.theme = originalTheme;
    return palettes;
  });
  for (const palette of themeUserPalettes) {
    assert.notEqual(palette.background, palette.conversation, `${palette.theme} user background`);
    assert.notEqual(palette.separator, palette.background, `${palette.theme} user separator`);
    assert.notEqual(palette.user, palette.ai, `${palette.theme} role accents`);
  }
  const themeFoldPalettes = await foldedToolTurn.evaluate((run) => {
    const root = document.documentElement;
    const originalTheme = root.dataset.theme;
    const palettes = ["ark-dark", "graphite", "midnight", "paper", "snow"].map((theme) => {
      root.dataset.theme = theme;
      const runContent = run.querySelector(":scope > div");
      const tool = run.querySelector(".feed-tool-details");
      return { theme, run: getComputedStyle(run).backgroundColor, runContent: getComputedStyle(runContent).backgroundColor, tool: getComputedStyle(tool).backgroundColor, page: getComputedStyle(document.body).backgroundColor };
    });
    root.dataset.theme = originalTheme;
    return palettes;
  });
  const colorChannels = (value) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  for (const palette of themeFoldPalettes) {
    const runChannels = colorChannels(palette.run);
    const toolChannels = colorChannels(palette.tool);
    assert.notEqual(palette.run, palette.page, `${palette.theme} run surface`);
    assert.notEqual(palette.run, palette.tool, `${palette.theme} run/tool hierarchy`);
    assert.equal(palette.runContent, palette.run, `${palette.theme} run content`);
    assert.ok(toolChannels.reduce((total, channel) => total + channel, 0) > runChannels.reduce((total, channel) => total + channel, 0), `${palette.theme} tool surface`);
  }
  const paperFoldPalette = themeFoldPalettes.find((palette) => palette.theme === "paper");
  const paperRunChannels = colorChannels(paperFoldPalette.run);
  const paperToolChannels = colorChannels(paperFoldPalette.tool);
  assert.ok(paperRunChannels[1] > paperRunChannels[0] && paperRunChannels[0] > paperRunChannels[2]);
  assert.ok(paperToolChannels.every((channel, index) => channel > paperRunChannels[index]));
  if (process.env.PI_ARK_CHECK_PAPER_SCREENSHOT) {
    const originalTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    const wasOpen = await foldedToolTurn.getAttribute("open") !== null;
    await page.evaluate(() => { document.documentElement.dataset.theme = "paper"; });
    if (!wasOpen) await foldedToolTurn.locator(":scope > summary").click();
    await foldedToolTurn.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.PI_ARK_CHECK_PAPER_SCREENSHOT });
    if (!wasOpen) await foldedToolTurn.locator(":scope > summary").click();
    await page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, originalTheme);
  }
  const rollbackButtonCount = await page.getByRole("button", { name: "Roll back latest message" }).count();
  assert.equal(rollbackButtonCount, 1);
  const rollbackButton = latestUserMessage.getByRole("button", { name: "Roll back latest message" });
  assert.equal(await rollbackButton.count(), 1);
  assert.equal(await finalMessage.getByRole("button", { name: "Roll back latest message" }).count(), 0);
  const userActionColors = await latestUserMessage.locator(".feed-user-actions button").evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).color));
  assert.ok(userActionColors.length > 0);
  assert.equal(await finalMessage.getByRole("button", { name: /Copy URL/ }).count(), 0);
  const internalLinkButton = finalMessage.getByRole("button", { name: /Copy internal link/ });
  assert.equal(await internalLinkButton.count(), 1);
  assert.equal((await internalLinkButton.textContent()).trim(), "AI");
  await internalLinkButton.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `pi-ark://workspace/${encodeURIComponent(linkedWorkspace)}/session/${encodeURIComponent(linkedSession)}/message/${browserFinalMessageId}`);
  const copiedMessageUrl = new URL(page.url());
  copiedMessageUrl.searchParams.set("message", browserFinalMessageId);
  const permalinkPage = await page.context().newPage();
  await permalinkPage.goto(copiedMessageUrl.toString());
  await permalinkPage.locator(".feed-source-message.permalink-target").filter({ hasText: "Final browser answer" }).waitFor();
  await permalinkPage.close();
  const toolPermalinkUrl = new URL(page.url());
  toolPermalinkUrl.searchParams.set("message", browserToolMessageId);
  const toolPermalinkPage = await page.context().newPage();
  await toolPermalinkPage.goto(toolPermalinkUrl.toString());
  const targetedToolDetails = toolPermalinkPage.locator(".feed-tool-details.permalink-target");
  await targetedToolDetails.waitFor();
  const targetedToolLayout = await targetedToolDetails.evaluate((details) => { const item = details.closest(".feed-tool-item"); return { itemPadding: getComputedStyle(item).paddingLeft, itemBackground: getComputedStyle(item).backgroundColor, itemShadow: getComputedStyle(item).boxShadow, detailsShadow: getComputedStyle(details).boxShadow }; });
  assert.equal(targetedToolLayout.itemPadding, "0px");
  assert.equal(targetedToolLayout.itemBackground, "rgba(0, 0, 0, 0)");
  assert.equal(targetedToolLayout.itemShadow, "none");
  assert.notEqual(targetedToolLayout.detailsShadow, "none");
  await toolPermalinkPage.close();
  await finalMessage.getByRole("button", { name: "Copy Markdown" }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Final browser answer");
  await rollbackButton.click();
  const rollbackDialog = page.getByRole("dialog", { name: "Roll back latest message?" });
  await assertDialogChrome(rollbackDialog);
  assert.equal(await rollbackDialog.locator(".danger-button, .primary-button").count(), 0);
  const rollbackColors = await rollbackDialog.evaluate((dialog) => ({ icon: getComputedStyle(dialog.querySelector(".rollback-dialog-icon")).color, ordinaryAction: getComputedStyle(document.querySelector(".feed-text-actions button")).color }));
  assert.equal(rollbackColors.icon, rollbackColors.ordinaryAction);
  await rollbackDialog.getByRole("button", { name: "Roll back conversation", exact: true }).click();
  await page.getByRole("button", { name: "Restore message", exact: true }).waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "Browser folding check");
  assert.equal(await page.getByText("Final browser answer", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Restore message", exact: true }).click();
  await page.getByText("Final browser answer", { exact: true }).waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "");
  assert.equal(await page.getByRole("button", { name: "Restore message", exact: true }).count(), 0);
  const rollbackComposerPage = await context.newPage();
  try {
    let rollbackSocket;
    let heldRollbackPrompt = null;
    let rollbackMarkerSnapshot = null;
    await rollbackComposerPage.routeWebSocket(/\/ws\/agent\//, (webSocket) => {
      rollbackSocket = webSocket;
      const server = webSocket.connectToServer();
      webSocket.onMessage((message) => {
        let command;
        try { command = JSON.parse(String(message)); } catch { server.send(message); return; }
        // Hold the replacement prompt so the Server keeps the rollback marker; the stale snapshot is delivered explicitly below.
        if (command.type === "prompt") { heldRollbackPrompt = message; return; }
        server.send(message);
      });
      server.onMessage((message) => {
        let payload;
        try { payload = JSON.parse(String(message)); } catch { webSocket.send(message); return; }
        if (payload.type === "snapshot" && payload.session.rollback) rollbackMarkerSnapshot = message;
        webSocket.send(message);
      });
    });
    await rollbackComposerPage.goto(page.url());
    const rollbackComposer = rollbackComposerPage.locator(".composer textarea");
    await rollbackComposerPage.getByText("Final browser answer", { exact: true }).waitFor();
    await rollbackComposerPage.getByRole("button", { name: "Roll back latest message" }).click();
    await rollbackComposerPage.getByRole("dialog", { name: "Roll back latest message?" }).getByRole("button", { name: "Roll back conversation", exact: true }).click();
    const rollbackComposerRestore = rollbackComposerPage.getByRole("button", { name: "Restore message", exact: true });
    await rollbackComposerRestore.waitFor();
    assert.equal(await rollbackComposer.inputValue(), "Browser folding check");
    assert.ok(rollbackMarkerSnapshot, "Rollback must publish a snapshot with the marker");
    await page.getByRole("button", { name: "Restore message", exact: true }).waitFor();
    await rollbackComposer.fill("Edited rollback draft");
    await rollbackComposer.press("Enter");
    await rollbackComposerPage.waitForFunction(() => document.querySelector(".composer textarea")?.value === "");
    for (let attempt = 0; attempt < 100 && !heldRollbackPrompt; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(heldRollbackPrompt, "The rollback replacement prompt must not reach the Server");
    rollbackSocket.send(rollbackMarkerSnapshot);
    await rollbackComposerPage.waitForTimeout(200);
    assert.equal(await rollbackComposer.inputValue(), "");
    assert.equal(await rollbackComposerRestore.count(), 1);
    rollbackSocket.send(JSON.stringify({ type: "error", message: "Provider is not configured" }));
    await rollbackComposerPage.waitForFunction(() => document.querySelector(".composer textarea")?.value === "Edited rollback draft");
    rollbackSocket.send(rollbackMarkerSnapshot);
    await rollbackComposerPage.waitForTimeout(200);
    assert.equal(await rollbackComposer.inputValue(), "Edited rollback draft");
    assert.equal(await rollbackComposerRestore.count(), 1);
    await rollbackComposerRestore.click();
    await rollbackComposerRestore.waitFor({ state: "detached" });
    assert.equal(await rollbackComposer.inputValue(), "");
    await page.getByRole("button", { name: "Restore message", exact: true }).waitFor({ state: "detached" });
    await page.locator(".composer textarea").fill("");
  } finally { await rollbackComposerPage.close(); }
  await page.getByTitle("Session information").click();
  await page.locator(".session-info-panel").getByText("Input total", { exact: true }).waitFor();
  const overlayLayers = await page.evaluate(() => ({ header: Number(getComputedStyle(document.querySelector(".chat-header")).zIndex), composer: Number(getComputedStyle(document.querySelector(".composer")).zIndex), panelBackground: getComputedStyle(document.querySelector(".session-info-panel")).backgroundColor }));
  assert.ok(overlayLayers.header > overlayLayers.composer);
  assert.notEqual(overlayLayers.panelBackground, "rgba(0, 0, 0, 0)");
  await page.locator(".session-info-panel").getByText("Output total", { exact: true }).waitFor();
  assert.equal(await page.locator(".session-info-panel").getByText("Workspace", { exact: true }).count(), 0);
  assert.equal(await page.locator(".session-info-panel").getByText("Tool calls", { exact: true }).count(), 0);
  const modelTrigger = await page.getByLabel("Session model", { exact: true }).boundingBox();
  const thinkingTrigger = await page.getByLabel("Session thinking level").boundingBox();
  assert.ok(modelTrigger && modelTrigger.width < 240);
  assert.ok(thinkingTrigger && thinkingTrigger.width < 120);
  const composerWidths = [];
  for (const width of ["compact", "wide", "full"]) { await page.getByTitle(`${width} conversation width`).click(); composerWidths.push((await page.locator(".composer").boundingBox()).width); }
  assert.ok(composerWidths.every((width) => Math.abs(width - composerWidths[0]) <= 0.5));
  assert.ok(composerWidths[0] <= 780.5);
  await page.getByTitle("wide conversation width").click();
  await page.getByTitle("Session information").click();
  const restoredFinalMessage = page.locator(".feed-ai-message").filter({ hasText: "Final browser answer" });
  const sessionRowsBeforeFork = await page.locator(".session-list-item").count();
  await restoredFinalMessage.getByRole("button", { name: "Fork session" }).click();
  const forkDialog = page.getByRole("dialog", { name: "Fork session" });
  await assertDialogChrome(forkDialog, { input: true });
  const forkName = await forkDialog.getByLabel("Fork session title").inputValue();
  assert.match(forkName, / - fork \d+$/);
  await forkDialog.getByRole("button", { name: "Fork session" }).click();
  await page.waitForFunction((count) => document.querySelectorAll(".session-list-item").length > count, sessionRowsBeforeFork);
  await page.locator(".session-list-item.active").getByText(forkName, { exact: true }).first().waitFor();
  await page.locator(".session-list-item.active .row-menu-trigger").first().click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const deleteDialog = page.getByRole("dialog", { name: "Delete session?" });
  await assertDialogChrome(deleteDialog);
  await deleteDialog.getByRole("button", { name: "Delete session" }).click();
  await page.waitForFunction((count) => document.querySelectorAll(".session-list-item").length === count, sessionRowsBeforeFork);
  const composerTextarea = page.locator(".composer textarea");
  await composerTextarea.fill("line 1");
  const oneLineHeight = (await composerTextarea.boundingBox()).height;
  await composerTextarea.fill(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"));
  const tenLineHeight = (await composerTextarea.boundingBox()).height;
  const tenLineOverflow = await composerTextarea.evaluate((element) => getComputedStyle(element).overflowY);
  await composerTextarea.fill(Array.from({ length: 11 }, (_, index) => `line ${index + 1}`).join("\n"));
  const elevenLineHeight = (await composerTextarea.boundingBox()).height;
  const elevenLineOverflow = await composerTextarea.evaluate((element) => getComputedStyle(element).overflowY);
  assert.ok(tenLineHeight > oneLineHeight * 4);
  assert.ok(Math.abs(elevenLineHeight - tenLineHeight) < 1);
  assert.equal(tenLineOverflow, "hidden");
  assert.equal(elevenLineOverflow, "auto");
  await composerTextarea.fill("输入法候选");
  await composerTextarea.evaluate((textarea) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(event, "isComposing", { value: true });
    textarea.dispatchEvent(event);
  });
  assert.equal(await composerTextarea.inputValue(), "输入法候选");
  await composerTextarea.fill("");

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await page.locator('.composer input[type="file"]').setInputFiles({ name: "preview.png", mimeType: "image/png", buffer: png });
  await page.locator('.attachment-preview img[alt="preview.png"]').waitFor();
  await page.getByTitle("Remove preview.png").click();
  assert.equal(await page.locator(".attachment-preview").count(), 0);
  await page.locator(".composer textarea").evaluate((textarea) => {
    const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "pasted.png", { type: "image/png" }));
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: transfer });
    textarea.dispatchEvent(event);
  });
  await page.locator('.attachment-preview img[alt="pasted.png"]').waitFor();
  await page.getByTitle("Remove pasted.png").click();

  await page.locator(".workspace-list-item .row-menu-trigger").first().click();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  const closeWorkspaceDialog = page.getByRole("dialog", { name: "Close workspace?" });
  await closeWorkspaceDialog.waitFor();
  await assertDialogChrome(closeWorkspaceDialog);
  await page.getByRole("button", { name: "Close workspace", exact: true }).click();
  await page.getByText("No open workspace", { exact: true }).waitFor();
  await access(workspacePath);
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Account", exact: true }).click();
  await page.locator(".account-section").getByRole("button", { name: "Sign out" }).waitFor();
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Agent behavior", exact: true }).click();
  await page.getByText("Preview effective prompt", { exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".system-prompt-view pre")?.textContent.includes("You are a coding assistant running inside pi"));
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Agent" }).click();
  await page.getByText("No open workspace", { exact: true }).waitFor();

  await page.locator(".no-session .primary-button").click();
  await page.getByLabel("Directory path").fill(workspacePath);
  await page.locator(".directory-suggestions").waitFor();
  const addWorkspaceDialog = page.getByRole("dialog", { name: "Add workspace" });
  await assertDialogChrome(addWorkspaceDialog, { input: true });
  await addWorkspaceDialog.getByRole("button", { name: "Add workspace", exact: true }).click();
  await page.getByText("Workspaces", { exact: true }).waitFor();
  await page.locator(".workspace-list-item").first().waitFor();
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings categories" }).waitFor();
  assert.deepEqual(await page.locator(".settings-tabs > button").allTextContents(), ["Appearance", "Models & providers", "Agent behavior", "Memory", "Skills", "MCP", "Extensions", "Files", "Terminal", "Maintenance", "Account"]);
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Appearance", exact: true }).click();
  const conversationSection = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Conversation", exact: true }) });
  const hideReasoningSwitch = conversationSection.locator(".settings-row").filter({ hasText: "Hide reasoning" }).getByRole("switch");
  assert.equal(await hideReasoningSwitch.getAttribute("aria-checked"), "false");
  await hideReasoningSwitch.click();
  assert.equal(await hideReasoningSwitch.getAttribute("aria-checked"), "true");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-ark-appearance")).hideReasoning), true);
  await hideReasoningSwitch.click();
  assert.equal(await hideReasoningSwitch.getAttribute("aria-checked"), "false");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-ark-appearance")).hideReasoning), false);
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Models & providers", exact: true }).click();
  await page.getByLabel("Provider").click();
  await page.locator(".ark-select.open .ark-select-menu").getByText(/^OpenAI Codex/).click();
  await page.locator(".model-preferences").waitFor();
  const expectedThinkingLevels = mockedModelPreferences.models.find((model) => model.provider === mockedModelPreferences.defaultProvider && model.id === mockedModelPreferences.defaultModel).thinkingLevels;
  await page.getByLabel("Default model thinking level").click();
  const visibleThinkingLevels = await page.locator('.ark-select.open [role="option"] .ark-select-copy strong').allTextContents();
  assert.deepEqual(visibleThinkingLevels, expectedThinkingLevels);
  await page.keyboard.press("Escape");
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Agent behavior", exact: true }).click();
  const agentDefaultsSection = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Agent defaults", exact: true }) });
  assert.equal(await agentDefaultsSection.getByText("Thinking level", { exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Save global settings", exact: true }).count(), 0);
  const retrySwitch = agentDefaultsSection.locator(".settings-row").filter({ hasText: "Automatic retry" }).getByRole("switch");
  const retryBefore = await retrySwitch.getAttribute("aria-checked");
  const retrySave = page.waitForResponse((response) => response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith("/api/settings/agent-defaults"));
  await retrySwitch.click();
  assert.equal((await retrySave).ok(), true);
  assert.equal(await retrySwitch.getAttribute("aria-checked"), retryBefore === "true" ? "false" : "true");
  const retryRestore = page.waitForResponse((response) => response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith("/api/settings/agent-defaults"));
  await retrySwitch.click();
  assert.equal((await retryRestore).ok(), true);
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Maintenance", exact: true }).click();
  const releaseSection = page.locator(".pi-core-section");
  await releaseSection.getByRole("heading", { name: "Pi-Ark release", exact: true }).waitFor();
  assert.ok((await releaseSection.textContent()).includes("Bundled pi core"));
  assert.ok((await releaseSection.textContent()).includes("pi-agent"));
  assert.ok((await releaseSection.locator(".maintenance-commands code").allTextContents()).some((command) => command.endsWith(" logs")));
  await releaseSection.getByRole("button", { name: "Check for updates", exact: true }).click();
  await releaseSection.getByRole("button", { name: "Update to 99.0.0", exact: true }).click();
  const releaseUpdateDialog = page.getByRole("dialog", { name: "Update Pi-Ark?" });
  await releaseUpdateDialog.waitFor();
  await assertDialogChrome(releaseUpdateDialog);
  await releaseUpdateDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Agent behavior", exact: true }).click();
  const globalPromptSection = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "System prompt", exact: true }) });
  if (await globalPromptSection.locator(".settings-prompt-preview").getAttribute("open") === null) await globalPromptSection.getByText("Preview effective prompt", { exact: true }).click();
  await globalPromptSection.locator(".system-prompt-view").waitFor();
  assert.equal(await globalPromptSection.locator("textarea").count(), 1);
  assert.equal(await globalPromptSection.getByRole("button", { name: "Edit", exact: true }).count(), 0);
  assert.ok((await globalPromptSection.locator(".prompt-file-guide").textContent()).includes("SYSTEM.md"));
  assert.ok((await globalPromptSection.locator(".prompt-file-guide").textContent()).includes("APPEND_SYSTEM.md"));
  assert.ok((await globalPromptSection.locator(".prompt-file-guide").textContent()).includes("shared append content"));
  const globalPromptRefresh = page.waitForResponse((response) => response.url().includes("/api/settings/system-prompt"));
  await globalPromptSection.getByRole("button", { name: "Refresh", exact: true }).click();
  await globalPromptRefresh;
  const append = globalPromptSection.getByLabel("Global append content");
  const initialAppend = await append.inputValue();
  await append.fill("Cancelled browser addition");
  await globalPromptSection.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await append.inputValue(), initialAppend);
  await append.fill("Global browser addition");
  await globalPromptSection.getByRole("button", { name: "Save system prompt", exact: true }).click();
  await page.getByText("Global system prompt saved.", { exact: false }).waitFor();
  await append.fill("");
  await globalPromptSection.getByRole("button", { name: "Save system prompt", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Files", exact: true }).click();
  const previewSizeInput = page.getByLabel("Maximum preview size");
  assert.equal(await previewSizeInput.inputValue(), "1");
  await previewSizeInput.fill("10");
  await previewSizeInput.press("Tab");
  await page.getByText("Preview size saved.", { exact: true }).waitFor();
  assert.equal(await previewSizeInput.inputValue(), "10");
  assert.equal(await page.getByRole("button", { name: "Save workspace settings", exact: true }).count(), 0);
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Models & providers", exact: true }).click();
  const modelPreferences = page.locator(".model-preferences");
  await modelPreferences.waitFor();
  assert.equal(await modelPreferences.getByRole("checkbox").count(), 2);
  assert.equal(await modelPreferences.getByRole("button", { name: "GPT-5.6 Sol is the default model" }).count(), 1);
  const modelSave = page.waitForResponse((response) => response.url().endsWith("/api/settings/model-preferences") && response.request().method() === "PUT");
  await modelPreferences.getByRole("button", { name: "Use GPT-6 Sol as default" }).click();
  await modelSave;
  await page.getByText("Default model saved.", { exact: true }).waitFor();
  assert.equal(await modelPreferences.getByRole("button", { name: "GPT-6 Sol is the default model" }).count(), 1);
  await modelPreferences.getByRole("button", { name: "Filter models by Provider", exact: true }).click();
  await page.locator(".ark-select-menu").getByRole("option", { name: "OpenAI", exact: true }).click();
  await modelPreferences.getByLabel("Search models").fill("chatgpt");
  assert.equal(await modelPreferences.getByRole("checkbox").count(), 1);
  await modelPreferences.getByLabel("Search models").fill("");
  const disconnectButton = page.getByRole("button", { name: "Disconnect", exact: true });
  if (await disconnectButton.count()) {
    await disconnectButton.click();
    const disconnectDialog = page.getByRole("dialog", { name: /Disconnect .+\?/ });
    await disconnectDialog.waitFor();
    await assertDialogChrome(disconnectDialog);
    await disconnectDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  }
  const subscriptionMode = page.locator(".subscription-mode");
  await subscriptionMode.waitFor();
  const subscriptionSwitch = subscriptionMode.getByRole("switch");
  if (await subscriptionSwitch.getAttribute("aria-checked") === "true") {
    const reconnectButton = page.locator(".subscription-login").getByRole("button", { name: "Reconnect" });
    const reconnectAlignment = await reconnectButton.evaluate((button) => { const iconBox = button.querySelector("svg").getBoundingClientRect(); const textBox = button.querySelector("span").getBoundingClientRect(); return Math.abs((iconBox.top + iconBox.height / 2) - (textBox.top + textBox.height / 2)); });
    assert.ok(reconnectAlignment <= 0.5);
    await reconnectButton.click();
  } else await subscriptionSwitch.click();
  await page.getByRole("link", { name: "Open sign-in page" }).waitFor();
  await page.getByRole("button", { name: "Copy device code" }).click();
  await page.getByRole("button", { name: "Device code copied" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Device code copied" }).textContent(), "Copied");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "OPENAI-CODE");
  await page.getByLabel("Paste the authorization code").fill("browser-code");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.locator(".subscription-state.success").getByText("Subscription connected", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Refresh models", exact: true }).click();
  await page.getByText("Model catalog refreshed. 1 new models available.", { exact: true }).waitFor();
  assert.equal(await modelPreferences.getByRole("checkbox").count(), 4);
  assert.equal(await modelPreferences.locator(".model-preference-row").filter({ hasText: "gpt-9-browser" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "Refresh models", exact: true }).count(), 1);
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Agent" }).click();
  await page.locator(".composer-thinking .ark-select-trigger").waitFor();
  await page.locator(".chat-header .status-dot").filter({ hasText: "Ready" }).waitFor();
  await page.locator(".composer textarea").fill("Cache clear draft");
  await page.locator('.composer input[type="file"]').setInputFiles(join(filesFixtureDirectory, "preview.png"));
  await page.locator(".attachment-preview").filter({ hasText: "preview.png" }).waitFor();
  await page.waitForTimeout(400);
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings categories" }).getByRole("button", { name: "Maintenance", exact: true }).click();
  const cacheSection = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Browser cache", exact: true }) });
  await cacheSection.waitFor();
  assert.match(await cacheSection.textContent(), /Cached conversations, Session lists, and composer states occupy [0-9.]+ (KB|MB|GB) in this browser\./);
  const clearCacheButton = cacheSection.getByRole("button", { name: "Clear browser cache" });
  assert.equal(await clearCacheButton.isEnabled(), true);
  await clearCacheButton.click();
  const cacheDialog = page.getByRole("dialog", { name: "Clear browser cache?" });
  await cacheDialog.waitFor();
  await assertDialogChrome(cacheDialog);
  await cacheDialog.getByRole("button", { name: "Clear cache", exact: true }).click();
  await page.getByText("Browser cache cleared.", { exact: true }).waitFor();
  assert.match(await cacheSection.textContent(), /No cached data in this browser/);
  await page.locator(".sidebar-navigation").getByRole("button", { name: "Agent" }).click();
  await page.locator(".composer textarea").waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "");
  assert.equal(await page.locator(".attachment-preview").count(), 0);
  await page.reload();
  await page.locator(".composer textarea").waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "");
  assert.equal(await page.locator(".attachment-preview").count(), 0);
  await page.locator(".chat-header .status-dot").filter({ hasText: "Ready" }).waitFor({ timeout: 3000 });
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileTitleLayout = await page.locator(".chat-title").evaluate((title) => { const heading = title.querySelector("h2"); const rename = title.querySelector('[title="Rename session"]'); const headingBox = heading.getBoundingClientRect(); const renameBox = rename.getBoundingClientRect(); const headingStyle = getComputedStyle(heading); const clone = heading.cloneNode(true); clone.style.position = "fixed"; clone.style.visibility = "hidden"; clone.style.width = "max-content"; clone.style.maxWidth = "none"; clone.style.flex = "none"; clone.style.margin = "0"; clone.style.font = headingStyle.font; clone.style.letterSpacing = headingStyle.letterSpacing; document.body.appendChild(clone); const intrinsicWidth = clone.getBoundingClientRect().width; clone.remove(); const maxWidth = Number.parseFloat(headingStyle.maxWidth); return { headingWidth: headingBox.width, intrinsicWidth, maxWidth, expectedWidth: Math.min(intrinsicWidth, maxWidth), renameGap: renameBox.left - headingBox.right }; });
  assert.ok(Math.abs(mobileTitleLayout.headingWidth - mobileTitleLayout.expectedWidth) <= 1, JSON.stringify(mobileTitleLayout));
  assert.ok(mobileTitleLayout.renameGap >= 3 && mobileTitleLayout.renameGap <= 8);
  const mobileHorizontalOverflow = await page.evaluate(() => { const viewportWidth = document.documentElement.clientWidth; const selectors = [".app-shell", ".content-area", ".chat-page", ".chat-header", ".conversation", ".composer"]; return { viewportWidth, overflow: selectors.map((selector) => { const box = document.querySelector(selector)?.getBoundingClientRect(); return box ? { selector, left: Math.round(box.left * 10) / 10, right: Math.round(box.right * 10) / 10, width: Math.round(box.width * 10) / 10 } : null; }).filter((item) => item && (item.left < -0.5 || item.right > viewportWidth + 0.5)) }; });
  assert.deepEqual(mobileHorizontalOverflow.overflow, [], `Mobile elements exceed the ${mobileHorizontalOverflow.viewportWidth}px viewport`);
  await page.locator(".composer-thinking .ark-select-trigger").click();
  const thinkingMenu = page.locator(".composer-thinking .ark-select-menu");
  await thinkingMenu.waitFor();
  const thinkingBox = await thinkingMenu.boundingBox();
  assert.ok(thinkingBox && thinkingBox.width >= 150);
  const thinkingOverflow = await thinkingMenu.evaluate((element) => ({ clientHeight: element.clientHeight, scrollHeight: element.scrollHeight }));
  assert.ok(thinkingOverflow.scrollHeight <= thinkingOverflow.clientHeight + 1);
  const clippedThinkingLabels = await thinkingMenu.locator(".ark-select-copy strong").evaluateAll((elements) => elements.filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => element.textContent));
  assert.deepEqual(clippedThinkingLabels, []);
  await page.keyboard.press("Escape");
  await page.locator(".mobile-bar > button").first().click();
  await page.locator(".sidebar.sidebar-open").waitFor();
  const mobileLayering = await page.evaluate(() => {
    const sidebar = document.querySelector(".sidebar"); const scrim = document.querySelector(".sidebar-scrim"); const header = document.querySelector(".chat-header");
    const outsideDrawer = document.elementFromPoint(window.innerWidth - 8, 72);
    const aboveComposer = document.elementFromPoint(window.innerWidth - 8, window.innerHeight - 24);
    return { sidebar: Number(getComputedStyle(sidebar).zIndex), scrim: Number(getComputedStyle(scrim).zIndex), header: Number(getComputedStyle(header).zIndex), outsideDrawer: outsideDrawer?.className || "", aboveComposer: aboveComposer?.className || "" };
  });
  assert.ok(mobileLayering.sidebar > mobileLayering.scrim && mobileLayering.scrim > mobileLayering.header);
  assert.match(String(mobileLayering.outsideDrawer), /sidebar-scrim/);
  assert.match(String(mobileLayering.aboveComposer), /sidebar-scrim/);
  await page.getByRole("button", { name: "Close sidebar" }).click({ position: { x: 380, y: 400 } });
  assert.equal(await page.locator(".sidebar-scrim").count(), 0);

  await page.setViewportSize({ width: 1440, height: 1000 });
  let sessionListAnswered = false;
  const delaySessionList = async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await new Promise((resolve) => setTimeout(resolve, 2000));
    sessionListAnswered = true;
    await route.continue();
  };
  await page.route("**/api/workspaces/*/sessions", delaySessionList);
  await page.reload();
  await page.locator(".session-list-item").filter({ hasText: "Browser UI fixture" }).waitFor({ timeout: 1500 });
  assert.equal(sessionListAnswered, false, "a reloaded page shows the cached Session list before the Server list responds");
  await page.waitForTimeout(2200);
  assert.equal(sessionListAnswered, true);
  await page.unroute("**/api/workspaces/*/sessions", delaySessionList);

  await page.locator(".session-list-item").filter({ hasText: "Browser UI fixture" }).locator(".session-open").click();
  await page.locator(".status-dot").filter({ hasText: "Ready" }).waitFor({ timeout: 5000 });
  const prefetchedSessionId = loadingSessionFixture.getSessionId();
  await page.routeWebSocket(new RegExp(`/ws/agent/[^/]+/${prefetchedSessionId}(?:\\?|$)`), (webSocket) => {
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      let snapshot = false;
      try { snapshot = JSON.parse(String(message)).type === "snapshot"; } catch { /* forward non-JSON messages */ }
      if (snapshot) setTimeout(() => webSocket.send(message), 3000);
      else webSocket.send(message);
    });
  });
  mockedSessionStatuses = [{ id: prefetchedSessionId, state: "running", statusRevision: 1, updateRevision: 0 }];
  const prefetchedRow = page.locator(".session-list-item").filter({ hasText: "Uncached loading fixture" });
  await prefetchedRow.getByRole("status", { name: "Session is running" }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(4500);
  await prefetchedRow.locator(".session-open").click();
  await page.getByText("Loading fixture answer", { exact: true }).waitFor({ timeout: 5000 });
  await page.locator(".status-dot").filter({ hasText: "Refreshing conversation" }).waitFor({ timeout: 5000 });
  await page.locator(".status-dot").filter({ hasText: "Ready" }).waitFor({ timeout: 5000 });

  const mcpPage = await context.newPage();
  try {
    let mcpSocket;
    const mcpCall = { role: "assistant", content: [{ type: "toolCall", id: "mcp-script", name: "codemode", arguments: { code: "await tools.mcp__exa__web_search_exa({});" } }], timestamp: 3000, entryId: "mcp-script-call" };
    const nestedNames = ["edit", "read", "mcp__exa__web_search_exa", "read"];
    const calls = nestedNames.map((name, index) => ({ id: `mcp-script/${index + 1}`, name }));
    const mcpResult = { role: "toolResult", toolCallId: "mcp-script", toolName: "codemode", nestedCalls: { calls, complete: true }, details: { calls }, content: [{ type: "text", text: "MCP output" }], timestamp: 4000, entryId: "mcp-script-result" };
    const mcpMessages = withFixtureMessageIds([{ role: "user", content: "Use the tools", timestamp: 1000, entryId: "mcp-user" }, mcpCall, mcpResult]);
    await mcpPage.routeWebSocket(/\/ws\/agent\//, (socket) => {
      mcpSocket = socket;
      socket.send(JSON.stringify({ ...activeSnapshot, session: { ...activeSnapshot.session, messages: mcpMessages.slice(0, -1), isStreaming: true, isIdle: false } }));
    });
    await mcpPage.goto(page.url());
    const mcpRow = mcpPage.locator(".run-collapse.active .feed-tool-details");
    const mcpLabel = mcpRow.locator("summary strong");
    const toolsLabel = "[codemode] edit | read | mcp@web_search_exa | read";
    await mcpLabel.getByText("[codemode]", { exact: true }).waitFor();
    for (const { id, name } of calls) mcpSocket.send(JSON.stringify({ type: "agent-event", event: { type: "tool_execution_start", toolName: name, toolCallId: id, parentToolCallId: "mcp-script" } }));
    await mcpLabel.getByText(toolsLabel, { exact: true }).waitFor();
    mcpSocket.send(JSON.stringify({ ...activeSnapshot, session: { ...activeSnapshot.session, messages: mcpMessages, isStreaming: true, isIdle: false } }));
    await mcpRow.locator("summary .feed-tool-status").getByText("Completed", { exact: true }).waitFor();
    assert.equal(await mcpLabel.textContent(), toolsLabel);
    await mcpRow.locator("summary").click();
    await mcpRow.getByText("MCP output", { exact: true }).waitFor();
  } finally { await mcpPage.close(); }

  console.log("browser UI checks passed");
} catch (error) {
  await page.screenshot({ path: join(screenshots, "ui-check-failure.png"), fullPage: true });
  throw error;
} finally {
  await browser.close();
  await cleanupTmpDirectory(filesFixtureDirectory);
  await rm(readableFileFixturePath, { force: true });
  await rm(sessionFixturePath, { force: true });
  await rm(compactedSessionFixturePath, { force: true });
  await rm(failedSessionFixturePath, { force: true });
  await rm(loadingSessionFixturePath, { force: true });
}
