/**
 * Independent QA for SPEC-CAT2 (two-layer catalog search). These cases were
 * not written by the Builder; the Builder's tests are not changed.
 */
import { describe, expect, it } from "vitest";
import { toCatalogChunks, toDescriptionDocuments, type CatalogItem } from "@shared/playground-catalog";
import { applySecondPass, blendSecondPass } from "./catalog-second-pass";

function course(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    kind: "course",
    destiny_code: "1158739",
    title: "Practical Nursing (Medical Campus)",
    lang: "en",
    description: "Patient care for the Florida exam. Clinical hours at the hospital.",
    sections: [],
    ...overrides,
  };
}

describe("QA SPEC-CAT2: chunks from odd rows", () => {
  it("a row with fields missing still gives the parts it has", () => {
    const chunks = toCatalogChunks([{ lang: "en", kind: "course", destiny_code: "7", description: "Learn to weld steel safely." }]);
    expect(chunks.map((c) => [c.subtype, c.text])).toEqual([["sentence-1", "Learn to weld steel safely."]]);
  });

  it("keeps accents and Unicode punctuation inside a sentence", () => {
    const chunks = toCatalogChunks(toDescriptionDocuments([
      course({ description: "Café-style résumé workshop — learn fast! Then practice. ¿Ready to start today?" }),
    ]));
    expect(chunks.filter((c) => c.subtype.startsWith("sentence-")).map((c) => c.text)).toEqual([
      "Café-style résumé workshop — learn fast!",
      "¿Ready to start today?",
    ]);
  });

  it("strips a campus written twice, as in the live catalog", () => {
    const chunks = toCatalogChunks(toDescriptionDocuments([
      course({ title: "VEX Robotics (Ages 10-12) Summer Camp (Kendall Campus) (Kendall Campus)" }),
    ]));
    expect(chunks[0]).toMatchObject({ subtype: "title", text: "VEX Robotics (Ages 10-12) Summer Camp" });
  });

  it("a description of only spaces gives title chunk only", () => {
    const chunks = toCatalogChunks([{ lang: "en", kind: "course", destiny_code: "8", title: "Welding", description: "   " }]);
    expect(chunks.map((c) => c.subtype)).toEqual(["title"]);
  });

  it("is deterministic: the same rows give the same chunks", () => {
    const rows = toDescriptionDocuments([course(), course({ destiny_code: "2", title: "Welding (North Campus)" })]);
    expect(toCatalogChunks(rows)).toEqual(toCatalogChunks(rows));
  });

  it("every chunk keeps the code of its row so the second pass can filter by it", () => {
    const rows = toDescriptionDocuments([course({ destiny_code: "A1" }), course({ destiny_code: "B2" })]);
    const codes = new Set(toCatalogChunks(rows).map((c) => c.destiny_code));
    expect([...codes].sort()).toEqual(["A1", "B2"]);
  });
});

describe("QA SPEC-CAT2: second pass with odd hits", () => {
  it("a hit without destiny code is ignored", () => {
    const out = blendSecondPass(
      { items: [{ slug: "en:course:A", destiny_code: "A" }], scores: { "en:course:A": 0.5 } },
      [{ slug: "x", score: 0.99 }],
    );
    expect(out.rerank_scores).toEqual({ "en:course:A": 0.5 });
  });

  it("an empty first layer stays empty and does not ask the port", async () => {
    let asked = false;
    const out = await applySecondPass("tax", { items: [], scores: {} }, async () => {
      asked = true;
      return [];
    });
    expect(asked).toBe(false);
    expect(out).toEqual({ items: [], rerank_scores: {}, second_pass: false });
  });

  it("trims the query before asking the port", async () => {
    const seen: string[] = [];
    await applySecondPass("  tax  ", { items: [{ slug: "s", destiny_code: "A" }], scores: { s: 0.4 } }, async (q) => {
      seen.push(q);
      return [];
    });
    expect(seen).toEqual(["tax"]);
  });

  it("CATALOG_SECOND_PASS with another value (1, empty) keeps the second pass on", async () => {
    const first = { items: [{ slug: "a", destiny_code: "A" }, { slug: "b", destiny_code: "B" }], scores: { a: 0.5, b: 0.4 } };
    const port = async () => [{ slug: "b:title", score: 0.9, destiny_code: "B" }];
    for (const value of ["1", "", " 0 x"]) {
      process.env.CATALOG_SECOND_PASS = value;
      expect((await applySecondPass("tax", first, port)).second_pass).toBe(true);
    }
    process.env.CATALOG_SECOND_PASS = " 0 ";
    expect((await applySecondPass("tax", first, port)).second_pass).toBe(false);
    delete process.env.CATALOG_SECOND_PASS;
  });

  it("a row without slug is kept and still re-ordered by its code", () => {
    const out = blendSecondPass(
      { items: [{ destiny_code: "A" }, { slug: "b", destiny_code: "B" }], scores: { b: 0.5 } },
      [{ slug: "a:t", score: 0.9, destiny_code: "A" }],
    );
    expect(out.items.map((i) => i.destiny_code)).toEqual(["B", "A"]);
    expect(out.rerank_scores).toEqual({ "": 0.45, b: 0.5 });
  });

  it("a low chunk can move a row down but never removes it", () => {
    const out = blendSecondPass(
      { items: [{ slug: "a", destiny_code: "A" }, { slug: "b", destiny_code: "B" }], scores: { a: 0.6, b: 0.5 } },
      [{ slug: "a:t", score: 0.1, destiny_code: "A" }],
    );
    expect(out.items.map((i) => i.slug)).toEqual(["b", "a"]);
    expect(out.rerank_scores).toEqual({ a: 0.35, b: 0.5 });
  });
});
