import type { Connection, Table } from "@lancedb/lancedb";
import { getProjectRoot } from "@shared/paths";
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { CATALOG_CHUNKS_DB_NAME } from "@shared/playground-catalog";
import { setJobState } from "./db-job-state";
import { child } from "./logger";
const log = child({ module: "vector-search" });

/** Relative to the durable project root (WEBLIFY_PROJECT_ROOT), not the engine package cwd. */
const DEFAULT_LANCEDB_PATH = ".cache/lancedb";
const VECTOR_SIZE = 384;
const EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2";
const BATCH_SIZE = 32;
const DELETE_CHUNK = 500;
/** Single-row upserts (proposal index) between compactions of one table. */
const UPSERTS_PER_OPTIMIZE = 50;
/** Versions newer than this survive optimize so in-flight reads in another process keep their files. */
const VERSION_RETENTION_MS = 10 * 60_000;

const AVAILABILITY_TTL_MS = 30_000;

export type VectorStoreUnavailableReason = "module_load" | "storage_not_writable" | "open_failed";

type LanceModule = typeof import("@lancedb/lancedb");
type ArrowModule = typeof import("apache-arrow");

let _dbPath = process.env.LANCEDB_PATH || DEFAULT_LANCEDB_PATH;
let _connection: Promise<{ lance: LanceModule; conn: Connection }> | null = null;
let _schema: unknown = null;
const _tables = new Map<string, Table>();
const _upsertsSinceOptimize = new Map<string, number>();

let _embedder: ((texts: string[]) => Promise<number[][]>) | null = null;
let _embedderLoading: Promise<void> | null = null;
let _available: boolean | null = null;
let _availabilityCheckedAt = 0;
let _unavailable: { reason: VectorStoreUnavailableReason; error: string } | null = null;
let _simulatedFailure: VectorStoreUnavailableReason | null = null;
const missingWarned = new Set<string>();

class VectorStoreUnavailableError extends Error {
  constructor(
    readonly reason: VectorStoreUnavailableReason,
    message: string,
  ) {
    super(message);
  }
}

function resetConnection(): void {
  _tables.forEach((t) => {
    try {
      t.close();
    } catch {
      /* already closed */
    }
  });
  _tables.clear();
  _upsertsSinceOptimize.clear();
  _connection = null;
}

/** Test hook: point the store at a temp dir, swap the embedder, or simulate a load failure. */
export function __setVectorSearchTestDoubles(doubles: {
  dbPath?: string;
  embedder?: (texts: string[]) => Promise<number[][]>;
  unavailable?: VectorStoreUnavailableReason;
} | null): void {
  resetConnection();
  _dbPath = doubles?.dbPath ?? (process.env.LANCEDB_PATH || DEFAULT_LANCEDB_PATH);
  _embedder = doubles?.embedder ?? null;
  _embedderLoading = null;
  _available = null;
  _availabilityCheckedAt = 0;
  _unavailable = null;
  _simulatedFailure = doubles?.unavailable ?? null;
  missingWarned.clear();
}

async function getEmbedder(): Promise<(texts: string[]) => Promise<number[][]>> {
  if (_embedder) return _embedder;

  if (!_embedderLoading) {
    _embedderLoading = (async () => {
      const { pipeline, env } = await import("@xenova/transformers");
      env.allowLocalModels = false;
      env.cacheDir = ".cache/xenova-models";
      const pipe = await pipeline("feature-extraction", EMBEDDING_MODEL);

      _embedder = async (texts: string[]): Promise<number[][]> => {
        const output = await pipe(texts, { pooling: "mean", normalize: true });
        const data: number[][] = [];
        const dims = output.dims;
        const batchSize = dims[0];
        const vecSize = dims[dims.length - 1];
        for (let i = 0; i < batchSize; i++) {
          data.push(Array.from(output.data.slice(i * vecSize, (i + 1) * vecSize) as Float32Array));
        }
        return data;
      };

      log.info(`[vector-search] Local embedding model "${EMBEDDING_MODEL}" loaded`);
    })();
  }

  await _embedderLoading;
  return _embedder!;
}

function absoluteDbPath(): string {
  return path.resolve(getProjectRoot(), _dbPath);
}

