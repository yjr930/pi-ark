import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import { AgentService } from "./agents.js";
import { AuthFlowService } from "./auth-flows.js";
import { AuthService } from "./auth.js";
import { arkHome, ensurePiArkAgentState, ensureWorkspaceState, loadConfig, loadGlobalPreferences, loadMemoryDefaults, piArkAgentDir, saveApprovalSettings, saveCacheRetentionPreference, saveWorkspaceDefinitions, saveGlobalPreferences, saveGlobalProjectInstructions, saveGlobalSystemPrompt, saveMemoryDefaults, saveTerminalSettings, type TerminalSettings, type GlobalPreferences, type WorkspaceDefinition } from "./config.js";
import { createSessionGroup, deleteSessionGroup, listSessionGroups, moveSessionGroup, renameSessionGroup } from "./session-metadata.js";
import { DEFAULT_AUTO_NAME_PROMPT } from "./session-automation-settings.js";
import { getApprovalSettingsView, saveWorkspaceApprovalSettings } from "./approval-settings.js";
import { McpService } from "./mcp.js";
import { SkillService } from "./skills.js";
import { ExtensionService } from "./extensions.js";
import { createResourceLoader } from "./resource-loader.js";
import { ensureProviderPluginState } from "./provider-plugins.js";
import { PiCoreService } from "./pi-core.js";
import { SettingsService, type GlobalAgentDefaultsInput, type GlobalSettingsInput, type ModelPreferencesInput } from "./settings.js";
import { TerminalService } from "./terminal.js";
import { discoverTerminalProfiles } from "./terminal-shells.js";
import { WorkspaceService } from "./workspaces.js";
import { startHeartbeat } from "./websocket-heartbeat.js";
import { resolveFileLinks } from "./file-links.js";
import { FileSearchIndex } from "./file-search.js";
import { readWorkspaceNotebook, saveWorkspaceNotebook } from "./workspace-notebook.js";
import { WorkspaceMemory } from "./workspace-memory.js";
import { registerMemoryRoutes } from "./memory-routes.js";
import { loadProjectInstructionsSettings, projectInstructionsContent } from "./project-instructions.js";
import { installSseEventNameNormalization } from "./sse-event-names.js";

// The Right Code relay closes failed streams with frames that carry no `event:` line, which the Anthropic SSE reader drops.
installSseEventNameNormalization();

const previousAgentDir = process.env.PI_ARK_MIGRATE_AGENT_DIR || process.env.PI_CODING_AGENT_DIR;
await ensurePiArkAgentState(previousAgentDir);
await ensureProviderPluginState();
process.env.PI_CODING_AGENT_DIR = piArkAgentDir;
const config = await loadConfig();
const [key, cert] = await Promise.all([readFile(config.tls.keyPath), readFile(config.tls.certPath)]);
const app = Fastify({ logger: true, https: { key, cert }, bodyLimit: 1024 * 1024 });
const auth = new AuthService(config.auth.username, config.auth.passwordHash, join(arkHome, "auth-sessions.json"));
await auth.initialize();
const workspaces = new WorkspaceService(config.workspaces);
const terminals = new TerminalService(workspaces);
app.addHook("onClose", async () => terminals.dispose());
const settings = await SettingsService.create(config.workspaces[0]?.path || process.cwd());
const piCore = new PiCoreService();
const authFlows = new AuthFlowService((providerId, interaction) => settings.loginSubscription(providerId, interaction));
let workspaceUpdate: Promise<void> = Promise.resolve();
function updateWorkspaces<T>(action: () => Promise<T>): Promise<T> {
  const task = workspaceUpdate.then(action);
  workspaceUpdate = task.then(() => undefined, () => undefined);
  return task;
}
const saveWorkspaces = () => saveWorkspaceDefinitions(workspaces.list());
const closingWorkspaces = new Set<string>();
function ensureMemoryStore(workspace: WorkspaceDefinition): Promise<string> {
  // Close waits for Agent tools, so those tools cannot queue behind their own Workspace close.
  if (closingWorkspaces.has(workspace.id)) return Promise.reject(Object.assign(new Error("Workspace is closing"), { statusCode: 409 }));
  return updateWorkspaces(async () => {
    const current = workspaces.currentRegistration(workspace);
    if (!current) throw Object.assign(new Error("Workspace is no longer registered"), { statusCode: 404 });
    return workspaces.ensureMemoryStore(current.id, saveWorkspaces);
  });
}

