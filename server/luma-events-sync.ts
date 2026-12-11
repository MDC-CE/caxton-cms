/**
 * Pull upcoming events from the public Luma calendars into the
 * `luma-events` database of site_learning-mdc-edu.
 * Spec: docs/specs/SPEC-luma-events.md
 */
import fs from "fs";
import path from "path";
import yaml from "js-yaml";
import { child } from "./logger";
import { getSiteContextMap } from "./site-manager";
import {
  LUMA_EVENTS_DB_NAME,
  LUMA_PUBLIC_API_BASE,
  lumaCalendarIds,
  mergeLumaEvents,
  mirrorToText,
  needsDescription,
  parseLumaEntry,
  type LumaEventRow,
  type LumaMergeCounts,
} from "@shared/luma-events";

const log = child({ module: "luma-events-sync" });

export const LUMA_CONTENT_ROOT_NAME = "site_learning-mdc-edu";
export const LUMA_HTTP_TIMEOUT_MS = 30_000;
export const LUMA_DETAIL_PAUSE_MS = 500;
export const LUMA_DETAIL_MAX_PER_RUN = 60;
/** More active future events than this, and a calendar returning 0, means Luma is broken. */
export const LUMA_EMPTY_GUARD_MIN_ACTIVE = 3;

const DEFAULT_CONFIG = {
  name: LUMA_EVENTS_DB_NAME,
  description: "CE events synced every night from the public Luma calendars.",
  source: { type: "local", local: { filename: "items.json" } },
  cache: { ttl_minutes: 60 },
  search_fields: ["title", "description", "campus", "format", "location_type"],
  vector_search: { enabled: true, fields: ["title", "description", "campus"] },
};

export interface LumaDescriptionReport {
  requested: number;
  ok: number;
  failed: number;
  deferred: number;
}

export type SyncLumaEventsReport = Partial<LumaMergeCounts> & {
  contentRoot: string;
  calendars: string[];
  total: number;
  wrote: boolean;
  skipped?: boolean;
  aborted?: boolean;
  abortReason?: string;
  reloaded?: boolean;
  reloadSkipped?: string;
  descriptions: LumaDescriptionReport;
};

export interface SyncLumaEventsOptions {
  contentRoot?: string;
  calendars?: string[];
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Reload the site database after writing (default true). */
  reload?: boolean;
}

type SyncDeps = Required<Pick<SyncLumaEventsOptions, "fetchImpl" | "now" | "sleep">>;

function learningSite() {
  for (const ctx of getSiteContextMap().values()) {
    if (ctx.contentRootName === LUMA_CONTENT_ROOT_NAME) return ctx;
  }
  return null;
}

export function lumaEventsPaths(contentRoot: string) {
  const dbDir = path.join(contentRoot, "db", LUMA_EVENTS_DB_NAME);
  return { dbDir, itemsPath: path.join(dbDir, "items.json"), configPath: path.join(dbDir, "config.yml") };
}

export function readLumaEvents(contentRoot: string): LumaEventRow[] {
  const { itemsPath } = lumaEventsPaths(contentRoot);
  if (!fs.existsSync(itemsPath)) return [];
  const parsed = JSON.parse(fs.readFileSync(itemsPath, "utf8")) as { items?: LumaEventRow[] } | null;
  return Array.isArray(parsed?.items) ? parsed!.items! : [];
}