async function getConnection(): Promise<{ lance: LanceModule; conn: Connection }> {
  if (_simulatedFailure) {
    throw new VectorStoreUnavailableError(_simulatedFailure, `Simulated ${_simulatedFailure}`);
  }
  if (!_connection) {
    _connection = (async () => {
      let lance: LanceModule;
      try {
        lance = await import("@lancedb/lancedb");
      } catch (err) {
        throw new VectorStoreUnavailableError("module_load", err instanceof Error ? err.message : String(err));
      }
      const dir = absoluteDbPath();
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
      } catch (err) {
        throw new VectorStoreUnavailableError(
          "storage_not_writable",
          `${dir}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      try {
        const conn = await lance.connect(dir, { readConsistencyInterval: 0 });
        return { lance, conn };
      } catch (err) {
        throw new VectorStoreUnavailableError("open_failed", err instanceof Error ? err.message : String(err));
      }
    })();
    _connection.catch(() => {
      _connection = null;
    });
  }
  return _connection;
}

async function getSchema(): Promise<unknown> {
  if (_schema) return _schema;
  const arrow: ArrowModule = await import("apache-arrow");
  _schema = new arrow.Schema([
    new arrow.Field("id", new arrow.Utf8(), false),
    new arrow.Field(
      "vector",
      new arrow.FixedSizeList(VECTOR_SIZE, new arrow.Field("item", new arrow.Float32(), true)),
      false,
    ),
    new arrow.Field("key", new arrow.Utf8(), true),
    new arrow.Field("slug", new arrow.Utf8(), true),
    new arrow.Field("locale", new arrow.Utf8(), true),
    new arrow.Field("status", new arrow.Utf8(), true),
    new arrow.Field("text_hash", new arrow.Utf8(), true),
    // MDC catalog columns: description kind, Destiny program code and row position
    // (full-replace catalog/FAQ tables written by indexItems).
    new arrow.Field("kind", new arrow.Utf8(), true),
    new arrow.Field("destiny_code", new arrow.Utf8(), true),
    new arrow.Field("idx", new arrow.Int32(), true),
  ]);
  return _schema;
}

function setAvailability(next: boolean, failure?: { reason: VectorStoreUnavailableReason; error: string }): void {
  const changed = _available !== next;
  _available = next;
  _availabilityCheckedAt = Date.now();
  _unavailable = next ? null : failure ?? _unavailable;
  if (changed && !next && _unavailable) {
    log.error(_unavailable, "[vector-search] Vector store unavailable — search falls back to keywords");
  }
}

function failureOf(err: unknown): { reason: VectorStoreUnavailableReason; error: string } {
  if (err instanceof VectorStoreUnavailableError) return { reason: err.reason, error: err.message };
  return { reason: "open_failed", error: err instanceof Error ? err.message : String(err) };
}

export async function isAvailable(): Promise<boolean> {
  const now = Date.now();
  if (_available !== null && now - _availabilityCheckedAt < AVAILABILITY_TTL_MS) {
    return _available;
  }
  try {
    await getConnection();
    setAvailability(true);
  } catch (err) {
    setAvailability(false, failureOf(err));
  }
  return _available as boolean;
}

/** Why the store is unavailable (null while it is healthy or never checked). */
export function getUnavailableReason(): { reason: VectorStoreUnavailableReason; error: string } | null {
  return _available === false ? _unavailable : null;
}

function resetAvailabilityCache(): void {
  _availabilityCheckedAt = 0;
}

export interface VectorSearchCollectionStatus {
  name: string;
  rows: number;
  bytes: number;
}

export interface VectorSearchStatus {
  available: boolean;
  storage_path: string;
  embedding_model: string;
  vector_size: number;
  distance: "Cosine";
  error: string | null;
  error_reason: VectorStoreUnavailableReason | null;
  collections: VectorSearchCollectionStatus[];
  embedder_loaded: boolean;
}

/** Fresh health check for the admin UI — bypasses the availability TTL cache. */
export async function getStatus(): Promise<VectorSearchStatus> {
  resetAvailabilityCache();
  const base: Omit<VectorSearchStatus, "available" | "error" | "error_reason" | "collections"> = {
    storage_path: absoluteDbPath(),
    embedding_model: EMBEDDING_MODEL,
    vector_size: VECTOR_SIZE,
    distance: "Cosine",
    embedder_loaded: _embedder !== null,
  };

  try {
    const { conn } = await getConnection();
    const names = await conn.tableNames();
    const collections: VectorSearchCollectionStatus[] = [];
    for (const name of names) {
      try {
        const stats = await (await openTable(name)).stats();
        collections.push({ name, rows: stats.numRows, bytes: stats.totalBytes });
      } catch {
        collections.push({ name, rows: 0, bytes: 0 });
      }
    }
    setAvailability(true);
    return { ...base, available: true, error: null, error_reason: null, collections };
  } catch (err) {
    const failure = failureOf(err);
    setAvailability(false, failure);
    return { ...base, available: false, error: failure.error, error_reason: failure.reason, collections: [] };
  }
}

/** Bare database-name table used by the MDC playground catalog/FAQ full-replace index. */
export function legacyCollectionName(dbName: string): string {
  return dbName;
}

/** Site-scoped table name: `<contentFolder>__<dbName>`. Accepts a folder name or a content root path. */
export function siteCollectionName(contentFolderOrRoot: string, dbName: string): string {
  const folder = path.basename(contentFolderOrRoot).replace(/[^A-Za-z0-9_-]+/g, "-");
  return `${folder}__${dbName}`;
}

function isMissingTableError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /was not found|not found|does not exist/i.test(text);
}

async function openTable(name: string): Promise<Table> {
  const cached = _tables.get(name);
  if (cached?.isOpen()) return cached;
  const { conn } = await getConnection();
  const table = await conn.openTable(name);
  _tables.set(name, table);
  return table;
}

/** Open the table, or null when it does not exist. Throws when the store is unavailable. */
async function openTableIfExists(name: string): Promise<Table | null> {
  try {
    return await openTable(name);
  } catch (err) {
    if (err instanceof VectorStoreUnavailableError) throw err;
    if (isMissingTableError(err)) {
      _tables.delete(name);
      return null;
    }
    throw err;
  }
}

/** Columns every table must have; older tables without them are rebuilt on the next write. */
const REQUIRED_COLUMNS = ["id", "vector", "key", "slug", "locale", "status", "text_hash", "kind", "destiny_code", "idx"];

async function hasCurrentSchema(table: Table): Promise<boolean> {
  try {
    const schema = (await table.schema()) as { fields: Array<{ name: string }> };
    const names = new Set(schema.fields.map((f) => f.name));
    return REQUIRED_COLUMNS.every((c) => names.has(c));
  } catch {
    return true;
  }
}

async function ensureTable(name: string): Promise<Table> {
  const existing = await openTableIfExists(name);
  if (existing && (await hasCurrentSchema(existing))) return existing;
  if (existing) {
    log.warn({ name }, "[vector-search] Table schema is out of date; rebuilding it");
    await dropTable(name);
  }
  const { conn } = await getConnection();
  const table = await conn.createEmptyTable(name, (await getSchema()) as never, { mode: "create", existOk: true });
  _tables.set(name, table);
  log.info(`[vector-search] Created table "${name}" (size=${VECTOR_SIZE})`);
  return table;
}

export async function collectionExists(name: string): Promise<boolean> {
  return (await openTableIfExists(name)) !== null;
}

/** Row count, or null when the table does not exist. Throws when the store is unavailable. */
export async function getCollectionPointCount(name: string): Promise<number | null> {
  const table = await openTableIfExists(name);
  if (!table) return null;
  try {
    return await table.countRows();
  } catch (err) {
    if (isMissingTableError(err)) {
      _tables.delete(name);
      return null;
    }
    throw err;
  }
}

export async function listCollections(): Promise<string[]> {
  const { conn } = await getConnection();
  return conn.tableNames();
}

async function dropTable(name: string): Promise<void> {
  const { conn } = await getConnection();
  const cached = _tables.get(name);
  _tables.delete(name);
  _upsertsSinceOptimize.delete(name);
  try {
    cached?.close();
  } catch {
    /* already closed */
  }
  await conn.dropTable(name);
}

/** Best effort — never throws. */
export async function deleteCollection(name: string): Promise<boolean> {
  try {
    if (!(await collectionExists(name))) return false;
    await dropTable(name);
    log.info(`[vector-search] Deleted table "${name}"`);
    return true;
  } catch (err) {
    log.warn({ err, name }, "[vector-search] deleteCollection failed");
    return false;
  }
}

function buildText(item: Record<string, unknown>, fields: string[]): string {
  return fields
    .map((f) => {
      const val = item[f];
      if (val === null || val === undefined) return "";
      if (typeof val === "object") return JSON.stringify(val);
      return String(val);
    })
    .filter(Boolean)
    .join(" ");
}

function itemLocale(item: Record<string, unknown>): string | null {
  if (typeof item.locale === "string") return item.locale;
  if (typeof item.language === "string") return item.language;
  if (typeof item.lang === "string") return item.lang;
  return null;
}

function sha1(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

/**
 * Stable identity for a database row in the vector index: `slug`, else `id`,
 * else `c:` + hash of locale and embedded text (rows without a slug, e.g. testimonials).
 */
export function vectorItemKey(item: Record<string, unknown>, fields: string[]): string {
  const raw = item.slug ?? item.id;
  if (raw !== undefined && raw !== null && String(raw) !== "") return String(raw);
  return `c:${sha1(`${itemLocale(item) ?? ""}\n${buildText(item, fields)}`)}`;
}

function textHash(text: string, fields: string[]): string {
  return sha1(`${EMBEDDING_MODEL}\n${fields.join(",")}\n${text}`);
}

async function generateEmbeddings(texts: string[]): Promise<number[][]> {
  const embed = await getEmbedder();
  return embed(texts);
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

type Row = {
  id: string;
  vector: number[];
  key: string | null;
  slug: string;
  locale: string | null;
  status: string | null;
  text_hash: string | null;
  kind: string | null;
  destiny_code: string | null;
  idx: number | null;
};

function itemKind(item: Record<string, unknown>): string | null {
  return typeof item.kind === "string" && item.kind ? item.kind : null;
}

function itemDestinyCode(item: Record<string, unknown>): string | null {
  return item.destiny_code != null && String(item.destiny_code).trim() ? String(item.destiny_code) : null;
}

function toRow(key: string, hash: string, item: Record<string, unknown>, vector: number[]): Row {
  return {
    id: key,
    vector,
    key,
    slug: String(item.slug ?? item.id ?? ""),
    locale: itemLocale(item),
    status: typeof item.status === "string" ? item.status : null,
    text_hash: hash,
    kind: itemKind(item),
    destiny_code: itemDestinyCode(item),
    idx: null,
  };
}

/** Identity stored beside the vector. Meaning stays in the embedding. */
export function pointPayload(item: Record<string, unknown>, index: number): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    _idx: index,
    slug: String(item.slug ?? item.id ?? index),
    locale: itemLocale(item),
  };
  const kind = itemKind(item);
  if (kind) payload.kind = kind;
  const code = itemDestinyCode(item);
  if (code) payload.destiny_code = code;
  return payload;
}

/** SQL filter for locale / kind / Destiny codes, or undefined when nothing filters. */
export function vectorSearchFilter(options: {
  locale?: string;
  kind?: string;
  destinyCodes?: string[];
}): string | undefined {
  const clauses: string[] = [];
  if (options.locale) clauses.push(`locale = ${sqlString(options.locale)}`);
  if (options.kind) clauses.push(`kind = ${sqlString(options.kind)}`);
  const codes = (options.destinyCodes ?? []).map((code) => code.trim()).filter(Boolean);
  if (codes.length > 0) clauses.push(`destiny_code IN (${codes.map(sqlString).join(", ")})`);
  return clauses.length > 0 ? clauses.join(" AND ") : undefined;
}

async function upsertRows(table: Table, rows: Row[]): Promise<void> {
  const { lance } = await getConnection();
  const data = lance.makeArrowTable(rows, { schema: (await getSchema()) as never });
  await table.mergeInsert("id").whenMatchedUpdateAll().whenNotMatchedInsertAll().execute(data);
}

async function optimizeTable(name: string, table: Table): Promise<void> {
  try {
    await table.optimize({ cleanupOlderThan: new Date(Date.now() - VERSION_RETENTION_MS) });
    _upsertsSinceOptimize.set(name, 0);
  } catch (err) {
    // Another writer compacting the same table at once wins; the next write retries.
    const conflict = /commit conflict/i.test(err instanceof Error ? err.message : String(err));
    if (conflict) log.debug({ name }, "[vector-search] optimize skipped (concurrent compaction)");
    else log.warn({ err, name }, "[vector-search] optimize failed");
  }
}

export interface SyncIndexResult {
  collection: string;
  embedded: number;
  unchanged: number;
  deleted: number;
  total: number;
}

export interface SyncIndexOptions {
  /** Drop the table first and embed every item. */
  rebuild?: boolean;
  onProgress?: (embedded: number, toEmbed: number) => void;
}

/**
 * Bring table `collection` in line with `items`: embed only new or changed rows
 * (by text_hash), delete rows that are gone. Throws when the store is unavailable.
 */
export async function syncIndex(
  collection: string,
  items: Record<string, unknown>[],
  fields: string[],
  opts: SyncIndexOptions = {},
): Promise<SyncIndexResult> {
  if (opts.rebuild && (await collectionExists(collection))) await dropTable(collection);
  const table = await ensureTable(collection);

  const desired = new Map<string, { key: string; hash: string; text: string; item: Record<string, unknown> }>();
  for (const item of items) {
    const key = vectorItemKey(item, fields);
    if (desired.has(key)) continue;
    const text = buildText(item, fields);
    desired.set(key, { key, hash: textHash(text, fields), text, item });
  }

  const existing = new Map<string, unknown>();
  if (!opts.rebuild) {
    const rows = (await table.query().select(["id", "text_hash"]).toArray()) as Array<{ id: string; text_hash: unknown }>;
    for (const r of rows) existing.set(String(r.id), r.text_hash);
  }

  const toEmbed = Array.from(desired.values()).filter((d) => existing.get(d.key) !== d.hash);
  const toDelete = Array.from(existing.keys()).filter((id) => !desired.has(id));

  let embedded = 0;
  for (let start = 0; start < toEmbed.length; start += BATCH_SIZE) {
    const batch = toEmbed.slice(start, start + BATCH_SIZE);
    const vectors = await generateEmbeddings(batch.map((d) => d.text));
    await upsertRows(table, batch.map((d, i) => toRow(d.key, d.hash, d.item, vectors[i])));
    embedded += batch.length;
    opts.onProgress?.(embedded, toEmbed.length);
  }

  for (let start = 0; start < toDelete.length; start += DELETE_CHUNK) {
    const chunk = toDelete.slice(start, start + DELETE_CHUNK);
    await table.delete(`id IN (${chunk.map(sqlString).join(", ")})`);
  }

  if (embedded + toDelete.length > 0) await optimizeTable(collection, table);

  const result: SyncIndexResult = {
    collection,
    embedded,
    unchanged: desired.size - toEmbed.length,
    deleted: toDelete.length,
    total: desired.size,
  };
  log.info(result, `[vector-search] Synced "${collection}"`);
  return result;
}

/** Index one row now (proposal similarity index). Best effort — never throws. */
export async function upsertItem(
  collection: string,
  item: Record<string, unknown>,
  fields: string[],
): Promise<void> {
  if (!(await isAvailable())) return;
  try {
    const table = await ensureTable(collection);
    const key = vectorItemKey(item, fields);
    const text = buildText(item, fields);
    const [vector] = await generateEmbeddings([text]);
    await upsertRows(table, [toRow(key, textHash(text, fields), item, vector)]);
    const writes = (_upsertsSinceOptimize.get(collection) ?? 0) + 1;
    _upsertsSinceOptimize.set(collection, writes);
    if (writes >= UPSERTS_PER_OPTIMIZE) await optimizeTable(collection, table);
  } catch (err) {
    log.warn({ err, collection }, "[vector-search] upsertItem failed");
    resetAvailabilityCache();
  }
}

export interface SearchResult {
  slug: string;
  /** Cosine similarity (1 - cosine distance); higher = closer meaning. */
  score: number;
  /** Row key (see vectorItemKey). */
  key?: string;
  /** Row position; full-replace catalog/FAQ tables only. */
  _idx?: number;
  destiny_code?: string;
  kind?: string;
}

export interface VectorSearchResponse {
  hits: SearchResult[];
  /** The store answered but the table does not exist. */
  missingCollection: boolean;
}

const SEARCH_COLUMNS = ["key", "slug", "kind", "destiny_code", "idx", "_distance"];

type SearchRow = {
  key?: string | null;
  slug?: string | null;
  kind?: string | null;
  destiny_code?: string | null;
  idx?: number | null;
  _distance?: number;
};

function toSearchResult(r: SearchRow): SearchResult {
  const hit: SearchResult = {
    slug: String(r.slug ?? r.key ?? ""),
    score: 1 - Number(r._distance ?? 1),
  };
  if (typeof r.key === "string") hit.key = r.key;
  if (typeof r.idx === "number") hit._idx = r.idx;
  if (typeof r.destiny_code === "string") hit.destiny_code = r.destiny_code;
  if (typeof r.kind === "string") hit.kind = r.kind;
  return hit;
}

export async function search(
  collection: string,
  query: string,
  limit = 20,
  localeFilter?: string,
  kindFilter?: string,
): Promise<VectorSearchResponse> {
  if (!(await isAvailable())) {
    return { hits: [], missingCollection: false };
  }

  try {
    const table = await openTableIfExists(collection);
    if (!table) {
      if (!missingWarned.has(collection)) {
        missingWarned.add(collection);
        log.warn({ collection }, `[vector-search] Table "${collection}" does not exist yet`);
      }
      return { hits: [], missingCollection: true };
    }

    const [queryEmbedding] = await generateEmbeddings([query]);
    let q = table
      .vectorSearch(queryEmbedding)
      .distanceType("cosine")
      .select(SEARCH_COLUMNS)
      .limit(limit);
    const where = vectorSearchFilter({ locale: localeFilter, kind: kindFilter });
    if (where) q = q.where(where);
    const rows = (await q.toArray()) as SearchRow[];
    missingWarned.delete(collection);

    return {
      missingCollection: false,
      hits: rows.map(toSearchResult),
    };
  } catch (err) {
    if (!(err instanceof VectorStoreUnavailableError) && isMissingTableError(err)) {
      _tables.delete(collection);
      return { hits: [], missingCollection: true };
    }
    log.error({ err }, `[vector-search] Search failed for "${collection}":`);
    resetAvailabilityCache();
    return { hits: [], missingCollection: false };
  }
}

const indexInFlight = new Map<string, Promise<void>>();
const indexLatest = new Map<string, { items: Record<string, unknown>[]; fields: string[] }>();

/** The catalog sync waits on this so search does not run against a half-written index. */
export function indexInFlightFor(dbName: string): Promise<void> | undefined {
  return indexInFlight.get(dbName);
}

function errorDetail(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  const causeText = cause instanceof Error ? cause.message : cause ? String(cause) : "";
  return causeText ? `${err.message}: ${causeText}` : err.message;
}

/** Add rows; a rejected batch is split until the bad row is isolated and skipped. */
async function addRows(table: Table, rows: Row[], skipped: string[], streak: { count: number }): Promise<void> {
  const finite = rows.filter((row) => {
    const ok = row.vector.length === VECTOR_SIZE && row.vector.every((value) => Number.isFinite(value));
    if (!ok) skipped.push(row.slug || row.id);
    return ok;
  });
  if (finite.length === 0) return;
  try {
    const { lance } = await getConnection();
    await table.add(lance.makeArrowTable(finite, { schema: (await getSchema()) as never }));
    streak.count = 0;
  } catch (err) {
    if (finite.length === 1) {
      streak.count += 1;
      if (streak.count >= 5) throw err;
      skipped.push(finite[0].slug || finite[0].id);
      log.warn({ err, slug: finite[0].slug }, "[vector-search] skipped one row");
      return;
    }
    const mid = Math.ceil(finite.length / 2);
    await addRows(table, finite.slice(0, mid), skipped, streak);
    await addRows(table, finite.slice(mid), skipped, streak);
  }
}

/**
 * Full replace index for MDC playground catalog/FAQ sync (bare database-name table).
 * Platform databases use syncIndex via the vector-index queue instead.
 */
async function runIndex(dbName: string, items: Record<string, unknown>[], fields: string[]): Promise<void> {
  if (!(await isAvailable())) {
    log.info(`[vector-search] Vector store not available — skipping index for "${dbName}"`);
    return;
  }
  if (items.length === 0) {
    log.info(`[vector-search] No rows to index for "${dbName}"`);
    return;
  }

  setJobState(dbName, "index", {
    status: "running",
    fetched: 0,
    total: items.length,
    startedAt: new Date().toISOString(),
  });

  const name = legacyCollectionName(dbName);
  try {
    if (await collectionExists(name)) await dropTable(name);
    const table = await ensureTable(name);
    let indexed = 0;
    const skipped: string[] = [];
    const streak = { count: 0 };

    for (let start = 0; start < items.length; start += BATCH_SIZE) {
      const batch = items.slice(start, start + BATCH_SIZE);
      const embeddings = await generateEmbeddings(batch.map((item) => buildText(item, fields)));
      const rows: Row[] = batch.map((item, i) => {
        const index = start + i;
        const payload = pointPayload(item, index);
        return {
          id: String(index),
          vector: embeddings[i] ?? [],
          key: null,
          slug: String(payload.slug),
          locale: itemLocale(item),
          status: typeof item.status === "string" ? item.status : null,
          text_hash: null,
          kind: itemKind(item),
          destiny_code: itemDestinyCode(item),
          idx: index,
        };
      });
      await addRows(table, rows, skipped, streak);
      indexed += batch.length;
      setJobState(dbName, "index", { status: "running", fetched: indexed, total: items.length });
      log.info(
        `[vector-search] Indexed batch ${Math.floor(start / BATCH_SIZE) + 1} (${batch.length} items) for "${dbName}"`,
      );
    }

    if (skipped.length > 50) throw new Error(`Skipped ${skipped.length} rows`);
    if (skipped.length > 0) {
      log.warn({ count: skipped.length, sample: skipped.slice(0, 20) }, "[vector-search] some rows were skipped");
    }
    await optimizeTable(name, table);

    setJobState(dbName, "index", {
      status: "done",
      fetched: items.length,
      total: items.length,
      finishedAt: new Date().toISOString(),
    });
    log.info(`[vector-search] Indexed ${items.length} items for "${dbName}"`);
    try {
      const { invalidateDatabaseSearchCache } = await import("./database-search");
      await invalidateDatabaseSearchCache(dbName);
    } catch (invErr) {
      log.warn({ err: invErr, dbName }, "[vector-search] Search cache invalidate failed");
    }
  } catch (err) {
    setJobState(dbName, "index", {
      status: "error",
      error: errorDetail(err),
      finishedAt: new Date().toISOString(),
    });
    log.error({ err }, `[vector-search] Failed to index "${dbName}":`);
    resetAvailabilityCache();
    throw err;
  }
}

export function indexItems(dbName: string, items: Record<string, unknown>[], fields: string[]): Promise<void> {
  indexLatest.set(dbName, { items, fields });
  const existing = indexInFlight.get(dbName);
  if (existing) return existing;
  const run = (async () => {
    let error: unknown;
    for (;;) {
      const next = indexLatest.get(dbName);
      if (!next) break;
      indexLatest.delete(dbName);
      try {
        await runIndex(dbName, next.items, next.fields);
        error = undefined;
      } catch (err) {
        error = err;
      }
    }
    if (error) throw error;
  })().finally(() => {
    if (indexInFlight.get(dbName) === run) indexInFlight.delete(dbName);
  });
  indexInFlight.set(dbName, run);
  return run;
}

/**
 * Second pass: the same phrase, only against chunks of the codes the first pass returned.
 * The listings search calls it through catalog-second-pass; the nightly sync fills the chunks.
 */
export async function searchChunks(
  query: string,
  destinyCodes: string[],
  limit = 10,
  localeFilter?: string,
): Promise<SearchResult[]> {
  const codes = destinyCodes.map((code) => code.trim()).filter(Boolean);
  if (!query.trim() || codes.length === 0) return [];
  if (!(await isAvailable())) return [];

  try {
    // Before the first nightly chunk index the table does not exist yet (SPEC-CAT2 E1).
    const table = await openTableIfExists(legacyCollectionName(CATALOG_CHUNKS_DB_NAME));
    if (!table) return [];
    const [queryEmbedding] = await generateEmbeddings([query]);
    let q = table.vectorSearch(queryEmbedding).distanceType("cosine").select(SEARCH_COLUMNS).limit(limit);
    const where = vectorSearchFilter({ locale: localeFilter, destinyCodes: codes });
    if (where) q = q.where(where);
    const rows = (await q.toArray()) as SearchRow[];
    return rows.map((r) => {
      const hit = toSearchResult(r);
      delete hit.key;
      delete hit._idx;
      return hit;
    });
  } catch (err) {
    if (!(err instanceof VectorStoreUnavailableError) && isMissingTableError(err)) return [];
    log.error({ err }, "[vector-search] Chunk search failed");
    resetAvailabilityCache();
    return [];
  }
}
