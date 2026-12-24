/**
 * Content files the server rewrites on its own (no person behind the edit).
 * The label starts with "system:" so auto-commit pushes with the service token.
 */
import { CATALOG_DB_NAME, CATALOG_DESCRIPTIONS_DB_NAME } from "@shared/playground-catalog";
import { FAQ_DB_NAME } from "@shared/playground-faqs";

export const CATALOG_SYNC_AUTHOR = "system:playground-catalog";
export const FAQ_SYNC_AUTHOR = "system:playground-faqs";
export const NAVIGATION_MANIFEST_AUTHOR = "system:navigation-manifest";

export const CATALOG_SNAPSHOT_FILES = [
  "data/ce-offerings.json",
  `db/${CATALOG_DB_NAME}/items.json`,
  `db/${CATALOG_DB_NAME}/config.yml`,
  `db/${CATALOG_DESCRIPTIONS_DB_NAME}/items.json`,
  `db/${CATALOG_DESCRIPTIONS_DB_NAME}/config.yml`,
] as const;

export const FAQ_BANK_FILE = `db/${FAQ_DB_NAME}/faqs.yml`;

/** Paths relative to the site content folder. */
const SYSTEM_FILE_AUTHORS: Record<string, string> = {
  ...Object.fromEntries(CATALOG_SNAPSHOT_FILES.map((f) => [f, CATALOG_SYNC_AUTHOR])),
  [FAQ_BANK_FILE]: FAQ_SYNC_AUTHOR,
  // Written by `vite build`, where nothing can record an author.
  "navigation-eager-manifest.json": NAVIGATION_MANIFEST_AUTHOR,
};

/** Author for a pending change that has none recorded, when the server owns the file. */
export function systemFileAuthor(trackedPath: string, contentFolder: string): string | undefined {
  const posix = trackedPath.replace(/\\/g, "/");
  const folder = contentFolder.replace(/\\/g, "/").replace(/\/$/, "");
  if (!posix.startsWith(`${folder}/`)) return undefined;
  return SYSTEM_FILE_AUTHORS[posix.slice(folder.length + 1)];
}

/**
 * Sign files the server just wrote and queue them for auto-commit.
 * Works from the job worker too: the web process holds the commit queue.
 */
export async function recordSystemWrites(
  contentRoot: string,
  relPaths: readonly string[],
  author: string,
): Promise<void> {
  const { markFileAsModified, flushPendingSyncStateWrites, getContentFolder } = await import("./sync-state");
  const { notifyContentDirtiesRequeued } = await import("./auto-commit");
  for (const rel of relPaths) {
    markFileAsModified(rel, author, undefined, contentRoot);
    // Each mark reloads state from disk; flush so the next one keeps this entry.
    flushPendingSyncStateWrites(contentRoot);
  }
  const folder = getContentFolder(contentRoot).replace(/\\/g, "/");
  await notifyContentDirtiesRequeued({ files: relPaths.map((rel) => `${folder}/${rel}`), author });
}
