import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-model-presets-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
process.env.PI_CODING_AGENT_DIR = process.env.PI_ARK_AGENT_DIR;
const workspace = { id: "model-presets", name: "Model presets", path: join(directory, "workspace") };
const { defaultModelPresetSettings, resolveModelPreset, resolveModelPresetTier, validateModelPresetSettings } = await import("../apps/server/src/model-presets.ts");
const { SettingsService } = await import("../apps/server/src/settings.ts");
const { getSessionMetadata, setSessionMetadata } = await import("../apps/server/src/session-metadata.ts");
const { loadConfig } = await import("../apps/server/src/config.ts");

function model(provider: string, id: string, reasoning = false) {
  return { provider, id, name: id, api: "openai-responses", baseUrl: "https://example.com", reasoning, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 10000 };
}

const available = [model("alpha", "one"), model("alpha", "two", true), model("beta", "three")];
const enabledModels: string[] = ["alpha/two", "beta/three"];
const manager = {
  reload: async () => undefined,
  getEnabledModels: () => enabledModels,
  setEnabledModels: async () => undefined,
  getDefaultProvider: () => "alpha",
  getDefaultModel: () => "two",
  getDefaultThinkingLevel: () => "high",
  setDefaultModelAndProvider: async () => undefined,
  setDefaultThinkingLevel: async () => undefined,
  flush: async () => undefined,
  drainErrors: () => [],
};
const models = {
  getAvailable: async () => available,
  getAvailableSnapshot: () => available,
  getProviders: () => [{ id: "alpha", name: "Alpha", auth: {} }, { id: "beta", name: "Beta", auth: {} }],
  getProvider: (providerId: string) => providerId === "alpha" || providerId === "beta" ? { id: providerId, auth: {} } : undefined,
  getModel: (providerId: string, modelId: string) => available.find((candidate) => candidate.provider === providerId && candidate.id === modelId),
  isUsingSubscription: () => false,
  refresh: async () => ({ aborted: false, errors: new Map() }),
};
const settings = Object.assign(Object.create(SettingsService.prototype), { manager, models }) as InstanceType<typeof SettingsService>;

