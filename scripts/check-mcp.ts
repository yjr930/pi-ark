import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const temporaryRoot = join(process.cwd(), ".tmp");
await mkdir(temporaryRoot, { recursive: true });
const directory = await mkdtemp(join(temporaryRoot, "pi-ark-mcp-"));
const arkHome = join(directory, "home");
const agentDir = join(arkHome, "pi-agent");
const workspace = { id: "mcp-check", name: "MCP check", path: join(directory, "workspace") };
process.env.PI_ARK_HOME = arkHome;
process.env.PI_ARK_AGENT_DIR = agentDir;
process.env.PI_CODING_AGENT_DIR = agentDir;

const playwrightCli = join(dirname(createRequire(import.meta.url).resolve("@playwright/mcp")), "cli.js");
const expectedNode = process.env.PI_ARK_NODE_PATH || process.execPath;

try {
  const { McpService, encodingForCodePage, playwrightBrowsersDirectory, processLaunchPlan } = await import("../apps/server/src/mcp.ts");
  await mkdir(agentDir, { recursive: true });
  await mkdir(workspace.path, { recursive: true });
  const service = new McpService();
  await service.ensureConfig();

  const configPath = join(agentDir, "mcp.json");
  const config = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  const playwrightConfig = config.mcpServers.playwright;
  assert.ok(playwrightConfig, "ensureConfig must write the default playwright entry");
  assert.equal(playwrightConfig.enabled, false);
  assert.equal(playwrightConfig.exposure, "codemode");
  assert.equal(playwrightConfig.command, expectedNode, "the default playwright entry must launch through the node executable");
  assert.deepEqual(playwrightConfig.args, [playwrightCli, "--browser=chromium", "--headless", "--caps=config,network,storage,devtools,vision"]);
  assert.equal(playwrightConfig.description, "Browser automation for web pages");

  const exaConfig = config.mcpServers.exa;
  assert.ok(exaConfig, "ensureConfig must write the default exa entry");
  assert.equal(exaConfig.url, undefined, "the default exa entry must not connect to the hosted server directly");
  assert.equal(typeof exaConfig.command, "string");
  assert.match(String((exaConfig.args as string[])[0]), /agent-tools[\\/]exa-proxy\.js$/);
  assert.equal(exaConfig.enabled, true);
  assert.equal(exaConfig.exposure, "codemode");
  assert.match(String(exaConfig.description), /objective/);
  assert.match(String(exaConfig.description), /429/, "the exa description must explain how to treat a 429");

  const configured = await service.listConfigured();
  const exaEntry = configured.find((server) => server.name === "exa");
  assert.ok(exaEntry, "listConfigured must return the default exa server");
  assert.equal(exaEntry.source, "built-in");
  assert.equal(exaEntry.enabled, true);
  await service.setEnabled("exa", false, workspace);

  const listed = await service.list(workspace);
  assert.deepEqual(listed.errors, []);
  const playwright = listed.servers.find((server) => server.name === "playwright");
  assert.ok(playwright, "list must return the default playwright server");
  assert.equal(playwright.source, "built-in");
  assert.equal(playwright.enabled, false);
  assert.equal(playwright.exposure, "codemode");
  assert.equal(playwright.state, "disabled");
  assert.equal(playwright.advanced, true);

  await service.setEnabled("playwright", true, workspace);
  const updated = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.equal(updated.mcpServers.playwright.enabled, true);
  assert.equal(updated.mcpServers.playwright.exposure, "codemode");

  await service.setAdvanced("playwright", false);
  const basic = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(basic.mcpServers.playwright.args, [playwrightCli, "--browser=chromium", "--headless"]);
  const basicListed = await service.list(workspace);
  assert.equal(basicListed.servers.find((server) => server.name === "playwright")?.advanced, false);
  await service.setAdvanced("playwright", true);
  const advanced = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(advanced.mcpServers.playwright.args, [playwrightCli, "--browser=chromium", "--headless", "--caps=config,network,storage,devtools,vision"]);

  const operatorEntry = {
    command: "npx",
    args: ["@playwright/mcp@0.0.85", "--isolated", "--caps=config,network,storage,devtools,vision"],
    enabled: true,
    exposure: "direct",
    description: "Operator playwright entry",
    timeout: 1234,
    env: { PLAYWRIGHT_BROWSERS_PATH: "/srv/browsers" },
  };
  await writeFile(configPath, JSON.stringify({ mcpServers: { playwright: operatorEntry } }));
  const migrated = new McpService();
  await migrated.ensureConfig();
  const migratedConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  const migratedPlaywright = migratedConfig.mcpServers.playwright;
  assert.equal(migratedPlaywright.command, expectedNode, "a legacy npx entry must launch through the node executable");
  assert.deepEqual(migratedPlaywright.args, [playwrightCli, "--isolated", "--caps=config,network,storage,devtools,vision"], "the migration must keep operator flags and the capability flag");
  assert.equal(migratedPlaywright.enabled, true, "the migration must keep the enabled switch");
  assert.equal(migratedPlaywright.exposure, "direct", "the migration must keep the exposure");
  assert.equal(migratedPlaywright.description, "Operator playwright entry", "the migration must keep the description");
  assert.equal(migratedPlaywright.timeout, 1234, "the migration must keep the timeout");
  assert.deepEqual(migratedPlaywright.env, { PLAYWRIGHT_BROWSERS_PATH: "/srv/browsers" }, "the migration must keep the environment");
  assert.ok(migratedConfig.mcpServers.exa, "ensureConfig must add the exa entry to an existing config");

  const migratedStat = await stat(configPath, { bigint: true });
  await new McpService().ensureConfig();
  const repeatedStat = await stat(configPath, { bigint: true });
  assert.equal(repeatedStat.mtimeNs, migratedStat.mtimeNs, "a second ensureConfig must not write the migrated configuration");

  const legacyDefaults = { mcpServers: { playwright: { command: "npx", args: ["@playwright/mcp@0.0.85"], enabled: false }, exa: migratedConfig.mcpServers.exa } };
  await writeFile(configPath, JSON.stringify(legacyDefaults));
  await new McpService().ensureConfig();
  const defaultsConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(defaultsConfig.mcpServers.playwright.args, [playwrightCli, "--browser=chromium", "--headless"], "the migration must add the default browser arguments in the same pass");
  const defaultsStat = await stat(configPath, { bigint: true });
  await new McpService().ensureConfig();
  assert.equal((await stat(configPath, { bigint: true })).mtimeNs, defaultsStat.mtimeNs, "the migrated default arguments must stay stable on a second start");

  const alreadyMigrated = {
    mcpServers: {
      playwright: { command: expectedNode, args: [playwrightCli, "--browser=chromium", "--headless"], enabled: true, exposure: "direct", description: "Operator playwright entry" },
      exa: migratedConfig.mcpServers.exa,
    },
  };
  await writeFile(configPath, JSON.stringify(alreadyMigrated));
  const unchangedStat = await stat(configPath, { bigint: true });
  await new McpService().ensureConfig();
  const unchangedConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(unchangedConfig.mcpServers.playwright, alreadyMigrated.mcpServers.playwright, "an entry that already launches the cli through node must stay unchanged");
  assert.equal((await stat(configPath, { bigint: true })).mtimeNs, unchangedStat.mtimeNs, "an unchanged configuration must not be rewritten");

  const previousReleaseCli = join(directory, "releases", "0.1.19", "node_modules", "@playwright", "mcp", "cli.js");
  const previousRelease = {
    mcpServers: {
      playwright: {
        command: expectedNode,
        args: [previousReleaseCli, "--isolated", "--caps=config,network,storage,devtools,vision"],
        enabled: true,
        exposure: "direct",
        description: "Operator playwright entry",
        timeout: 4321,
        env: { PLAYWRIGHT_BROWSERS_PATH: "/srv/browsers" },
      },
      exa: migratedConfig.mcpServers.exa,
    },
  };
  await writeFile(configPath, JSON.stringify(previousRelease));
  await new McpService().ensureConfig();
  const previousConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  const previousPlaywright = previousConfig.mcpServers.playwright;
  assert.equal(previousPlaywright.command, expectedNode, "a repointed entry must keep launching through the node executable");
  assert.deepEqual(previousPlaywright.args, [playwrightCli, "--isolated", "--caps=config,network,storage,devtools,vision"], "the repoint must keep every other argument");
  assert.equal(previousPlaywright.enabled, true, "the repoint must keep the enabled switch");
  assert.equal(previousPlaywright.exposure, "direct", "the repoint must keep the exposure");
  assert.equal(previousPlaywright.description, "Operator playwright entry", "the repoint must keep the description");
  assert.equal(previousPlaywright.timeout, 4321, "the repoint must keep the timeout");
  assert.deepEqual(previousPlaywright.env, { PLAYWRIGHT_BROWSERS_PATH: "/srv/browsers" }, "the repoint must keep the environment");
  assert.deepEqual(Object.keys(previousPlaywright).sort(), Object.keys(previousRelease.mcpServers.playwright).sort(), "the repoint must keep every field of the entry");
  const previousStat = await stat(configPath, { bigint: true });
  await new McpService().ensureConfig();
  assert.equal((await stat(configPath, { bigint: true })).mtimeNs, previousStat.mtimeNs, "the repointed entry must stay stable on a second start");

  const previousReleaseDefaults = {
    mcpServers: {
      playwright: { command: expectedNode, args: [previousReleaseCli], enabled: false },
      exa: migratedConfig.mcpServers.exa,
    },
  };
  await writeFile(configPath, JSON.stringify(previousReleaseDefaults));
  await new McpService().ensureConfig();
  const previousDefaultsConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(previousDefaultsConfig.mcpServers.playwright.args, [playwrightCli, "--browser=chromium", "--headless"], "the repoint and the default browser arguments land in the same pass");

  const currentReleaseEntry = { command: expectedNode, args: [playwrightCli, "--isolated"], enabled: true, description: "Current release" };
  await writeFile(configPath, JSON.stringify({ mcpServers: { playwright: currentReleaseEntry, exa: migratedConfig.mcpServers.exa } }));
  const currentReleaseStat = await stat(configPath, { bigint: true });
  await new McpService().ensureConfig();
  const currentReleaseConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(currentReleaseConfig.mcpServers.playwright, currentReleaseEntry, "a stored cli path that equals the running install must stay unchanged");
  assert.equal((await stat(configPath, { bigint: true })).mtimeNs, currentReleaseStat.mtimeNs, "a current cli path must not cause a write");

  const customCliEntry = { command: "/opt/custom/playwright-mcp", args: [previousReleaseCli], enabled: false, description: "Custom launcher" };
  await writeFile(configPath, JSON.stringify({ mcpServers: { playwright: customCliEntry, exa: migratedConfig.mcpServers.exa } }));
  const customCliStat = await stat(configPath, { bigint: true });
  await new McpService().ensureConfig();
  const customCliConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(customCliConfig.mcpServers.playwright, customCliEntry, "a custom command must stay untouched even when args[0] is a cli path");
  assert.equal((await stat(configPath, { bigint: true })).mtimeNs, customCliStat.mtimeNs, "a custom command with a cli argument must not cause a write");

  const customEntry = { command: "/opt/custom/playwright-mcp", args: ["--headless", "--isolated"], enabled: false, description: "Custom launcher" };
  await writeFile(configPath, JSON.stringify({ mcpServers: { playwright: customEntry, exa: migratedConfig.mcpServers.exa } }));
  const customStat = await stat(configPath, { bigint: true });
  await new McpService().ensureConfig();
  const customConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(customConfig.mcpServers.playwright, customEntry, "an operator command must stay unchanged");
  assert.equal((await stat(configPath, { bigint: true })).mtimeNs, customStat.mtimeNs, "a custom command must not cause a write");

  const otherPackage = { command: "npx", args: ["@playwright/mcp@0.0.84", "--headless"], enabled: false };
  await writeFile(configPath, JSON.stringify({ mcpServers: { playwright: otherPackage, exa: migratedConfig.mcpServers.exa } }));
  await new McpService().ensureConfig();
  const otherPackageConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(otherPackageConfig.mcpServers.playwright, otherPackage, "a different package string must stay unchanged");

  const legacyExa = {
    mcpServers: {
      playwright: { command: "npx", args: ["@playwright/mcp@0.0.85"], enabled: false },
      exa: {
        url: "https://mcp.exa.ai/mcp",
        enabled: false,
        exposure: "codemode",
        description: "Web search and page content fetching (Exa). Use for current technical docs, papers and news. web_search_exa requires query and objective: objective names the documents that should rank first and the facts to extract. web_fetch_exa takes urls.",
      },
    },
  };
  await writeFile(configPath, JSON.stringify(legacyExa));
  const upgraded = new McpService();
  await upgraded.ensureConfig();
  const upgradedConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  const upgradedExa = upgradedConfig.mcpServers.exa;
  assert.equal(upgradedExa.url, undefined, "the shipped hosted-url entry must be upgraded to the queue proxy");
  assert.equal(typeof upgradedExa.command, "string");
  assert.equal(upgradedExa.enabled, false, "the upgrade must keep the enabled switch");
  assert.match(String(upgradedExa.description), /429/);

  const staleExa = JSON.parse(JSON.stringify(upgradedConfig)) as { mcpServers: Record<string, Record<string, unknown>> };
  staleExa.mcpServers.exa.args = [join(directory, "releases/0.0.1/apps/server/dist/agent-tools/exa-proxy.js")];
  await writeFile(configPath, JSON.stringify(staleExa));
  const repointed = new McpService();
  await repointed.ensureConfig();
  const repointedConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  const expectedProxy = fileURLToPath(new URL("../apps/server/src/agent-tools/exa-proxy.js", import.meta.url));
  assert.deepEqual(repointedConfig.mcpServers.exa.args, [expectedProxy], "a proxy path from an older release must point at the running install");

  const trust = JSON.parse(await readFile(join(agentDir, "trust.json"), "utf8")) as Record<string, boolean>;
  const trustedPath = resolve(workspace.path);
  const trusted = Object.keys(trust).some((path) => process.platform === "win32" ? path.toLowerCase() === trustedPath.toLowerCase() : path === trustedPath);
  assert.equal(trusted, true, "a registered workspace must be trusted for project MCP config");

  const projectConfigPath = join(workspace.path, ".pi", "mcp.json");
  await mkdir(dirname(projectConfigPath), { recursive: true });
  await writeFile(projectConfigPath, JSON.stringify({ mcpServers: { "project-check": { command: "echo", args: ["hi"], enabled: false } } }));
  const withProject = await service.list(workspace);
  const projectServer = withProject.servers.find((server) => server.name === "project-check");
  assert.ok(projectServer, "a server from the workspace .pi/mcp.json must be listed");
  assert.equal(projectServer.source, "project");
  assert.equal(projectServer.enabled, false);
  await service.setEnabled("project-check", true, workspace);
  const projectConfig = JSON.parse(await readFile(projectConfigPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.equal(projectConfig.mcpServers["project-check"].enabled, true);
  const globalConfig = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, unknown> };
  assert.equal(globalConfig.mcpServers["project-check"], undefined, "a project server must not be copied into the global config");

  assert.equal(playwrightBrowsersDirectory({ platform: "linux", home: "/home/ark", env: {} }), posix.join("/home/ark", ".cache", "ms-playwright"));
  assert.equal(playwrightBrowsersDirectory({ platform: "linux", home: "/home/ark", env: { XDG_CACHE_HOME: "/var/cache/ark" } }), posix.join("/var/cache/ark", "ms-playwright"));
  assert.equal(playwrightBrowsersDirectory({ platform: "darwin", home: "/Users/ark", env: {} }), posix.join("/Users/ark", "Library", "Caches", "ms-playwright"));
  assert.equal(playwrightBrowsersDirectory({ platform: "win32", home: "C:\\Users\\ark", env: { LOCALAPPDATA: "C:\\Users\\ark\\AppData\\Local" } }), win32.join("C:\\Users\\ark\\AppData\\Local", "ms-playwright"));
  assert.equal(playwrightBrowsersDirectory({ platform: "linux", home: "/home/ark", env: { PLAYWRIGHT_BROWSERS_PATH: "/srv/browsers" } }), resolve("/srv/browsers"));

  const expectedBrowserDirectory = process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== "0"
    ? resolve(process.env.PLAYWRIGHT_BROWSERS_PATH)
    : process.platform === "win32"
      ? win32.join(process.env.LOCALAPPDATA || win32.join(homedir(), "AppData", "Local"), "ms-playwright")
      : process.platform === "darwin"
        ? posix.join(homedir(), "Library", "Caches", "ms-playwright")
        : posix.join(process.env.XDG_CACHE_HOME || posix.join(homedir(), ".cache"), "ms-playwright");
  assert.deepEqual(processLaunchPlan("C:\\Program Files\\nodejs\\node.exe", ["cli.js", "mcp", "list"], "win32"), { command: "C:\\Program Files\\nodejs\\node.exe", args: ["cli.js", "mcp", "list"], shell: false });
  assert.equal(processLaunchPlan("npx.cmd", ["@playwright/mcp", "--headless"], "win32").shell, true);
  assert.equal(processLaunchPlan("C:\\Program Files\\Git\\bin\\bash.EXE", [], "win32").shell, false);
  assert.equal(processLaunchPlan("/usr/bin/node", [], "linux").shell, false);
  assert.equal(processLaunchPlan(process.execPath, [], process.platform).shell, process.platform === "win32" && !/\.(exe|com)$/i.test(process.execPath));
  assert.equal(encodingForCodePage(65001), "utf-8");
  assert.equal(encodingForCodePage(936), "gbk");
  assert.equal(encodingForCodePage(1252), undefined);

  const browser = await service.browserStatus();
  assert.equal(browser.directory, expectedBrowserDirectory);
  assert.equal(["not-installed", "installing", "installed", "failed"].includes(browser.state), true);
  console.log("MCP checks passed");
} finally {
  await cleanupTmpDirectory(directory);
}
