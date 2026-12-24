/**
 * Pull the playground catalog over HTTP and store it for the date grid and semantic search.
 */
import fs from "fs";
import path from "path";
import yaml from "js-yaml";
import { indexInFlightFor, indexItems } from "./vector-search";
import { child } from "./logger";
import { getSiteContextMap } from "./site-manager";
import { CATALOG_SNAPSHOT_FILES, CATALOG_SYNC_AUTHOR, recordSystemWrites } from "./system-file-authors";
import {
  CATALOG_CHUNKS_DB_NAME,
  CATALOG_DB_NAME,
  CATALOG_DESCRIPTIONS_DB_NAME,
  CHUNK_VECTOR_FIELDS,
  DESCRIPTION_VECTOR_FIELDS,
  fetchAllCatalog,
  fetchCatalogDetail,
  nyDateKey,
  offeringsFromCatalog,
  playgroundCatalogBaseUrl,
  toCatalogChunks,
  toChunkDocuments,
  toDescriptionDocuments,
  toSearchDocuments,
  type CatalogItem,
  type CatalogKind,
  type CatalogLang,
} from "@shared/playground-catalog";

const log = child({ module: "playground-catalog" });

export const CATALOG_CONTENT_ROOT_NAME = "site_learning-mdc-edu";

export function catalogToken(env: NodeJS.ProcessEnv = process.env): string {
  return env.CAXTON_CATALOG_TOKEN?.trim() || "";
}

function learningSite() {
  for (const ctx of getSiteContextMap().values()) {
    if (ctx.contentRootName === CATALOG_CONTENT_ROOT_NAME) return ctx;
  }
  return null;
}

/**
 * Save description fingerprints from the catalog already on disk.
 * A hung playground download must not leave search on the old index.
 */
export function startCatalogDescriptionReindex(): { documents: number; indexing: "started" | "already_running" } {
  const site = learningSite();
  if (!site) throw new Error(`Site ${CATALOG_CONTENT_ROOT_NAME} is not loaded`);
  const file = path.join(site.contentRoot, "db", CATALOG_DESCRIPTIONS_DB_NAME, "items.json");
  if (!fs.existsSync(file)) throw new Error("Description rows are not on disk yet");
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error("Description rows are not on disk yet");
  const already = Boolean(indexInFlightFor(CATALOG_DESCRIPTIONS_DB_NAME));
  void indexItems(CATALOG_DESCRIPTIONS_DB_NAME, parsed as Record<string, unknown>[], [...DESCRIPTION_VECTOR_FIELDS])
    .catch((err) => log.error({ err }, "[playground-catalog] description reindex failed"));
  return { documents: parsed.length, indexing: already ? "already_running" : "started" };
}

/**
 * Databases the nightly pull reloads. Chunks are not in this list: they have no
 * config.yml, so they are not a database; indexCatalogChunks indexes them.
 */
export function catalogDatabasesToRefresh(): string[] {
  return [CATALOG_DB_NAME, CATALOG_DESCRIPTIONS_DB_NAME];
}

function writeYaml(filePath: string, value: Record<string, unknown>): void {
  fs.writeFileSync(filePath, yaml.dump(value));
}

function disableFatCatalogVectors(dbDir: string): void {
  const configPath = path.join(dbDir, "config.yml");
  if (!fs.existsSync(configPath)) {
    writeYaml(configPath, {
      name: CATALOG_DB_NAME,
      description: "Courses and content pieces from the playground catalog, including ESOL.",
      source: { type: "local", local: { filename: "items.json" } },
      cache: { ttl_minutes: 1440 },
      vector_search: {
        enabled: false,
        fields: ["title", "description", "program_area_name", "kind"],
      },
      search_fields: ["title", "description", "program_area_name", "destiny_code", "landing_slug", "kind"],
    });
    return;
  }
  const loaded = yaml.load(fs.readFileSync(configPath, "utf8"));
  const config = loaded && typeof loaded === "object" ? loaded as Record<string, unknown> : {};
  const current = config.vector_search;
  const fields = current && typeof current === "object" && Array.isArray((current as { fields?: unknown }).fields)
    ? (current as { fields: string[] }).fields
    : ["title", "description", "program_area_name", "kind"];
  config.vector_search = { ...(current && typeof current === "object" ? current as object : {}), enabled: false, fields };
  writeYaml(configPath, config);
}