try {
  await mkdir(process.env.PI_ARK_AGENT_DIR!, { recursive: true });
  await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ listen: { host: "127.0.0.1", port: 1 }, tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [] }));

  const seeded = defaultModelPresetSettings();
  assert.equal(seeded.presets.length, 1);
  assert.equal(seeded.presets[0].tiers.length, 1);
  assert.equal(seeded.presets[0].tiers[0].model, null, "the seeded tier inherits the main Session");
  assert.equal(seeded.defaultPresetId, seeded.presets[0].id);
  assert.equal((await loadConfig()).preferences.modelPresets.presets.length, 1, "an installation without presets reads the seeded preset");

  const tier = (name: string, description: string, value: unknown = null, thinkingLevel?: string) => ({ id: name, name, description, model: value, ...(thinkingLevel ? { thinkingLevel } : {}) });
  const valid = {
    defaultPresetId: "team",
    presets: [
      { id: "team", name: "Team", tiers: [tier("inherit", "Use the main Session model."), tier("deep", "Reasoning work.", { provider: "alpha", id: "two" }, "high")] },
      { id: "cheap", name: "Cheap", tiers: [tier("fast", "Short lookups.", { provider: "beta", id: "three" }, "off")] },
    ],
  };

  assert.throws(() => validateModelPresetSettings({ presets: [] }), /at least one model preset/);
  assert.throws(() => validateModelPresetSettings({ presets: [{ name: "Empty", tiers: [] }] }), /needs at least one tier/);
  assert.throws(() => validateModelPresetSettings({ presets: [{ name: "Dup", tiers: [tier("same", "First."), tier("same", "Second.")] }] }), /two tiers named/);
  assert.throws(() => validateModelPresetSettings({ presets: [{ name: "No description", tiers: [tier("plain", "")] }] }), /needs a description/);
  assert.throws(() => validateModelPresetSettings({ presets: [{ name: "No level", tiers: [tier("deep", "Reasoning work.", { provider: "alpha", id: "two" })] }] }), /needs a thinking level/);
  assert.throws(() => validateModelPresetSettings({ presets: [{ name: "Twice", tiers: [tier("inherit", "A.")] }, { name: "twice", tiers: [tier("inherit", "B.")] }] }), /Two model presets are named/);
  assert.throws(() => validateModelPresetSettings({ presets: [{ name: "Wrong default", tiers: [tier("inherit", "A.")] }], defaultPresetId: "missing" }), /must be one of the presets/);

  const validated = validateModelPresetSettings({ ...valid, presets: [{ id: "team", name: "Team", tiers: [{ name: "inherit", description: "Use the main Session model." }] }] });
  assert.equal(validated.presets[0].tiers[0].name, "inherit");
  assert.ok(validated.presets[0].tiers[0].id, "a tier without an id receives one");
  assert.equal(validated.defaultPresetId, "team", "a missing default points at the first preset");

  await assert.rejects(() => settings.saveModelPresets({ ...valid, presets: [{ id: "team", name: "Team", tiers: [tier("deep", "Reasoning work.", { provider: "alpha", id: "one" }, "high")] }] }), /not enabled/);
  await assert.rejects(() => settings.saveModelPresets({ ...valid, presets: [{ id: "team", name: "Team", tiers: [tier("deep", "Reasoning work.", { provider: "beta", id: "three" }, "high")] }] }), /does not support/);

  const saved = await settings.saveModelPresets(valid);
  assert.equal(saved.presets.length, 2);
  assert.equal(saved.defaultPresetId, "team");
  assert.deepEqual((await settings.getModelPresets()).presets.map((preset) => preset.id), ["team", "cheap"]);
  const disk = JSON.parse(await readFile(join(process.env.PI_ARK_HOME!, "config.json"), "utf8"));
  assert.equal(disk.preferences.modelPresets.presets[0].tiers[1].thinkingLevel, "high", "the tier thinking level reaches config.json");
  assert.equal(disk.preferences.modelPresets.presets[0].tiers[0].model, null, "an inheriting tier stores no model");

  const parentModel = available[1];
  const inherited = await settings.resolveModelTier({ presetId: "team", tierName: "inherit", parentModel: parentModel as never, parentThinkingLevel: "low" });
  assert.equal(inherited.model.id, "two");
  assert.equal(inherited.thinkingLevel, "low", "an inheriting tier keeps the parent thinking level");
  assert.equal(inherited.tier.name, "inherit");
  const deep = await settings.resolveModelTier({ presetId: "team", tierName: "DEEP", parentModel: parentModel as never, parentThinkingLevel: "off" });
  assert.equal(deep.model.id, "two");
  assert.equal(deep.thinkingLevel, "high");
  assert.equal(deep.preset.name, "Team");
  assert.equal(deep.tier.name, "deep", "a tier name matches without regard to case");
  const fallback = await settings.resolveModelTier({ presetId: "deleted-preset", tierName: "deep", parentModel: parentModel as never, parentThinkingLevel: "off" });
  assert.equal(fallback.preset.id, "team", "an unknown preset falls back to the default preset");
  await assert.rejects(() => settings.resolveModelTier({ presetId: "team", tierName: "turbo", parentModel: parentModel as never, parentThinkingLevel: "off" }), /Unknown model tier. Use one of: inherit, deep/);

  assert.equal(resolveModelPreset(await settings.getModelPresets(), "cheap").name, "Cheap");
  assert.equal(resolveModelPreset(await settings.getModelPresets(), undefined).id, "team");
  assert.equal(resolveModelPresetTier(resolveModelPreset(await settings.getModelPresets(), "cheap"), "fast").model?.id, "three");

  assert.equal((await setSessionMetadata(workspace, "session-a", { modelPreset: "cheap" })).modelPreset, "cheap");
  assert.equal((await getSessionMetadata(workspace))["session-a"].modelPreset, "cheap");
  const cleared = await setSessionMetadata(workspace, "session-a", { modelPreset: undefined });
  assert.equal("modelPreset" in cleared, false, "clearing the Session preset removes the stored value");

  await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ listen: { host: "127.0.0.1", port: 1 }, tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [], preferences: { modelPresets: { defaultPresetId: "ghost", presets: [{ id: "kept", name: "Kept", tiers: [{ id: "a", name: "a", description: "Kept tier.", model: null }, { id: "b", name: "b", description: "No level", model: { provider: "alpha", id: "two" } }] }, { id: "empty", name: "Empty", tiers: [] }] } } }));
  const normalized = (await loadConfig()).preferences.modelPresets;
  assert.equal(normalized.presets.length, 1, "presets without tiers are dropped when the config loads");
  assert.equal(normalized.presets[0].tiers.length, 1, "a tier with a model and no thinking level is dropped");
  assert.equal(normalized.defaultPresetId, "kept", "an unknown default preset falls back to the first preset");

  await writeFile(join(process.env.PI_ARK_HOME!, "config.json"), JSON.stringify({ listen: { host: "127.0.0.1", port: 1 }, tls: { keyPath: "/tmp/key", certPath: "/tmp/cert" }, auth: { username: "check", passwordHash: "check" }, workspaces: [], preferences: { modelPresets: { presets: [] } } }));
  assert.equal((await loadConfig()).preferences.modelPresets.presets[0].tiers[0].model, null, "an empty preset list reads the seeded preset");

  console.log("model preset checks passed");
} finally {
  await import("node:fs/promises").then(({ rm }) => rm(directory, { recursive: true, force: true }));
}
