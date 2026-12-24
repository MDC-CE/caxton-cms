import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  CATALOG_SNAPSHOT_FILES,
  CATALOG_SYNC_AUTHOR,
  FAQ_BANK_FILE,
  FAQ_SYNC_AUTHOR,
  NAVIGATION_MANIFEST_AUTHOR,
  recordSystemWrites,
  systemFileAuthor,
} from "./system-file-authors";
import { detectPendingChanges, getContentFolder, loadSyncState } from "./sync-state";

function tempSite(): { root: string; folder: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "system-authors-"));
  return { root, folder: getContentFolder(root).replace(/\\/g, "/") };
}

function write(root: string, rel: string, body: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

describe("systemFileAuthor", () => {
  it("labels server-owned files and leaves the rest alone", () => {
    const folder = "site_learning-mdc-edu";
    expect(systemFileAuthor(`${folder}/data/ce-offerings.json`, folder)).toBe(CATALOG_SYNC_AUTHOR);
    expect(systemFileAuthor(`${folder}/${FAQ_BANK_FILE}`, folder)).toBe(FAQ_SYNC_AUTHOR);
    expect(systemFileAuthor(`${folder}/navigation-eager-manifest.json`, folder)).toBe(NAVIGATION_MANIFEST_AUTHOR);
    expect(systemFileAuthor(`${folder}/pages/home/en.yml`, folder)).toBeUndefined();
    expect(systemFileAuthor(`site_other/data/ce-offerings.json`, folder)).toBeUndefined();
  });
});

describe("recordSystemWrites", () => {
  it("records the system author on every catalog file", async () => {
    const { root, folder } = tempSite();
    for (const rel of CATALOG_SNAPSHOT_FILES) write(root, rel, rel.endsWith(".yml") ? "name: x\n" : "[]\n");

    await recordSystemWrites(root, CATALOG_SNAPSHOT_FILES, CATALOG_SYNC_AUTHOR);

    const state = loadSyncState(root);
    for (const rel of CATALOG_SNAPSHOT_FILES) {
      expect(state.files[`${folder}/${rel}`]?.author).toBe(CATALOG_SYNC_AUTHOR);
    }
  });
});

describe("pending changes without a recorded author", () => {
  it("shows the system label for the navigation manifest written at build", () => {
    const { root, folder } = tempSite();
    write(root, "navigation-eager-manifest.json", "{}\n");
    write(root, "pages/home/en.yml", "title: Home\n");

    const changes = detectPendingChanges(root);
    const manifest = changes.find((c) => c.file === `${folder}/navigation-eager-manifest.json`);
    const page = changes.find((c) => c.file === `${folder}/pages/home/en.yml`);

    expect(manifest?.author).toBe(NAVIGATION_MANIFEST_AUTHOR);
    expect(page?.author).toBeUndefined();
  });
});