export function writeCatalogSnapshot(contentRoot: string, items: CatalogItem[], fetchedAt: string): {
  offerings: number;
  documents: number;
  descriptionDocuments: number;
  chunkDocuments: number;
} {
  const today = nyDateKey(new Date(fetchedAt));
  const offerings = offeringsFromCatalog(items, today);
  const documents = toSearchDocuments(items);
  const descriptions = toDescriptionDocuments(items);
  const chunks = toChunkDocuments(toCatalogChunks(descriptions));
  const dataDir = path.join(contentRoot, "data");
  const dbDir = path.join(contentRoot, "db", CATALOG_DB_NAME);
  const descriptionsDir = path.join(contentRoot, "db", CATALOG_DESCRIPTIONS_DB_NAME);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(dbDir, { recursive: true });
  fs.mkdirSync(descriptionsDir, { recursive: true });

  const offeringsFile = path.join(dataDir, "ce-offerings.json");
  fs.writeFileSync(
    offeringsFile,
    `${JSON.stringify({
      source: "Playground catalog API /api/v2/destiny/catalog. Not a SQL dump.",
      fetched_at: fetchedAt,
      generated_on: today,
      offerings,
    }, null, 2)}\n`,
  );

  fs.writeFileSync(path.join(dbDir, "items.json"), `${JSON.stringify(documents, null, 2)}\n`);
  disableFatCatalogVectors(dbDir);

  fs.writeFileSync(path.join(descriptionsDir, "items.json"), `${JSON.stringify(descriptions, null, 2)}\n`);
  writeYaml(path.join(descriptionsDir, "config.yml"), {
    name: CATALOG_DESCRIPTIONS_DB_NAME,
    description: "Destiny descriptions for semantic search. One English row per destiny code, embedded with its title, program area and stream.",
    source: { type: "local", local: { filename: "items.json" } },
    cache: { ttl_minutes: 1440 },
    vector_search: {
      enabled: true,
      fields: [...DESCRIPTION_VECTOR_FIELDS],
    },
    search_fields: ["description", "destiny_code"],
  });

  writeChunkRows(contentRoot, chunks);

  return {
    offerings: offerings.length,
    documents: documents.length,
    descriptionDocuments: descriptions.length,
    chunkDocuments: chunks.length,
  };
}

function chunkRowsFile(contentRoot: string): string {
  return path.join(contentRoot, "db", CATALOG_CHUNKS_DB_NAME, "items.json");
}

function writeChunkRows(contentRoot: string, chunks: Record<string, unknown>[]): void {
  fs.mkdirSync(path.dirname(chunkRowsFile(contentRoot)), { recursive: true });
  fs.writeFileSync(chunkRowsFile(contentRoot), `${JSON.stringify(chunks, null, 2)}\n`);
}

type ChunkIndexer = (dbName: string, rows: Record<string, unknown>[], fields: string[]) => Promise<void>;

/** Second layer (SPEC-CAT2 C4): embed the chunk rows on disk into ce-catalog-chunks. Returns how many. */
export async function indexCatalogChunks(contentRoot: string, indexer: ChunkIndexer = indexItems): Promise<number> {
  const file = chunkRowsFile(contentRoot);
  const rows = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>[]) : [];
  if (rows.length === 0) return 0;
  await indexer(CATALOG_CHUNKS_DB_NAME, rows, [...CHUNK_VECTOR_FIELDS]);
  log.info({ chunks: rows.length }, "[playground-catalog] chunks indexed");
  return rows.length;
}

export async function syncPlaygroundCatalog(): Promise<{
  items: number;
  offerings: number;
  documents: number;
  descriptionDocuments: number;
  chunkDocuments: number;
  contentRoot: string;
}> {
  const token = catalogToken();
  if (!token) throw new Error("CAXTON_CATALOG_TOKEN is not set");
  const site = learningSite();
  if (!site) throw new Error(`Site ${CATALOG_CONTENT_ROOT_NAME} is not loaded`);

  const baseUrl = playgroundCatalogBaseUrl();
  const items = await fetchAllCatalog(baseUrl, token);
  const fetchedAt = new Date().toISOString();
  const written = writeCatalogSnapshot(site.contentRoot, items, fetchedAt);
  await recordSystemWrites(site.contentRoot, CATALOG_SNAPSHOT_FILES, CATALOG_SYNC_AUTHOR);

  site.database.reload();
  for (const name of catalogDatabasesToRefresh()) {
    await site.database.fetchItems(name, true);
    const pending = indexInFlightFor(name);
    if (pending) await pending;
  }
  await indexCatalogChunks(site.contentRoot).catch((err) =>
    log.error({ err }, "[playground-catalog] chunk index failed; the first layer still answers"));

  log.info(
    { items: items.length, ...written, contentRoot: site.contentRootName },
    "[playground-catalog] synced",
  );
  return { items: items.length, ...written, contentRoot: site.contentRoot };
}

/** One catalog row. Same HTTP client the nightly poll uses for the list. */
export async function readCatalogItem(
  kind: CatalogKind,
  destinyCode: string,
  lang: CatalogLang = "en",
): Promise<CatalogItem> {
  const token = catalogToken();
  if (!token) throw new Error("CAXTON_CATALOG_TOKEN is not set");
  return fetchCatalogDetail(playgroundCatalogBaseUrl(), token, kind, destinyCode, lang);
}
