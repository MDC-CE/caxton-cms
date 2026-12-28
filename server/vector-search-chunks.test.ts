import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CATALOG_CHUNKS_DB_NAME, CHUNK_VECTOR_FIELDS } from "@shared/playground-catalog";
import { useTempVectorStore } from "./test-helpers/vector-store";

const logged = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("./logger", () => ({ child: () => logged, default: logged }));
vi.mock("./db-job-state", () => ({ setJobState: vi.fn() }));
vi.mock("./database-search", () => ({ invalidateDatabaseSearchCache: vi.fn(async () => undefined) }));

const chunks = [
  { slug: "c1", locale: "en", kind: "course", destiny_code: "1158739", text: "income tax preparation course" },
  { slug: "c2", locale: "en", kind: "course", destiny_code: "1170129", text: "income tax for nurses" },
  { slug: "c3", locale: "es", kind: "course", destiny_code: "1158739", text: "impuestos sobre la renta" },
];

describe("searchChunks (SPEC-CAT2 E1, I8)", () => {
  let store: ReturnType<typeof useTempVectorStore>;

  beforeEach(() => {
    store = useTempVectorStore();
  });

  afterEach(() => {
    store.cleanup();
    vi.clearAllMocks();
  });

  it("E1: a missing chunk table gives no hits and no error log", async () => {
    const { searchChunks } = await import("./vector-search");
    await expect(searchChunks("tax", ["1158739"])).resolves.toEqual([]);
    expect(logged.error).not.toHaveBeenCalled();
  });

  it("only returns chunks of the codes from the first pass, with kind and code", async () => {
    const { indexItems, searchChunks } = await import("./vector-search");
    await indexItems(CATALOG_CHUNKS_DB_NAME, chunks, [...CHUNK_VECTOR_FIELDS]);
    const hits = await searchChunks("income tax", ["1158739"]);
    expect(hits.map((h) => h.slug).sort()).toEqual(["c1", "c3"]);
    expect(hits.every((h) => h.destiny_code === "1158739" && h.kind === "course")).toBe(true);
    expect(hits.every((h) => h.key === undefined && h._idx === undefined)).toBe(true);

    const english = await searchChunks("income tax", ["1158739", "1170129"], 10, "en");
    expect(english.map((h) => h.slug).sort()).toEqual(["c1", "c2"]);
  });

  it("escapes quotes in codes instead of breaking the filter", async () => {
    const { indexItems, searchChunks } = await import("./vector-search");
    await indexItems(CATALOG_CHUNKS_DB_NAME, chunks, [...CHUNK_VECTOR_FIELDS]);
    await expect(searchChunks("tax", ["x' OR '1'='1"])).resolves.toEqual([]);
    expect(logged.error).not.toHaveBeenCalled();
  });

  it("logs a real failure as an error", async () => {
    const { __setVectorSearchTestDoubles, indexItems, searchChunks } = await import("./vector-search");
    await indexItems(CATALOG_CHUNKS_DB_NAME, chunks, [...CHUNK_VECTOR_FIELDS]);
    __setVectorSearchTestDoubles({
      dbPath: store.dbPath,
      embedder: async () => {
        throw new Error("boom");
      },
    });
    await expect(searchChunks("tax", ["1158739"])).resolves.toEqual([]);
    expect(logged.error).toHaveBeenCalledTimes(1);
  });
});

describe("indexItems full-replace tables (catalog descriptions / FAQ)", () => {
  let store: ReturnType<typeof useTempVectorStore>;

  beforeEach(() => {
    store = useTempVectorStore();
  });

  afterEach(() => {
    store.cleanup();
    vi.clearAllMocks();
  });

  it("replaces the table and search returns row position, kind and code", async () => {
    const { indexItems, search, getCollectionPointCount } = await import("./vector-search");
    const rows = [
      { slug: "en:course:1", locale: "en", kind: "course", destiny_code: "1", description: "nursing patient care" },
      { slug: "en:piece:2", locale: "en", kind: "content_piece", destiny_code: "CM2", description: "film makeup blog" },
    ];
    await indexItems("ce-catalog-descriptions-test", [...rows, { slug: "x", locale: "en", description: "extra" }], ["description"]);
    expect(await getCollectionPointCount("ce-catalog-descriptions-test")).toBe(3);

    await indexItems("ce-catalog-descriptions-test", rows, ["description"]);
    expect(await getCollectionPointCount("ce-catalog-descriptions-test")).toBe(2);

    const all = await search("ce-catalog-descriptions-test", "nursing patient care", 10, "en");
    expect(all.missingCollection).toBe(false);
    expect(all.hits[0]).toMatchObject({ slug: "en:course:1", _idx: 0, kind: "course", destiny_code: "1" });

    const pieces = await search("ce-catalog-descriptions-test", "nursing patient care", 10, "en", "content_piece");
    expect(pieces.hits.map((h) => h.slug)).toEqual(["en:piece:2"]);
    expect(pieces.hits[0]?._idx).toBe(1);
  });

  it("skips an empty item list without creating a table", async () => {
    const { indexItems, collectionExists } = await import("./vector-search");
    await indexItems("empty-db", [], ["description"]);
    expect(await collectionExists("empty-db")).toBe(false);
  });
});
