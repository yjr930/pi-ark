import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupTmpDirectory } from "./tmp-cleanup.ts";

const directory = await mkdtemp(join(tmpdir(), "pi-ark-release-progress-"));
process.env.PI_ARK_HOME = join(directory, "home");
process.env.PI_ARK_AGENT_DIR = join(directory, "home", "pi-agent");
process.env.PI_CODING_AGENT_DIR = process.env.PI_ARK_AGENT_DIR;
try {
  const { applyUpdateLine, idleUpdateProgress, PiCoreService } = await import("../apps/server/src/pi-core.ts");
  const megabyte = 1024 * 1024;

  let progress = { ...idleUpdateProgress(), stage: "checking" as const, message: "Checking the latest Pi-Ark release", updatedAt: Date.now() };
  progress = applyUpdateLine(progress, "Latest Pi-Ark release: 0.1.18");
  assert.equal(progress.stage, "checking");
  assert.equal(progress.targetVersion, "0.1.18");
  progress = applyUpdateLine(progress, "Downloading pi-ark-0.1.18-linux-x64.tar.gz");
  assert.equal(progress.stage, "downloading");
  assert.equal(progress.receivedBytes, 0);
  progress = applyUpdateLine(progress, "Downloaded 13.7 MB of 45.6 MB");
  assert.equal(progress.stage, "downloading");
  assert.equal(progress.receivedBytes, Math.round(13.7 * megabyte));
  assert.equal(progress.totalBytes, Math.round(45.6 * megabyte));
  progress = applyUpdateLine(progress, "Downloaded 45.6 MB");
  assert.equal(progress.receivedBytes, Math.round(45.6 * megabyte));
  assert.equal(progress.totalBytes, Math.round(45.6 * megabyte), "the last known total is kept");
  progress = applyUpdateLine(progress, "Verifying Pi-Ark 0.1.18");
  assert.equal(progress.stage, "verifying");
  progress = applyUpdateLine(progress, "Installing Pi-Ark 0.1.18");
  assert.equal(progress.stage, "installing");
  progress = applyUpdateLine(progress, "Pi-Ark updated to 0.1.18");
  assert.equal(progress.stage, "ready");
  assert.equal(progress.targetVersion, "0.1.18");
  assert.equal(progress.error, undefined);

  const alreadyCurrent = applyUpdateLine({ ...idleUpdateProgress(), stage: "checking" }, "Pi-Ark 0.1.18 is already current");
  assert.equal(alreadyCurrent.stage, "ready");
  assert.equal(alreadyCurrent.targetVersion, "0.1.18");

  const unknown = applyUpdateLine({ ...idleUpdateProgress(), stage: "installing" }, "Some unexpected output");
  assert.equal(unknown.stage, "installing", "unknown output keeps the current stage");
  assert.deepEqual(unknown.log, ["Some unexpected output"]);

  let lines = idleUpdateProgress();
  for (let index = 0; index < 60; index += 1) lines = applyUpdateLine(lines, `line ${index}`);
  assert.equal(lines.log.length, 40, "the log keeps the most recent lines");

  const service = new PiCoreService();
  await assert.rejects(service.update(), /require an installed release/, "a development checkout refuses to update");
  await assert.rejects(service.restartAfterUpdate(), /No installed update is waiting for a restart/, "a restart needs a finished update");
  console.log("release update progress checks passed");
} finally {
  await cleanupTmpDirectory(directory);
}
