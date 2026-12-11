import * as path from "path";
import { getSiteConfigs } from "./site-config";

/**
 * True when filePath is a relative path under one of the configured site content
 * roots (sites.yml content_folder). Rejects traversal, absolutes, and anything
 * outside those trees (e.g. .env at repo root).
 */
export function isPathUnderContentRoots(filePath: string): boolean {
  if (typeof filePath !== "string" || !filePath.trim()) return false;

  const normalized = filePath.replace(/\\/g, "/").trim();
  if (!normalized || normalized.includes("\0")) return false;
  if (normalized.includes("..")) return false;
  if (/[;&|`$<>]/.test(normalized)) return false;
  if (path.isAbsolute(filePath) || path.isAbsolute(normalized) || normalized.startsWith("/")) {
    return false;
  }

  const cwd = process.cwd();
  const resolved = path.resolve(cwd, normalized);
  const cwdResolved = path.resolve(cwd);
  if (resolved !== cwdResolved && !resolved.startsWith(cwdResolved + path.sep)) {
    return false;
  }

  const rel = path.relative(cwdResolved, resolved).split(path.sep).join("/");
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;

  let roots: string[];
  try {
    roots = getSiteConfigs().map((s) => s.contentFolder.replace(/\/$/, "").replace(/\\/g, "/"));
  } catch {
    return false;
  }
  if (roots.length === 0) return false;

  return roots.some((root) => rel === root || rel.startsWith(`${root}/`));
}
