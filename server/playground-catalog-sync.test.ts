import fs from "fs";
import os from "os";
import path from "path";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  CATALOG_CHUNKS_DB_NAME,
  CATALOG_DB_NAME,
  CATALOG_DESCRIPTIONS_DB_NAME,
  type CatalogItem,
} from "@shared/playground-catalog";
import { catalogDatabasesToRefresh, indexCatalogChunks, writeCatalogSnapshot } from "./playground-catalog-sync";

const items: CatalogItem[] = [
  {
    kind: "course",
    destiny_code: "1170129",
    title: "Practical Nursing",
    lang: "en",
    description: "Patient care and the Florida exam.",
    sections: [],
  },
  {
    kind: "content_piece",
    destiny_code: "CM000080",
    title: "A blog post",
    lang: "en",
    description: "",
    sections: [],
  },
];

describe("catalog snapshot", () => {
  it("writes description rows and turns off vectors on the fat catalog", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-snapshot-"));
    const fatConfig = path.join(root, "db", CATALOG_DB_NAME, "config.yml");
    fs.mkdirSync(path.dirname(fatConfig), { recursive: true });
    fs.writeFileSync(fatConfig, yaml.dump({
      name: CATALOG_DB_NAME,
      vector_search: { enabled: true, fields: ["title", "description", "program_area_name", "kind"] },
      search_fields: ["title"],
    }));

    const written = writeCatalogSnapshot(root, items, "2026-10-30T12:00:00.000Z");
    const fat = yaml.load(fs.readFileSync(fatConfig, "utf8")) as {
      vector_search: { enabled: boolean };
      search_fields: string[];
    };
    const descriptions = yaml.load(fs.readFileSync(
      path.join(root, "db", CATALOG_DESCRIPTIONS_DB_NAME, "config.yml"),
      "utf8",
    )) as { vector_search: { enabled: boolean; fields: string[] } };
    const descriptionItems = JSON.parse(fs.readFileSync(
      path.join(root, "db", CATALOG_DESCRIPTIONS_DB_NAME, "items.json"),
      "utf8",
    )) as Array<{ destiny_code: string }>;

    expect(fat.vector_search.enabled).toBe(false);
    expect(fat.search_fields).toEqual(["title"]);
    expect(descriptions.vector_search).toEqual({
      enabled: true,
      fields: ["title", "program_area_name", "program_stream_name", "description"],
    });
    expect(descriptionItems.map((item) => item.destiny_code)).toEqual(["1170129"]);
    // SPEC-CAT2 C4: the nightly snapshot now writes the second-layer chunks.
    const chunkItems = JSON.parse(fs.readFileSync(
      path.join(root, "db", CATALOG_CHUNKS_DB_NAME, "items.json"),
      "utf8",
    )) as Array<{ destiny_code: string; subtype: string; text: string }>;
    expect(chunkItems.map((c) => [c.destiny_code, c.subtype, c.text])).toEqual([
      ["1170129", "title", "Practical Nursing"],
      ["1170129", "sentence-1", "Patient care and the Florida exam."],
    ]);
    expect(written.chunkDocuments).toBe(2);
    expect(written.descriptionDocuments).toBe(1);
    expect(catalogDatabasesToRefresh()).toEqual([CATALOG_DB_NAME, CATALOG_DESCRIPTIONS_DB_NAME]);
    expect(catalogDatabasesToRefresh()).not.toContain(CATALOG_CHUNKS_DB_NAME);
  });
});

describe("indexCatalogChunks (SPEC-CAT2 C4)", () => {
  it("indexes the chunks on disk into ce-catalog-chunks on the text field", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-chunks-"));
    writeCatalogSnapshot(root, items, "2026-10-30T12:00:00.000Z");
    const calls: Array<[string, number, string[]]> = [];
    const indexed = await indexCatalogChunks(root, async (db, rows, fields) => {
      calls.push([db, rows.length, fields]);
    });
    expect(indexed).toBe(2);
    expect(calls).toEqual([[CATALOG_CHUNKS_DB_NAME, 2, ["text"]]]);
  });

  it("does nothing when no chunks were written", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-chunks-none-"));
    const calls: string[] = [];
    const indexed = await indexCatalogChunks(root, async (db) => {
      calls.push(db);
    });
    expect(indexed).toBe(0);
    expect(calls).toEqual([]);
  });
});
