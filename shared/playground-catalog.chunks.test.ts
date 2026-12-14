import { describe, expect, it } from "vitest";
import {
  CHUNK_MAX_SENTENCES,
  CHUNK_MAX_WORDS,
  CHUNK_MIN_WORDS,
  toCatalogChunks,
  toDescriptionDocuments,
  type CatalogItem,
} from "./playground-catalog";

function course(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    kind: "course",
    destiny_code: "1158739",
    title: "Corporate Income Tax Preparation (West Campus)",
    lang: "en",
    program_area_name: "Business",
    program_stream_name: "Accounting",
    description: "Master corporate tax preparation strategies! Transform your accounting expertise.",
    sections: [],
    ...overrides,
  };
}

function chunksOf(items: CatalogItem[]) {
  return toCatalogChunks(toDescriptionDocuments(items));
}

function words(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

describe("toCatalogChunks (SPEC-CAT2 C1-C3, I5, I6)", () => {
  it("C1: cuts a row into title, topic and sentence chunks", () => {
    expect(chunksOf([course()])).toEqual([
      { lang: "en", kind: "course", destiny_code: "1158739", subtype: "title", text: "Corporate Income Tax Preparation" },
      { lang: "en", kind: "course", destiny_code: "1158739", subtype: "topic", text: "Business · Accounting" },
      { lang: "en", kind: "course", destiny_code: "1158739", subtype: "sentence-1", text: "Master corporate tax preparation strategies!" },
      { lang: "en", kind: "course", destiny_code: "1158739", subtype: "sentence-2", text: "Transform your accounting expertise." },
    ]);
  });

  it("C2: leaves out an empty topic and a sentence under the minimum", () => {
    const subtypes = chunksOf([
      course({ program_area_name: "", program_stream_name: "", description: "Learn welding. Hands on. Build real projects in the shop." }),
    ]).map((c) => [c.subtype, c.text]);
    expect(subtypes).toEqual([
      ["title", "Corporate Income Tax Preparation"],
      ["sentence-1", "Build real projects in the shop."],
    ]);
  });

  it("keeps a one-word title (v1.1)", () => {
    const title = chunksOf([course({ title: "Python (Kendall Campus)" })]).find((c) => c.subtype === "title");
    expect(title?.text).toBe("Python");
  });

  it("writes the topic once when area and stream are the same", () => {
    const topic = chunksOf([course({ program_area_name: "Business", program_stream_name: "Business" })])
      .find((c) => c.subtype === "topic");
    expect(topic?.text).toBe("Business");
  });

  it("strips a campus written without parentheses and keeps (Online)", () => {
    const titles = chunksOf([
      course({ destiny_code: "1", title: "Intensive English - North Campus" }),
      course({ destiny_code: "2", title: "Intro to Python (Online)" }),
    ]).filter((c) => c.subtype === "title").map((c) => c.text);
    expect(titles).toEqual(["Intensive English", "Intro to Python (Online)"]);
  });

  it("C3: keeps at most six sentence chunks per row", () => {
    const description = Array.from({ length: 9 }, (_, i) => `This is sentence number ${i + 1}.`).join(" ");
    const sentences = chunksOf([course({ description })]).filter((c) => c.subtype.startsWith("sentence-"));
    expect(CHUNK_MAX_SENTENCES).toBe(6);
    expect(sentences.map((c) => c.subtype)).toEqual(
      ["sentence-1", "sentence-2", "sentence-3", "sentence-4", "sentence-5", "sentence-6"],
    );
  });

  it("I6: a row the description index drops gives no chunks", () => {
    expect(chunksOf([course({ is_active: false }), course({ lang: "es", destiny_code: "9" })])).toEqual([]);
  });

  it("P3: every chunk has 1-200 words and sentences have at least 3; no title ends with Campus", () => {
    let seed = 7;
    const next = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    const vocab = ["tax", "nurse", "code", "learn", "skills", "the", "career", "Kendall", "North"];
    const text = (n: number) => Array.from({ length: n }, () => vocab[Math.floor(next() * vocab.length)]).join(" ");
    for (let run = 0; run < 200; run += 1) {
      const sentences = Array.from({ length: 1 + Math.floor(next() * 10) }, () => `${text(1 + Math.floor(next() * 260))}.`);
      const row = course({
        destiny_code: String(run + 1),
        title: `${text(1 + Math.floor(next() * 4))} (${text(1)} Campus)`,
        description: sentences.join(" "),
      });
      for (const chunk of chunksOf([row])) {
        expect(words(chunk.text)).toBeGreaterThanOrEqual(1);
        expect(words(chunk.text)).toBeLessThanOrEqual(CHUNK_MAX_WORDS);
        if (chunk.subtype.startsWith("sentence-")) expect(words(chunk.text)).toBeGreaterThanOrEqual(CHUNK_MIN_WORDS);
        if (chunk.subtype === "title") expect(chunk.text).not.toMatch(/campus\)?$/i);
      }
    }
  });
});
