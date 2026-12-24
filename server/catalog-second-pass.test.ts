import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "./vector-search";
import { applySecondPass, blendSecondPass, type FirstLayer } from "./catalog-second-pass";

vi.mock("./vector-search", () => ({ searchChunks: vi.fn(async () => []) }));

function row(code: string) {
  return { slug: `en:course:${code}`, destiny_code: code, kind: "course" };
}

function layer(pairs: Array<[string, number]>): FirstLayer {
  return {
    items: pairs.map(([code]) => row(code)),
    scores: Object.fromEntries(pairs.map(([code, score]) => [`en:course:${code}`, score])),
  };
}

function hit(code: string, score: number, subtype = "title"): SearchResult {
  return { slug: `en:course:${code}:${subtype}`, score, destiny_code: code, kind: "course" };
}

const codes = (items: Array<Record<string, unknown>>) => items.map((i) => i.destiny_code);

describe("blendSecondPass (SPEC-CAT2 S1, S2, E4, I1-I4)", () => {
  it("S1: re-orders by (first + best chunk) / 2 and keeps the first-layer scores", () => {
    const first = layer([["A", 0.5], ["B", 0.45], ["C", 0.4]]);
    const before = { ...first.scores };
    const out = blendSecondPass(first, [hit("C", 0.9), hit("A", 0.4), hit("C", 0.2, "sentence-1")]);
    expect(codes(out.items)).toEqual(["C", "A", "B"]);
    expect(out.rerank_scores).toEqual({
      "en:course:C": 0.65,
      "en:course:A": 0.45,
      "en:course:B": 0.45,
    });
    expect(first.scores).toEqual(before);
  });

  it("S2: ignores a chunk hit for a code outside the first layer", () => {
    const out = blendSecondPass(layer([["A", 0.5], ["B", 0.4]]), [hit("Z", 0.99)]);
    expect(codes(out.items)).toEqual(["A", "B"]);
  });

  it("E4: a row without destiny code keeps its first-layer score", () => {
    const first: FirstLayer = {
      items: [{ slug: "en:course:x" }, row("B")],
      scores: { "en:course:x": 0.5, "en:course:B": 0.2 },
    };
    const out = blendSecondPass(first, [hit("B", 0.9)]);
    expect(out.rerank_scores["en:course:x"]).toBe(0.5);
    expect(codes(out.items)).toEqual(["B", undefined]);
  });

  it("a row with no score counts as 0", () => {
    const first: FirstLayer = { items: [row("A"), row("B")], scores: { "en:course:B": 0.1 } };
    const out = blendSecondPass(first, []);
    expect(codes(out.items)).toEqual(["B", "A"]);
  });

  it("P1/P2: output is a permutation and each blend lies between first and best chunk", () => {
    let seed = 11;
    const next = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    for (let run = 0; run < 300; run += 1) {
      const size = 1 + Math.floor(next() * 10);
      const first = layer(Array.from({ length: size }, (_, i) => [`c${i}`, Math.round(next() * 1000) / 1000]));
      const before = { ...first.scores };
      const hits = Array.from({ length: Math.floor(next() * 15) }, () =>
        hit(`c${Math.floor(next() * (size + 3))}`, Math.round(next() * 1000) / 1000, `s${Math.floor(next() * 4)}`));
      const out = blendSecondPass(first, hits);
      expect([...codes(out.items)].sort()).toEqual([...codes(first.items)].sort());
      expect(first.scores).toEqual(before);
      for (const item of first.items) {
        const slug = String(item.slug);
        const best = Math.max(...hits.filter((h) => h.destiny_code === item.destiny_code).map((h) => h.score));
        const low = Number.isFinite(best) ? Math.min(before[slug], best) : before[slug];
        const high = Number.isFinite(best) ? Math.max(before[slug], best) : before[slug];
        expect(out.rerank_scores[slug]).toBeGreaterThanOrEqual(low - 1e-9);
        expect(out.rerank_scores[slug]).toBeLessThanOrEqual(high + 1e-9);
      }
    }
  });
});

describe("applySecondPass (SPEC-CAT2 S4, E2, E3, I7)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks the port with the query and the first-layer codes", async () => {
    const port = vi.fn(async () => [hit("B", 0.9)]);
    const out = await applySecondPass("tax", layer([["A", 0.5], ["B", 0.4]]), port);
    expect(port).toHaveBeenCalledWith("tax", ["A", "B"]);
    expect(out.second_pass).toBe(true);
    expect(codes(out.items)).toEqual(["B", "A"]);
  });

  it("uses searchChunks when no port is given", async () => {
    const { searchChunks } = await import("./vector-search");
    vi.mocked(searchChunks).mockResolvedValueOnce([hit("B", 0.9)]);
    const out = await applySecondPass("tax", layer([["A", 0.5], ["B", 0.4]]));
    expect(out.second_pass).toBe(true);
    expect(codes(out.items)).toEqual(["B", "A"]);
  });

  it("S4: a port that throws leaves the first layer as it was", async () => {
    const port = vi.fn(async () => {
      throw new Error("qdrant down");
    });
    const first = layer([["A", 0.5], ["B", 0.4]]);
    const out = await applySecondPass("tax", first, port);
    expect(out).toEqual({ items: first.items, rerank_scores: {}, second_pass: false });
  });

  it("S4: no chunk hits leaves the first layer as it was", async () => {
    const first = layer([["A", 0.5]]);
    const out = await applySecondPass("tax", first, async () => []);
    expect(out.second_pass).toBe(false);
    expect(out.items).toBe(first.items);
  });

  it("S4: CATALOG_SECOND_PASS=0 turns it off without asking the port", async () => {
    vi.stubEnv("CATALOG_SECOND_PASS", "0");
    const port = vi.fn(async () => [hit("A", 0.9)]);
    const out = await applySecondPass("tax", layer([["A", 0.5]]), port);
    expect(port).not.toHaveBeenCalled();
    expect(out.second_pass).toBe(false);
  });

  it("E3: an empty query or a layer without codes does not ask the port", async () => {
    const port = vi.fn(async () => [hit("A", 0.9)]);
    expect((await applySecondPass("   ", layer([["A", 0.5]]), port)).second_pass).toBe(false);
    expect((await applySecondPass("tax", { items: [{ slug: "x" }], scores: {} }, port)).second_pass).toBe(false);
    expect(port).not.toHaveBeenCalled();
  });
});