function writeLumaEvents(contentRoot: string, items: LumaEventRow[]): void {
  const { dbDir, itemsPath, configPath } = lumaEventsPaths(contentRoot);
  fs.mkdirSync(dbDir, { recursive: true });
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, yaml.dump(DEFAULT_CONFIG, { lineWidth: 100, noRefs: true }), "utf8");
  }
  const tmp = `${itemsPath}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ items }, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, itemsPath);
}

async function getJson(url: string, deps: SyncDeps): Promise<unknown> {
  const res = await deps.fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": "caxton-luma-events-sync" },
    signal: AbortSignal.timeout(LUMA_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchCalendar(calendarId: string, deps: SyncDeps): Promise<LumaEventRow[]> {
  const url = `${LUMA_PUBLIC_API_BASE}/calendar/get-items?calendar_api_id=${encodeURIComponent(calendarId)}`;
  const payload = (await getJson(url, deps)) as { entries?: unknown } | null;
  if (!Array.isArray(payload?.entries)) throw new Error("response has no entries list");
  const rows = payload.entries.map((entry) => parseLumaEntry(entry, calendarId));
  const kept = rows.filter((row): row is LumaEventRow => row !== null);
  log.info({ calendarId, entries: payload.entries.length, kept: kept.length }, "[luma-events-sync] calendar fetched");
  return kept;
}

function activeFutureCount(rows: LumaEventRow[], calendarId: string, now: Date): number {
  return rows.filter(
    (row) => row.calendar_id === calendarId && row.status === "active" && Date.parse(row.starts_at) >= now.getTime(),
  ).length;
}

/** Fetch every calendar; any failure or suspicious empty answer aborts the whole run. */
async function fetchAll(
  calendars: string[],
  existing: LumaEventRow[],
  deps: SyncDeps,
): Promise<{ rows: LumaEventRow[] } | { abortReason: string }> {
  const rows: LumaEventRow[] = [];
  for (const calendarId of calendars) {
    let fetched: LumaEventRow[];
    try {
      fetched = await fetchCalendar(calendarId, deps);
    } catch (err) {
      return { abortReason: `${calendarId}: ${(err as Error).message}` };
    }
    const active = activeFutureCount(existing, calendarId, deps.now());
    if (fetched.length === 0 && active > LUMA_EMPTY_GUARD_MIN_ACTIVE) {
      return { abortReason: `${calendarId}: Luma returned 0 events while ${active} are active` };
    }
    rows.push(...fetched);
  }
  return { rows };
}

async function fetchDescription(id: string, deps: SyncDeps): Promise<{ description: string; lang: string }> {
  const url = `${LUMA_PUBLIC_API_BASE}/event/get?event_api_id=${encodeURIComponent(id)}`;
  const payload = (await getJson(url, deps)) as { description_mirror?: unknown; locale?: unknown } | null;
  const lang = typeof payload?.locale === "string" ? payload.locale.trim() : "";
  return { description: mirrorToText(payload?.description_mirror), lang };
}

/** Refresh descriptions in place, one call at a time, within the per-run budget. */
async function fillDescriptions(
  items: LumaEventRow[],
  previous: Map<string, LumaEventRow>,
  deps: SyncDeps,
): Promise<LumaDescriptionReport> {
  const now = deps.now();
  const due = items.filter((row) => needsDescription(row, previous.get(row.id), now));
  const batch = due.slice(0, LUMA_DETAIL_MAX_PER_RUN);
  const report: LumaDescriptionReport = { requested: batch.length, ok: 0, failed: 0, deferred: due.length - batch.length };
  for (const [i, row] of batch.entries()) {
    if (i > 0) await deps.sleep(LUMA_DETAIL_PAUSE_MS);
    try {
      Object.assign(row, await fetchDescription(row.id, deps), { description_synced_at: now.toISOString() });
      report.ok++;
    } catch (err) {
      report.failed++;
      log.warn({ eventId: row.id, err: (err as Error).message }, "[luma-events-sync] description fetch failed");
    }
  }
  return report;
}

async function reloadSite(): Promise<{ reloaded: boolean; reloadSkipped?: string }> {
  const site = learningSite();
  if (!site) return { reloaded: false, reloadSkipped: `Site ${LUMA_CONTENT_ROOT_NAME} is not loaded` };
  site.database.reload();
  await site.database.fetchItems(LUMA_EVENTS_DB_NAME, true);
  return { reloaded: true };
}

const NO_DESCRIPTIONS: LumaDescriptionReport = { requested: 0, ok: 0, failed: 0, deferred: 0 };

function resolveDeps(opts: SyncLumaEventsOptions): SyncDeps {
  return {
    fetchImpl: opts.fetchImpl ?? fetch,
    now: opts.now ?? (() => new Date()),
    sleep: opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  };
}

export async function syncLumaEvents(opts: SyncLumaEventsOptions = {}): Promise<SyncLumaEventsReport> {
  const deps = resolveDeps(opts);
  const calendars = opts.calendars ?? lumaCalendarIds(opts.env);
  const contentRoot =
    opts.contentRoot || learningSite()?.contentRoot || path.resolve(process.cwd(), LUMA_CONTENT_ROOT_NAME);
  const base = { contentRoot, calendars, descriptions: NO_DESCRIPTIONS, wrote: false };
  log.info({ calendars, contentRoot }, "[luma-events-sync] start");

  if (calendars.length === 0) {
    log.warn("[luma-events-sync] skipped — LUMA_CALENDAR_API_IDS is not set");
    return { ...base, total: 0, skipped: true };
  }

  const existing = readLumaEvents(contentRoot);
  const fetched = await fetchAll(calendars, existing, deps);
  if ("abortReason" in fetched) {
    const report = { ...base, total: existing.length, aborted: true, abortReason: fetched.abortReason };
    log.warn(report, "[luma-events-sync] aborted — file unchanged");
    return report;
  }

  const { items, counts } = mergeLumaEvents(existing, fetched.rows, deps.now(), { calendars });
  const descriptions = await fillDescriptions(items, new Map(existing.map((row) => [row.id, row])), deps);
  writeLumaEvents(contentRoot, items);
  const reload = opts.reload === false ? { reloaded: false, reloadSkipped: "reload skipped by option" } : await reloadSite();

  const report = { ...base, ...counts, ...reload, descriptions, total: items.length, wrote: true };
  log.info(report, "[luma-events-sync] done");
  return report;
}
