import { api } from "./api";

export const MARKDOWN_IMAGE_MAX_SOURCE = 2048;

const schemePattern = /^[a-z][a-z\d+.-]*:/i;
const windowsAbsolutePattern = /^[a-z]:[\\/]/i;
const controlCharacterPattern = /[\u0000-\u001f\u007f]/;

function isWindowsPath(value: string): boolean {
  return windowsAbsolutePattern.test(value) || /^\\\\/.test(value);
}

/** Resolve `.` and `..` steps. A path that leaves the root has no result. */
function normalizeRelativePath(value: string): string | undefined {
  const parts: string[] = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return undefined;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.length ? parts.join("/") : undefined;
}

/** Turn an absolute path into a Workspace-relative path when it is inside the Workspace root. */
function workspaceRelativePath(path: string, root: string, windows: boolean): string | undefined {
  const rootKey = windows ? root.toLowerCase() : root;
  const pathKey = windows ? path.toLowerCase() : path;
  if (pathKey === rootKey) return undefined;
  const prefix = rootKey === "/" ? "/" : `${rootKey}/`;
  if (!pathKey.startsWith(prefix)) return undefined;
  return normalizeRelativePath(path.slice(prefix.length));
}

/**
 * Map a Markdown image source to a Workspace-relative path.
 * The function is pure so the resolution rules can be checked from Node.
 */
export function workspaceImagePath(source: string, workspacePath: string): string | undefined {
  if (!source || source.length > MARKDOWN_IMAGE_MAX_SOURCE || controlCharacterPattern.test(source)) return undefined;
  if (source.startsWith("//")) return undefined;
  if (schemePattern.test(source) && !windowsAbsolutePattern.test(source)) return undefined;

  let decoded: string;
  try {
    decoded = decodeURIComponent(source);
  } catch {
    return undefined;
  }
  if (!decoded || decoded.length > MARKDOWN_IMAGE_MAX_SOURCE || controlCharacterPattern.test(decoded)) return undefined;

  if (!workspacePath || controlCharacterPattern.test(workspacePath)) return undefined;
  const windows = isWindowsPath(workspacePath);
  const root = (windows ? workspacePath.replace(/\\/g, "/") : workspacePath).replace(/\/+$/, "") || "/";
  const path = windows ? decoded.replace(/\\/g, "/") : decoded;

  if (path.startsWith("//")) return undefined;
  if (schemePattern.test(path) && !windowsAbsolutePattern.test(path)) return undefined;

  if (path.startsWith("/") || windowsAbsolutePattern.test(path)) return workspaceRelativePath(path, root, windows);
  return normalizeRelativePath(path);
}

/** Keep the authored source unless it points inside the Workspace. */
export function workspaceImageUrl(source: string, workspaceId: string, workspacePath: string): string {
  const path = workspaceImagePath(source, workspacePath);
  return path ? api.fileImageUrl(workspaceId, path) : source;
}
