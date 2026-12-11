/**
 * Second layer of the catalog search (SPEC-CAT2).
 *
 * The first layer (ce-catalog-descriptions) returns up to 10 rows by meaning.
 * The same phrase is then searched only against the short chunks of those rows
 * (ce-catalog-chunks: title, topic, description sentences), and the rows are
 * re-ordered by (first score + best chunk score) / 2. No row is added or
 * removed, and the first-layer scores the playground reads stay as they were.
 */
import { child } from "./logger";
import type { SearchResult } from "./vector-search";

const log = child({ module: "catalog-second-pass" });

/** Kill switch: CATALOG_SECOND_PASS=0 leaves the first layer as it is. */
export const SECOND_PASS_ENV = "CATALOG_SECOND_PASS";
/** Blended scores are reported with 4 decimals. */
const SCORE_DECIMALS = 10_000;

export interface FirstLayer {
  items: Record<string, unknown>[];
  /** First-layer scores by row slug. */
  scores: Record<string, number>;
}

export interface SecondPassResult {
  items: Record<string, unknown>[];
  /** Blended score by row slug. */
  rerank_scores: Record<string, number>;
}

export type SecondPassOutcome = SecondPassResult & { second_pass: boolean };

export type ChunkSearchPort = (query: string, destinyCodes: string[]) => Promise<SearchResult[]>;

function slugOf(item: Record<string, unknown>): string {
  return String(item.slug ?? "");
}

function codeOf(item: Record<string, unknown>): string {
  return typeof item.destiny_code === "string" ? item.destiny_code : "";
}

function bestChunkByCode(hits: SearchResult[]): Map<string, number> {
  const best = new Map<string, number>();
  for (const hit of hits) {
    const code = hit.destiny_code ?? "";
    if (code && hit.score > (best.get(code) ?? -Infinity)) best.set(code, hit.score);
  }
  return best;
}

/** Pure blend: same rows, new order, first-layer scores untouched (I1-I4). */
export function blendSecondPass(first: FirstLayer, chunkHits: SearchResult[]): SecondPassResult {
  const best = bestChunkByCode(chunkHits);
  const rerank_scores: Record<string, number> = {};
  const ranked = first.items.map((item, position) => {
    const own = first.scores[slugOf(item)] ?? 0;
    const chunk = best.get(codeOf(item));
    const blended = chunk === undefined ? own : (own + chunk) / 2;
    rerank_scores[slugOf(item)] = Math.round(blended * SCORE_DECIMALS) / SCORE_DECIMALS;
    return { item, blended, position };
  });
  ranked.sort((a, b) => b.blended - a.blended || a.position - b.position);
  return { items: ranked.map((entry) => entry.item), rerank_scores };
}

function unchanged(first: FirstLayer): SecondPassOutcome {
  return { items: first.items, rerank_scores: {}, second_pass: false };
}

function secondPassOff(): boolean {
  return (process.env[SECOND_PASS_ENV] ?? "").trim() === "0";
}

async function defaultPort(query: string, destinyCodes: string[]): Promise<SearchResult[]> {
  const { searchChunks } = await import("./vector-search");
  return searchChunks(query, destinyCodes);
}

async function askPort(port: ChunkSearchPort, query: string, codes: string[]): Promise<SearchResult[]> {
  try {
    return await port(query, codes);
  } catch (err) {
    log.warn({ err, queryLength: query.length }, "[catalog-second-pass] chunk search failed; first layer kept");
    return [];
  }
}

/** Re-order the first layer with the chunk search; any failure keeps the first layer (I7). */
export async function applySecondPass(
  query: string,
  first: FirstLayer,
  port: ChunkSearchPort = defaultPort,
): Promise<SecondPassOutcome> {
  const codes = first.items.map(codeOf).filter(Boolean);
  if (secondPassOff() || !query.trim() || codes.length === 0) return unchanged(first);
  const hits = await askPort(port, query.trim(), codes);
  if (hits.length === 0) return unchanged(first);
  log.info({ rows: codes.length, chunkHits: hits.length }, "[catalog-second-pass] rows re-ordered");
  return { ...blendSecondPass(first, hits), second_pass: true };
}
