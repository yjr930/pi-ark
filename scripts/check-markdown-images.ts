import assert from "node:assert/strict";
import { MARKDOWN_IMAGE_MAX_SOURCE, workspaceImagePath, workspaceImageUrl } from "../apps/web/src/markdown-images.ts";

const workspace = "/root/workspace/pi_ark 项目";
const maximumPath = "a".repeat(MARKDOWN_IMAGE_MAX_SOURCE);
const cases: Array<[string, string | undefined, string]> = [
  ["chart.png", "chart.png", "relative path"],
  ["./shots/chart.png", "shots/chart.png", "dot relative path"],
  ["shots/./chart.png", "shots/chart.png", "inner dot segment"],
  ["shots/../chart.png", "chart.png", "inner parent segment"],
  ["shots/nested/../../chart.png", "chart.png", "parent segments inside the Workspace"],
  [`${workspace}/shots/chart.png`, "shots/chart.png", "absolute path inside the Workspace"],
  [`${workspace}/shots/../chart.png`, "chart.png", "absolute path with a parent segment"],
  [`${workspace}/`, undefined, "Workspace root itself"],
  [`${workspace}-other/chart.png`, undefined, "absolute path with a workspace prefix"],
  ["/tmp/chart.png", undefined, "absolute path outside the Workspace"],
  ["../chart.png", undefined, "relative path escaping the Workspace"],
  ["shots/../../chart.png", undefined, "relative path escaping after a directory"],
  [`${workspace}/../chart.png`, undefined, "absolute path escaping the Workspace"],
  ["https://example.com/chart.png", undefined, "https source"],
  ["http://example.com/chart.png?size=2", undefined, "http source with a query"],
  ["data:image/png;base64,iVBORw0KGgo=", undefined, "data source"],
  ["blob:https://example.com/1234", undefined, "blob source"],
  ["mailto:person@example.com", undefined, "other scheme"],
  ["//cdn.example.com/chart.png", undefined, "protocol-relative source"],
  ["shots/chart%20one.png", "shots/chart one.png", "percent-encoded space"],
  ["shots/%E4%B8%AD%E6%96%87.png", "shots/中文.png", "percent-encoded Unicode"],
  ["%2E%2E/chart.png", undefined, "percent-encoded parent segment"],
  ["%2Ftmp%2Fchart.png", undefined, "percent-encoded absolute path outside the Workspace"],
  ["https%3A%2F%2Fexample.com%2Fchart.png", undefined, "percent-encoded https source"],
  ["bad\u0000chart.png", undefined, "NUL character"],
  ["bad%00chart.png", undefined, "percent-encoded NUL character"],
  ["bad\u001fchart.png", undefined, "control character"],
  ["", undefined, "empty source"],
  [".", undefined, "current directory only"],
  ["../", undefined, "parent directory only"],
  [maximumPath, maximumPath, "maximum source length"],
  [`${maximumPath}a`, undefined, "oversized source"],
];

for (const [source, expected, label] of cases) assert.equal(workspaceImagePath(source, workspace), expected, label);
assert.equal(workspaceImagePath("chart.png", `${workspace}/`), "chart.png", "workspace path with a trailing separator");

const windowsWorkspace = "C:\\Workspace\\项目";
assert.equal(workspaceImagePath("shots\\chart.png", windowsWorkspace), "shots/chart.png", "Windows relative path");
assert.equal(workspaceImagePath("C:\\Workspace\\项目\\shots\\chart.png", windowsWorkspace), "shots/chart.png", "Windows absolute path inside the Workspace");
assert.equal(workspaceImagePath("c:/workspace/项目/shots/chart.png", windowsWorkspace), "shots/chart.png", "Windows path comparison ignores case");
assert.equal(workspaceImagePath("D:\\chart.png", windowsWorkspace), undefined, "Windows absolute path outside the Workspace");

assert.equal(workspaceImageUrl("chart.png", "check", "/root/workspace/pi_ark"), "/api/workspaces/check/image?path=chart.png");
assert.equal(workspaceImageUrl("shots/chart one.png", "check", "/root/workspace/pi_ark"), "/api/workspaces/check/image?path=shots%2Fchart%20one.png");
assert.equal(workspaceImageUrl("https://example.com/chart.png", "check", "/root/workspace/pi_ark"), "https://example.com/chart.png");
assert.equal(workspaceImageUrl("/tmp/chart.png", "check", "/root/workspace/pi_ark"), "/tmp/chart.png");

console.log("Markdown image resolution checks passed");
