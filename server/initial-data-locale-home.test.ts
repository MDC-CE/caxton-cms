import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { ContentIndex } from "./content-index";
import { resetRegistry } from "./content-types";
import { databaseManager } from "./database";
import { resolvePageQuery } from "./initial-data-middleware";
import { resolveLocaleHomeAliasTarget } from "./locale-home-alias";

const tmpDirs: string[] = [];

function write(root: string, rel: string, body: string) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body, "utf-8");
}

/** Site whose page URLs are /en/:slug and /es/:slug. */
function makeSite(esHomeSlug = "home"): ContentIndex {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "initial-data-locale-home-"));
  tmpDirs.push(root);
  write(
    root,
    "content-types.yml",
    ["page:", "  directory: pages", "  url_pattern:", "    en: /en/:slug", "    es: /es/:slug", ""].join("\n"),
  );
  write(root, "settings.yml", "home_page:\n  type: page\n  slug: home\n");
  write(root, "pages/home/_common.yml", "slug: home\ntitle: Home\n");
  write(
    root,
    "pages/home/en.yml",
    "slug: home\ntitle: Home\nsections:\n  - type: portal_teaser\n    title: Coming Soon\n",
  );
  write(
    root,
    "pages/home/es.yml",
    `slug: ${esHomeSlug}\nlocale: es\ntitle: Inicio\nsections:\n  - type: portal_teaser\n    title: Proximamente\n`,
  );
  const ci = new ContentIndex(root);
  resetRegistry();
  ci.scanFast();
  ci.scanSlow();
  return ci;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  resetRegistry();
});

describe("initial data for locale home pages", () => {
  it("seeds /es/home when it is the canonical Spanish home", async () => {
    const ci = makeSite();
    expect(ci.getLocaleUrls("home", "page").es).toBe("/es/home");
    expect(resolveLocaleHomeAliasTarget("/es/home", ci)).toBeNull();

    const es = await resolvePageQuery("/es/home", ci, databaseManager);
    expect(es).not.toBeNull();
    expect(es?.queryKey).toEqual(["/api/pages", "home", "es"]);
    expect((es?.data as { title?: string }).title).toBe("Inicio");

    const en = await resolvePageQuery("/en/home", ci, databaseManager);
    expect(en?.queryKey).toEqual(["/api/pages", "home", "en"]);
  });

  it("still skips /es/home when it redirects to a different Spanish home", async () => {
    const ci = makeSite("inicio");
    expect(resolveLocaleHomeAliasTarget("/es/home", ci)).toBe("/es/inicio");
    expect(await resolvePageQuery("/es/home", ci, databaseManager)).toBeNull();
  });

  it("still skips bare locale aliases that redirect", async () => {
    const ci = makeSite();
    expect(await resolvePageQuery("/es", ci, databaseManager)).toBeNull();
    expect(await resolvePageQuery("/en", ci, databaseManager)).toBeNull();
  });
});