const memory = new WorkspaceMemory(join(arkHome, "memory"), undefined, loadMemoryDefaults);
const agents = new AgentService(settings, workspaces, memory, ensureMemoryStore);
const skills = new SkillService(workspaces, () => agents.reloadIdleSessions());
const mcp = new McpService(() => agents.reloadIdleSessions());
const extensions = new ExtensionService(workspaces, async (workspace) => {
  const preferences = await loadGlobalPreferences();
  return createResourceLoader({ workspace, globalAppend: preferences.agent.systemPrompt.append, contextFilesInSystemPrompt: preferences.agent.projectInstructions.mode === "system" });
}, () => agents.reloadIdleSessions());
const fileSearch = new FileSearchIndex();
await mcp.ensureConfig();

function workspaceFromQuery(workspaceId?: string) {
  if (!workspaceId) throw Object.assign(new Error("A workspace id is required"), { statusCode: 400 });
  return workspaces.get(workspaceId);
}

function contentDispositionFilename(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_") || "download";
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

await app.register(cookie);
await app.register(websocket, { options: { maxPayload: 28 * 1024 * 1024 } });

app.addHook("onRequest", async (request, reply) => {
  const protectedPath = request.url.startsWith("/api/") || request.url.startsWith("/ws/");
  const publicPath = request.url === "/api/health" || request.url === "/api/auth/login";
  if (protectedPath && !publicPath && !auth.authenticated(request, reply)) await reply.code(401).send({ error: "Authentication required" });
});

app.setErrorHandler((error, _request, reply) => {
  app.log.error(error);
  const appError = error instanceof Error ? error : new Error("Unknown server error");
  const statusCode = "statusCode" in appError && typeof appError.statusCode === "number" ? appError.statusCode : 500;
  reply.code(statusCode).send({ error: statusCode === 500 ? "Internal server error" : appError.message });
});

app.get("/api/health", async () => ({ status: "ok" }));
app.post<{ Body: { username?: string; password?: string } }>("/api/auth/login", async (request, reply) => {
  const { username = "", password = "" } = request.body || {};
  if (!(await auth.login(username, password, reply))) return reply.code(401).send({ error: "Invalid username or password" });
  return { authenticated: true };
});
app.post("/api/auth/logout", async (request, reply) => {
  await auth.logout(request, reply);
  return { authenticated: false };
});
app.get("/api/auth/session", async () => ({ authenticated: true, username: config.auth.username }));

app.get("/api/workspaces", async () => ({ workspaces: workspaces.list() }));
app.get<{ Querystring: { path: string } }>("/api/directories", async (request) => workspaces.suggestDirectories(request.query.path || ""));
app.post<{ Body: { name?: string; path: string } }>("/api/workspaces", (request, reply) => updateWorkspaces(async () => {
  const workspace = await workspaces.add(request.body || { path: "" });
  try {
    await ensureWorkspaceState(workspace);
    await saveWorkspaceDefinitions(workspaces.list());
  } catch (error) {
    workspaces.remove(workspace.id);
    throw error;
  }
  return reply.code(201).send(workspace);
}));
app.patch<{ Params: { workspaceId: string }; Body: { name: string } }>("/api/workspaces/:workspaceId", (request) => updateWorkspaces(async () => {
  const previous = workspaces.get(request.params.workspaceId);
  const workspace = workspaces.rename(request.params.workspaceId, request.body?.name);
  try { await saveWorkspaceDefinitions(workspaces.list()); }
  catch (error) { workspaces.rename(previous.id, previous.name); throw error; }
  return workspace;
}));
app.post<{ Params: { workspaceId: string }; Body: { direction?: unknown } }>("/api/workspaces/:workspaceId/move", (request) => updateWorkspaces(async () => {
  const direction = request.body?.direction;
  if (direction !== "up" && direction !== "down") throw Object.assign(new Error("Direction must be up or down"), { statusCode: 400 });
  const previous = workspaces.list();
  workspaces.move(request.params.workspaceId, direction);
  try { await saveWorkspaceDefinitions(workspaces.list()); }
  catch (error) { workspaces.replaceOrder(previous); throw error; }
  return { workspaces: workspaces.list() };
}));
app.delete<{ Params: { workspaceId: string }; Querystring: { deleteMemory?: string } }>("/api/workspaces/:workspaceId", (request, reply) => {
  const { workspaceId } = request.params;
  if (closingWorkspaces.has(workspaceId)) return reply.code(409).send({ error: "Workspace is already closing" });
  closingWorkspaces.add(workspaceId);
  return updateWorkspaces(async () => {
    const previous = workspaces.list();
    const workspace = workspaces.remove(workspaceId);
    try {
      await saveWorkspaces();
      if (request.query.deleteMemory === "true") await memory.purge(workspace.memoryStoreId);
    } catch (error) {
      workspaces.replaceOrder(previous);
      await saveWorkspaces().catch((restoreError) => app.log.error(restoreError));
      throw error;
    }
    terminals.closeWorkspace(workspace.id);
    await agents.closeWorkspace(workspace);
    return reply.code(204).send();
  }).finally(() => closingWorkspaces.delete(workspaceId));
});
registerMemoryRoutes(app, {
  memory, workspaces, ensureStore: ensureMemoryStore, loadDefaults: loadMemoryDefaults, saveDefaults: saveMemoryDefaults,
  sourceStatus: (workspace, source) => agents.memorySourceStatus(workspace, source),
});
app.get("/api/settings/global", async () => settings.getGlobal());
app.get("/api/settings/session-automation", async () => ({ settings: (await loadGlobalPreferences()).sessionAutomation, defaultPrompt: DEFAULT_AUTO_NAME_PROMPT }));
app.put<{ Body: unknown }>("/api/settings/session-automation", async (request) => ({ settings: await settings.saveSessionAutomation(request.body), defaultPrompt: DEFAULT_AUTO_NAME_PROMPT }));
app.get<{ Querystring: { latest?: string } }>("/api/settings/release", async (request) => piCore.info(request.query.latest === "true"));
app.post("/api/settings/release/update", async () => piCore.update());
app.post("/api/settings/release/restart", async () => piCore.restartAfterUpdate());
app.post("/api/settings/release/rollback", async () => piCore.rollback());
app.get<{ Querystring: { provider: string } }>("/api/settings/models", async (request) => ({ models: settings.getModels(request.query.provider) }));
app.get("/api/settings/provider-plugins", async () => settings.getProviderPlugins());
app.post("/api/settings/provider-plugins/reload", async () => {
  await settings.reloadProviderPlugins();
  await agents.reloadIdleSessions();
  return { plugins: await settings.getProviderPlugins(), global: await settings.getGlobal(), preferences: await settings.getModelPreferences() };
});
app.post<{ Body: { pluginId?: unknown; name?: unknown; apiKey?: unknown } }>("/api/settings/provider-instances", async (request) => {
  const result = await settings.createProviderInstance(request.body ?? {});
  await agents.reloadIdleSessions();
  return result;
});
app.delete<{ Params: { providerId: string } }>("/api/settings/provider-instances/:providerId", async (request) => {
  const result = await settings.deleteProviderInstance(request.params.providerId);
  await agents.reloadIdleSessions();
  return result;
});
app.get("/api/settings/model-preferences", async () => settings.getModelPreferences());
app.put<{ Body: ModelPreferencesInput }>("/api/settings/model-preferences", async (request) => settings.saveModelPreferences(request.body));
app.post("/api/settings/models/refresh", async () => settings.refreshModels());
app.get("/api/settings/session-models", async () => ({ models: await settings.getSessionModels() }));
app.post<{ Params: { providerId: string }; Body: { apiKey: string } }>("/api/settings/providers/:providerId/api-key", async (request) => settings.loginApiKey(request.params.providerId, request.body?.apiKey));
app.delete<{ Params: { providerId: string } }>("/api/settings/providers/:providerId/credential", async (request) => settings.disconnectProvider(request.params.providerId));
app.post<{ Body: { providerId: string } }>("/api/settings/subscription-logins", async (request, reply) => reply.code(201).send(authFlows.start(request.body?.providerId)));
app.get<{ Params: { flowId: string } }>("/api/settings/subscription-logins/:flowId", async (request) => authFlows.get(request.params.flowId));
app.post<{ Params: { flowId: string }; Body: { promptId: string; value: string } }>("/api/settings/subscription-logins/:flowId/answer", async (request) => authFlows.answer(request.params.flowId, request.body?.promptId, request.body?.value));
app.delete<{ Params: { flowId: string } }>("/api/settings/subscription-logins/:flowId", async (request, reply) => { authFlows.cancel(request.params.flowId); return reply.code(204).send(); });
app.put<{ Body: GlobalSettingsInput }>("/api/settings/global", async (request) => settings.saveGlobal(request.body));
app.put<{ Body: GlobalAgentDefaultsInput }>("/api/settings/agent-defaults", async (request) => settings.saveAgentDefaults(request.body));
app.get("/api/settings/system-prompt", async () => agents.getGlobalSystemPrompt(workspaces.list()[0] || { id: "global-preview", name: "Global preview", path: process.cwd() }));
app.put<{ Body: GlobalPreferences["agent"]["systemPrompt"] }>("/api/settings/system-prompt", async (request) => saveGlobalSystemPrompt(request.body));
function projectInstructionsResponse(settings: GlobalPreferences["agent"]["projectInstructions"]) {
  const workspace = workspaces.list()[0] || { id: "global-preview", name: "Global preview", path: process.cwd() };
  const { content, files } = projectInstructionsContent(workspace, settings);
  return { settings, files, preview: settings.mode === "message" ? content : "" };
}
app.get("/api/settings/project-instructions", async () => projectInstructionsResponse(await loadProjectInstructionsSettings()));
app.put<{ Body: GlobalPreferences["agent"]["projectInstructions"] }>("/api/settings/project-instructions", async (request) => projectInstructionsResponse((await saveGlobalProjectInstructions(request.body)).agent.projectInstructions));
function terminalSettingsResponse(terminal: TerminalSettings) {
  return { settings: terminal, profiles: discoverTerminalProfiles({ env: { ...process.env, ...terminal.env } }), platform: process.platform };
}
app.get("/api/settings/terminal", async () => terminalSettingsResponse((await loadGlobalPreferences()).terminal));
app.put<{ Body: TerminalSettings }>("/api/settings/terminal", async (request) => terminalSettingsResponse(await saveTerminalSettings(request.body)));
app.get("/api/settings/preferences", async () => loadGlobalPreferences());
app.put<{ Body: { value?: unknown } }>("/api/settings/cache-retention", async (request) => ({ cacheRetention: await saveCacheRetentionPreference(request.body?.value) }));
app.put<{ Body: unknown }>("/api/settings/model-presets", async (request) => {
  const saved = await settings.saveModelPresets(request.body);
  agents.broadcastModelPresets(saved);
  await agents.reloadIdleSessions();
  return saved;
});
app.put<{ Body: { files: GlobalPreferences["files"] } }>("/api/settings/preferences", async (request) => saveGlobalPreferences(request.body));
app.put<{ Body: { deleteCommands?: unknown; deleteCommandsDenyMessage?: unknown } }>("/api/settings/approvals", async (request) => saveApprovalSettings(request.body));
app.get<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId/approvals", async (request) => getApprovalSettingsView(workspaces.get(request.params.workspaceId)));
app.put<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId/approvals", async (request) => saveWorkspaceApprovalSettings(workspaces.get(request.params.workspaceId), request.body));
app.get<{ Querystring: { workspaceId?: string } }>("/api/skills", async (request) => skills.list(workspaceFromQuery(request.query.workspaceId)));
app.put<{ Body: unknown }>("/api/skills/selection", async (request) => {
  const saved = await skills.saveSelection(request.body);
  const workspace = skills.workspaceForSelection();
  const response = workspace ? await skills.list(workspace, saved.selection) : { builtin: [], global: [], workspace: [], diagnostics: [] };
  return { ...response, ...saved.selection, selection: saved.selection, reloaded: saved.reloaded };
});
app.post("/api/skills/reload", async () => ({ reloaded: await skills.reloadIdleSessions() }));
app.get<{ Querystring: { workspaceId?: string } }>("/api/extensions", async (request) => extensions.list(workspaceFromQuery(request.query.workspaceId)));
app.post("/api/extensions/reload", async () => ({ reloaded: await extensions.reloadIdleSessions() }));
app.get<{ Querystring: { workspaceId?: string } }>("/api/mcp", async (request) => mcp.list(workspaceFromQuery(request.query.workspaceId)));
app.put<{ Params: { name: string }; Body: { enabled?: unknown; workspaceId?: string } }>("/api/mcp/servers/:name/state", async (request) => {
  if (typeof request.body?.enabled !== "boolean") throw Object.assign(new Error("MCP server state must be a boolean"), { statusCode: 400 });
  await mcp.setEnabled(request.params.name, request.body.enabled, workspaceFromQuery(request.body?.workspaceId));
  return { ok: true };
});
app.put<{ Params: { name: string }; Body: { enabled?: unknown } }>("/api/mcp/servers/:name/advanced", async (request) => {
  if (typeof request.body?.enabled !== "boolean") throw Object.assign(new Error("Advanced capabilities state must be a boolean"), { statusCode: 400 });
  await mcp.setAdvanced(request.params.name, request.body.enabled);
  return { ok: true };
});
app.get("/api/mcp/configured", async () => ({ servers: await mcp.listConfigured() }));
app.get("/api/mcp/browser", async () => mcp.browserStatus());
app.post("/api/mcp/install-browser", async () => mcp.installBrowser());
app.get<{ Params: { workspaceId: string }; Querystring: { path?: string } }>("/api/workspaces/:workspaceId/files", async (request) => {
  const workspace = workspaces.get(request.params.workspaceId);
  const preferences = await loadGlobalPreferences();
  return { entries: await workspaces.listDirectory(workspace, request.query.path || "", preferences.files.showHiddenFiles) };
});
app.post<{ Params: { workspaceId: string }; Body: unknown }>("/api/workspaces/:workspaceId/file-links/resolve", async (request) => resolveFileLinks(workspaces, request.params.workspaceId, request.body));
app.get<{ Params: { workspaceId: string }; Querystring: { q?: string; limit?: string; refresh?: string } }>("/api/workspaces/:workspaceId/file-search", async (request) => {
  const workspace = workspaces.get(request.params.workspaceId);
  const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
  return fileSearch.search(workspace.path, request.query.q ?? "", { limit, refresh: request.query.refresh === "1" });
});
app.get<{ Params: { workspaceId: string }; Querystring: { path: string } }>("/api/workspaces/:workspaceId/file", async (request) => {
  if (!request.query.path) throw Object.assign(new Error("A file path is required"), { statusCode: 400 });
  const workspace = workspaces.get(request.params.workspaceId);
  const preferences = await loadGlobalPreferences();
  return workspaces.readFilePreview(workspace, request.query.path, preferences.files.maxPreviewSizeMb * 1024 * 1024);
});
app.get<{ Params: { workspaceId: string }; Querystring: { path: string } }>("/api/workspaces/:workspaceId/image", async (request, reply) => {
  if (!request.query.path) throw Object.assign(new Error("An image path is required"), { statusCode: 400 });
  const workspace = workspaces.get(request.params.workspaceId);
  const preferences = await loadGlobalPreferences();
  const image = await workspaces.readImage(workspace, request.query.path, preferences.files.maxPreviewSizeMb * 1024 * 1024);
  reply.header("X-Content-Type-Options", "nosniff").header("Cache-Control", "private, max-age=300").header("Content-Length", image.size).type(image.mimeType);
  return reply.send(image.content);
});
app.get<{ Params: { workspaceId: string }; Querystring: { path: string } }>("/api/workspaces/:workspaceId/download", async (request, reply) => {
  if (!request.query.path) throw Object.assign(new Error("A file path is required"), { statusCode: 400 });
  const download = await workspaces.downloadFile(workspaces.get(request.params.workspaceId), request.query.path);
  reply.header("X-Content-Type-Options", "nosniff").header("Content-Length", download.size).header("Content-Disposition", contentDispositionFilename(download.name)).type("application/octet-stream");
  return reply.send(download.content);
});

app.get<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId/terminals", async (request) => ({ terminals: terminals.list(request.params.workspaceId) }));
app.post<{ Params: { workspaceId: string }; Body: { cols?: number; rows?: number } }>("/api/workspaces/:workspaceId/terminals", async (request, reply) => {
  workspaces.get(request.params.workspaceId);
  const preferences = await loadGlobalPreferences();
  return reply.code(201).send(terminals.create(request.params.workspaceId, preferences.terminal, request.body || {}));
});
app.delete<{ Params: { workspaceId: string; terminalId: string } }>("/api/workspaces/:workspaceId/terminals/:terminalId", async (request, reply) => {
  terminals.close(request.params.workspaceId, request.params.terminalId);
  return reply.code(204).send();
});

app.get<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId/notebook", async (request) => readWorkspaceNotebook(workspaces.get(request.params.workspaceId)));
app.put<{ Params: { workspaceId: string }; Body: { content?: unknown } }>("/api/workspaces/:workspaceId/notebook", async (request) => saveWorkspaceNotebook(workspaces.get(request.params.workspaceId), request.body?.content));

app.get<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId/sessions", async (request) => ({
  sessions: await agents.list(workspaces.get(request.params.workspaceId)),
}));
app.get<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId/session-statuses", async (request) => ({
  statuses: agents.statuses(workspaces.get(request.params.workspaceId)),
}));
app.post<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId/sessions", async (request, reply) => {
  const created = await agents.create(workspaces.get(request.params.workspaceId));
  return reply.code(201).send(created);
});
app.get<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId/session-groups", async (request) => ({ groups: await listSessionGroups(workspaces.get(request.params.workspaceId)) }));
app.post<{ Params: { workspaceId: string }; Body: { name: string } }>("/api/workspaces/:workspaceId/session-groups", async (request, reply) => reply.code(201).send(await createSessionGroup(workspaces.get(request.params.workspaceId), request.body?.name)));
app.patch<{ Params: { workspaceId: string; groupId: string }; Body: { name: string } }>("/api/workspaces/:workspaceId/session-groups/:groupId", async (request) => renameSessionGroup(workspaces.get(request.params.workspaceId), request.params.groupId, request.body?.name));
app.delete<{ Params: { workspaceId: string; groupId: string } }>("/api/workspaces/:workspaceId/session-groups/:groupId", async (request, reply) => { await deleteSessionGroup(workspaces.get(request.params.workspaceId), request.params.groupId); return reply.code(204).send(); });
app.post<{ Params: { workspaceId: string; groupId: string }; Body: { direction?: unknown } }>("/api/workspaces/:workspaceId/session-groups/:groupId/move", async (request) => {
  const direction = request.body?.direction;
  if (direction !== "up" && direction !== "down") throw Object.assign(new Error("Direction must be up or down"), { statusCode: 400 });
  return { groups: await moveSessionGroup(workspaces.get(request.params.workspaceId), request.params.groupId, direction) };
});
app.post<{ Params: { workspaceId: string; sessionId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/autoname", async (request) => agents.autoName(workspaces.get(request.params.workspaceId), request.params.sessionId));
app.post<{ Params: { workspaceId: string; sessionId: string }; Body: { entryId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/fork", async (request, reply) => reply.code(201).send(await agents.fork(workspaces.get(request.params.workspaceId), request.params.sessionId, request.body?.entryId)));
app.post<{ Params: { workspaceId: string; sessionId: string }; Body: { entryId?: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/rollback", async (request) => agents.rollbackLatest(workspaces.get(request.params.workspaceId), request.params.sessionId, request.body?.entryId));
app.post<{ Params: { workspaceId: string; sessionId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/rollback/restore", async (request, reply) => { await agents.restoreRollback(workspaces.get(request.params.workspaceId), request.params.sessionId); return reply.code(204).send(); });
app.patch<{ Params: { workspaceId: string; sessionId: string; itemId: string }; Body: { direction?: "up" | "down"; mode?: "steering" | "followUp"; operationId?: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/queue/:itemId", async (request) => agents.updateQueue(workspaces.get(request.params.workspaceId), request.params.sessionId, request.params.itemId, request.body || {}, request.body?.operationId));
app.delete<{ Params: { workspaceId: string; sessionId: string; itemId: string }; Querystring: { operationId?: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/queue/:itemId", async (request) => agents.takeQueuedMessage(workspaces.get(request.params.workspaceId), request.params.sessionId, request.params.itemId, request.query.operationId));
app.post<{ Params: { workspaceId: string; sessionId: string }; Body: { operationId?: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/queue/merge-follow-ups", async (request) => agents.mergeFollowUps(workspaces.get(request.params.workspaceId), request.params.sessionId, request.body?.operationId));
app.patch<{ Params: { workspaceId: string; sessionId: string }; Body: { name?: string; pinned?: boolean; archived?: boolean; groups?: string[] } }>("/api/workspaces/:workspaceId/sessions/:sessionId", async (request) => {
  const patch: { name?: string; pinned?: boolean; archived?: boolean; groups?: string[] } = {};
  if (typeof request.body?.name === "string") patch.name = request.body.name;
  if (typeof request.body?.pinned === "boolean") patch.pinned = request.body.pinned;
  if (typeof request.body?.archived === "boolean") patch.archived = request.body.archived;
  if (Array.isArray(request.body?.groups) && request.body.groups.every((id) => typeof id === "string")) patch.groups = request.body.groups;
  if (Object.keys(patch).length === 0) throw Object.assign(new Error("Provide a session update"), { statusCode: 400 });
  return agents.updateSession(workspaces.get(request.params.workspaceId), request.params.sessionId, patch);
});
app.delete<{ Params: { workspaceId: string; sessionId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId", async (request, reply) => {
  await agents.delete(workspaces.get(request.params.workspaceId), request.params.sessionId);
  return reply.code(204).send();
});

app.get<{ Params: { workspaceId: string; sessionId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/subagents", async (request) => {
  const workspace = workspaces.get(request.params.workspaceId);
  await agents.subagents.store.load(workspace);
  return agents.subagents.store.state(workspace, request.params.sessionId);
});
app.post<{ Params: { workspaceId: string; sessionId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/reload", async (request, reply) => {
  await agents.reloadSessionResources(workspaces.get(request.params.workspaceId), request.params.sessionId);
  return reply.code(204).send();
});
app.post<{ Params: { workspaceId: string; sessionId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/abort", async (request, reply) => {
  await agents.abort(workspaces.get(request.params.workspaceId), request.params.sessionId);
  return reply.code(204).send();
});
app.post<{ Params: { workspaceId: string; sessionId: string; toolCallId: string }; Body: { answers?: unknown } }>("/api/workspaces/:workspaceId/sessions/:sessionId/questions/:toolCallId/answer", async (request, reply) => {
  await agents.answerQuestion(workspaces.get(request.params.workspaceId), request.params.sessionId, request.params.toolCallId, request.body?.answers);
  return reply.code(204).send();
});
app.post<{ Params: { workspaceId: string; sessionId: string; toolCallId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/questions/:toolCallId/dismiss", async (request, reply) => {
  await agents.dismissQuestion(workspaces.get(request.params.workspaceId), request.params.sessionId, request.params.toolCallId);
  return reply.code(204).send();
});
app.post<{ Params: { workspaceId: string; sessionId: string; approvalId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/approvals/:approvalId/approve", async (request, reply) => {
  await agents.decideApproval(workspaces.get(request.params.workspaceId), request.params.sessionId, request.params.approvalId, true);
  return reply.code(204).send();
});
app.post<{ Params: { workspaceId: string; sessionId: string; approvalId: string } }>("/api/workspaces/:workspaceId/sessions/:sessionId/approvals/:approvalId/deny", async (request, reply) => {
  await agents.decideApproval(workspaces.get(request.params.workspaceId), request.params.sessionId, request.params.approvalId, false);
  return reply.code(204).send();
});

app.get<{ Params: { workspaceId: string; sessionId: string }; Querystring: { message?: string; start?: string; leafEntryId?: string; snapshotsOnly?: string; stream?: string } }>("/ws/agent/:workspaceId/:sessionId", { websocket: true }, (socket, request) => {
  startHeartbeat(socket, { notice: true });
  const workspace = workspaces.get(request.params.workspaceId);
  const targetMessage = request.query.message?.trim() || undefined;
  const requestedStart = Number(request.query.start);
  const connection = agents.connect(workspace, request.params.sessionId, socket, { targetMessage, leafEntryId: request.query.leafEntryId, snapshotsOnly: request.query.snapshotsOnly === "1", stream: request.query.stream, start: Number.isInteger(requestedStart) && requestedStart >= 0 ? requestedStart : undefined });
  const onMessage = async (raw: Buffer) => {
    try {
      const message = JSON.parse(raw.toString()) as { type?: string; text?: string; name?: string; provider?: string; model?: string; level?: string; value?: string; presetId?: string; instructions?: string; attachments?: Array<{ name: string; mimeType: string; data: string }>; toolCallId?: string; answers?: unknown; approvalId?: string };
      if (request.query.leafEntryId && message.type !== "load-earlier") throw Object.assign(new Error("Open the current conversation to send commands"), { statusCode: 409 });
      if (message.type === "prompt" && (message.text?.trim() || message.attachments?.length)) await agents.prompt(workspace, request.params.sessionId, message.text || "", message.attachments || []);
      else if (message.type === "load-earlier") agents.loadEarlier(workspace, request.params.sessionId, socket);
      else if (message.type === "abort") await agents.abort(workspace, request.params.sessionId);
      else if (message.type === "compact") await agents.compact(workspace, request.params.sessionId, message.instructions);
      else if (message.type === "answer-question" && message.toolCallId) await agents.answerQuestion(workspace, request.params.sessionId, message.toolCallId, message.answers);
      else if (message.type === "dismiss-question" && message.toolCallId) await agents.dismissQuestion(workspace, request.params.sessionId, message.toolCallId);
      else if (message.type === "approve-tool" && message.approvalId) await agents.decideApproval(workspace, request.params.sessionId, message.approvalId, true);
      else if (message.type === "deny-tool" && message.approvalId) await agents.decideApproval(workspace, request.params.sessionId, message.approvalId, false);
      else if (message.type === "rename-session" && message.name?.trim()) await agents.updateSession(workspace, request.params.sessionId, { name: message.name });
      else if (message.type === "set-model" && message.provider && message.model) await agents.setModel(workspace, request.params.sessionId, message.provider, message.model);
      else if (message.type === "set-thinking-level" && message.level) await agents.setThinkingLevel(workspace, request.params.sessionId, message.level);
      else if (message.type === "set-cache-retention" && message.value) await agents.setCacheRetention(workspace, request.params.sessionId, message.value);
      else if (message.type === "set-model-preset" && message.presetId !== undefined) await agents.setModelPreset(workspace, request.params.sessionId, message.presetId);
      else socket.send(JSON.stringify({ type: "error", message: "Unknown agent command" }));
    } catch (error) {
      socket.send(JSON.stringify({ type: "error", message: error instanceof Error ? error.message : "Agent command failed" }));
    }
  };
  socket.on("message", onMessage);
  connection.catch((error) => {
    socket.send(JSON.stringify({ type: "error", message: error instanceof Error ? error.message : "Agent connection failed" }));
    socket.close();
  });
  socket.on("close", () => {
    socket.off("message", onMessage);
    void connection.then((disconnect) => disconnect()).catch(() => undefined);
  });
});

app.get<{ Params: { workspaceId: string } }>("/ws/terminal/:workspaceId", { websocket: true }, (socket, request) => {
  startHeartbeat(socket);
  const pending: Buffer[] = [];
  const bufferInput = (raw: Buffer) => pending.push(raw);
  socket.on("message", bufferInput);
  void loadGlobalPreferences().then((preferences) => {
    socket.off("message", bufferInput);
    if (socket.readyState === socket.OPEN) {
      terminals.openTemporary(request.params.workspaceId, socket, preferences.terminal);
      for (const raw of pending) socket.emit("message", raw);
    }
  }).catch((error) => {
    socket.off("message", bufferInput);
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: "error", message: error instanceof Error ? error.message : "Terminal connection failed" }));
    socket.close();
  });
});
app.get<{ Params: { workspaceId: string; terminalId: string }; Querystring: { offset?: string } }>("/ws/terminal/:workspaceId/:terminalId", { websocket: true }, (socket, request) => {
  startHeartbeat(socket);
  try { terminals.connect(request.params.workspaceId, request.params.terminalId, socket, request.query.offset ?? "0"); }
  catch (error) {
    socket.send(JSON.stringify({ type: "error", message: error instanceof Error ? error.message : "Terminal connection failed" }));
    socket.close(1008, "Terminal connection rejected");
  }
});

const serverDir = dirname(fileURLToPath(import.meta.url));
const webDist = resolve(serverDir, "../../web/dist");
const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

async function serveWebAsset(pathname: string, reply: import("fastify").FastifyReply) {
  const clean = pathname.replace(/^\/+/, "");
  let target = resolve(webDist, clean || "index.html");
  if (target !== webDist && !target.startsWith(webDist + sep)) return reply.code(404).send();
  try {
    if (!(await stat(target)).isFile()) throw new Error("Not a file");
  } catch {
    if (extname(clean)) return reply.code(404).send();
    target = join(webDist, "index.html");
  }
  reply.type(mimeTypes[extname(target)] || "application/octet-stream");
  if (/\.[a-f0-9]{8,}\./.test(target)) reply.header("Cache-Control", "public, max-age=31536000, immutable");
  else reply.header("Cache-Control", "no-cache");
  return reply.send(await readFile(target));
}
app.get("/", async (_request, reply) => serveWebAsset("", reply));
app.get<{ Params: { "*": string } }>("/*", async (request, reply) => serveWebAsset(request.params["*"], reply));

let shutdownPromise: Promise<void> | undefined;
const shutdown = () => shutdownPromise ??= (async () => {
  terminals.dispose();
  await agents.dispose();
  await app.close();
})();
const exit = () => void shutdown().finally(() => process.exit(0));
process.once("SIGINT", exit);
process.once("SIGTERM", exit);
process.on("message", (message) => { if (typeof message === "object" && message !== null && "type" in message && message.type === "pi-ark-shutdown") exit(); });

await app.listen(config.listen);
