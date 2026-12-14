/**
 * CE events from public Luma calendars, stored in the `luma-events` database.
 * Pure helpers: parsing, merging and scheduling (no network, no files).
 * Spec: docs/specs/SPEC-luma-events.md
 */
import { nextNewYorkTimeAt } from "./playground-faqs";

export const LUMA_EVENTS_DB_NAME = "luma-events";
export const LUMA_PUBLIC_API_BASE = "https://api.lu.ma";
export const LUMA_EVENT_URL_PREFIX = "https://luma.com/";
export const LUMA_DESCRIPTION_MAX = 4000;
export const LUMA_DESCRIPTION_MAX_AGE_DAYS = 7;
export const LUMA_KEEP_OLD_ROWS_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const CALENDAR_ID = /^cal-[A-Za-z0-9]+$/;
const TITLE_CAMPUS = /^(?<title>.*?)\s*\((?<campus>[^)]*\bcampus)\)\s*$/i;
const VIRTUAL_TYPES = new Set(["zoom", "virtual", "online", "meet", "teams", "webinar", "stream"]);
const VIRTUAL_HINTS = ["virtual", "zoom", "online", "webinar"];
const BLOCK_NODES = new Set(["paragraph", "heading", "list_item", "blockquote", "code_block"]);

export type LumaEventStatus = "active" | "removed" | "past";
export type LumaEventFormat = "online" | "in_person";

export interface LumaEventRow {
  id: string;
  entry_id: string | null;
  calendar_id: string;
  title: string;
  campus: string;
  slug: string;
  url: string;
  starts_at: string;
  ends_at: string | null;
  timezone: string;
  location_type: string;
  format: LumaEventFormat;
  cover_url: string | null;
  description: string;
  description_synced_at: string | null;
  lang: string;
  status: LumaEventStatus;
  removed_at: string | null;
  first_seen_at: string;
  synced_at: string;
}

export interface LumaMergeCounts {
  fetched: number;
  added: number;
  changed: number;
  removed: number;
  past: number;
  dropped: number;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** ISO UTC with Z, or null when missing or not a date. */
export function toUtcIso(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** Peel a trailing "(… Campus)" off a Luma event name. */
export function splitTitleCampus(name: string): { title: string; campus: string } {
  const raw = name.trim();
  const match = TITLE_CAMPUS.exec(raw);
  if (!match?.groups) return { title: raw, campus: "" };
  const peeled = match.groups.title.trim();
  return { title: peeled || raw, campus: match.groups.campus.trim() };
}

/** Luma location_type → the search format. Blank means in person. */
export function lumaFormat(locationType: string | null | undefined): LumaEventFormat {
  const raw = (locationType ?? "").trim().toLowerCase();
  if (!raw) return "in_person";
  if (VIRTUAL_TYPES.has(raw)) return "online";
  return VIRTUAL_HINTS.some((hint) => raw.includes(hint)) ? "online" : "in_person";
}

export function lumaPublicUrl(slug: string): string {
  const code = slug.trim().replace(/^\/+/, "");
  return code ? `${LUMA_EVENT_URL_PREFIX}${code}` : "";
}

/** One get-items entry → a row without the fields the merge fills in. */
export function parseLumaEntry(entry: unknown, calendarId: string): LumaEventRow | null {
  const event = asRecord(asRecord(entry)?.event);
  const id = text(event?.api_id);
  const startsAt = toUtcIso(event?.start_at);
  if (!event || !id || !startsAt) return null;
  const { title, campus } = splitTitleCampus(text(event.name) || "Untitled event");
  const slug = text(event.url);
  const locationType = text(event.location_type);
  return {
    id,
    entry_id: text(asRecord(entry)?.api_id) || null,
    calendar_id: calendarId,
    title,
    campus,
    slug,
    url: lumaPublicUrl(slug),
    starts_at: startsAt,
    ends_at: toUtcIso(event.end_at),
    timezone: text(event.timezone) || "UTC",
    location_type: locationType,
    format: lumaFormat(locationType),
    cover_url: text(event.cover_url) || null,
    description: "",
    description_synced_at: null,
    lang: "",
    status: "active",
    removed_at: null,
    first_seen_at: "",
    synced_at: "",
  };
}

function collectText(node: unknown, blocks: string[], line: string[]): void {
  const rec = asRecord(node);
  if (!rec) return;
  if (rec.type === "text" && typeof rec.text === "string") line.push(rec.text);
  if (rec.type === "hard_break") flushLine(blocks, line);
  const children = Array.isArray(rec.content) ? rec.content : [];
  for (const child of children) collectText(child, blocks, line);
  if (BLOCK_NODES.has(String(rec.type))) flushLine(blocks, line);
}

function flushLine(blocks: string[], line: string[]): void {
  const joined = line.join("").trim();
  if (joined) blocks.push(joined);
  line.length = 0;
}

/** Plain text from a Luma `description_mirror` (ProseMirror) document. */
export function mirrorToText(doc: unknown): string {
  const blocks: string[] = [];
  const line: string[] = [];
  collectText(doc, blocks, line);
  flushLine(blocks, line);
  return blocks.join("\n").slice(0, LUMA_DESCRIPTION_MAX);
}

function endMs(row: LumaEventRow): number {
  return Date.parse(row.ends_at ?? row.starts_at);
}

function sameSchedule(a: LumaEventRow, b: LumaEventRow): boolean {
  return a.title === b.title && a.starts_at === b.starts_at && a.ends_at === b.ends_at;
}

function contentChanged(prev: LumaEventRow, next: LumaEventRow): boolean {
  const keys: (keyof LumaEventRow)[] = [
    "title", "campus", "slug", "starts_at", "ends_at", "timezone", "location_type", "cover_url", "status",
  ];
  return keys.some((key) => prev[key] !== next[key]);
}

function upsertFetched(
  prev: LumaEventRow | undefined,
  fresh: LumaEventRow,
  nowIso: string,
): LumaEventRow {
  return {
    ...fresh,
    description: prev?.description ?? "",
    description_synced_at: prev?.description_synced_at ?? null,
    lang: prev?.lang ?? "",
    status: endMs(fresh) < Date.parse(nowIso) ? "past" : "active",
    removed_at: null,
    first_seen_at: prev?.first_seen_at || nowIso,
    synced_at: nowIso,
  };
}

/** First calendar wins when an event is listed twice. */
function upsertAll(
  existing: LumaEventRow[],
  fetched: LumaEventRow[],
  nowIso: string,
  counts: LumaMergeCounts,
): Map<string, LumaEventRow> {
  const byId = new Map(existing.map((row) => [row.id, row]));
  const seen = new Map<string, LumaEventRow>();
  for (const fresh of fetched) {
    if (seen.has(fresh.id)) continue;
    const prev = byId.get(fresh.id);
    const next = upsertFetched(prev, fresh, nowIso);
    if (!prev) counts.added++;
    else if (contentChanged(prev, next)) counts.changed++;
    seen.set(fresh.id, next);
  }
  counts.fetched = seen.size;
  return seen;
}

function ageOut(row: LumaEventRow, now: Date, synced: Set<string>, counts: LumaMergeCounts): LumaEventRow {
  if (row.status === "active" && endMs(row) < now.getTime()) {
    counts.past++;
    return { ...row, status: "past" };
  }
  if (row.status === "active" && synced.has(row.calendar_id)) {
    counts.removed++;
    const nowIso = now.toISOString();
    return { ...row, status: "removed", removed_at: nowIso, synced_at: nowIso };
  }
  return row;
}

function isExpired(row: LumaEventRow, now: Date): boolean {
  if (row.status === "active") return false;
  const since = row.status === "removed" ? Date.parse(row.removed_at ?? "") : endMs(row);
  return !Number.isNaN(since) && now.getTime() - since > LUMA_KEEP_OLD_ROWS_DAYS * DAY_MS;
}

/**
 * Merge one sync into the stored rows. `fetched` is in calendar order, so the
 * first calendar that lists an event keeps it. Rows of calendars not in
 * `opts.calendars` are only aged (past / dropped), never marked removed.
 */
export function mergeLumaEvents(
  existing: LumaEventRow[],
  fetched: LumaEventRow[],
  now: Date,
  opts: { calendars?: string[] } = {},
): { items: LumaEventRow[]; counts: LumaMergeCounts } {
  const counts: LumaMergeCounts = { fetched: 0, added: 0, changed: 0, removed: 0, past: 0, dropped: 0 };
  const seen = upsertAll(existing, fetched, now.toISOString(), counts);
  const synced = new Set(opts.calendars ?? [...new Set(fetched.map((row) => row.calendar_id))]);
  const rest = existing.filter((row) => !seen.has(row.id)).map((row) => ageOut(row, now, synced, counts));
  const all = [...seen.values(), ...rest];
  const kept = all.filter((row) => !isExpired(row, now));
  counts.dropped = all.length - kept.length;
  kept.sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.id.localeCompare(b.id));
  return { items: kept, counts };
}

/** True when an active row should get its description from Luma this run. */
export function needsDescription(row: LumaEventRow, prev: LumaEventRow | undefined, now: Date): boolean {
  if (row.status !== "active") return false;
  if (!prev || !sameSchedule(prev, row)) return true;
  const synced = Date.parse(row.description_synced_at ?? "");
  if (Number.isNaN(synced)) return true;
  return now.getTime() - synced > LUMA_DESCRIPTION_MAX_AGE_DAYS * DAY_MS;
}

/** Calendar ids from LUMA_CALENDAR_API_IDS (comma-separated, cal-… only). */
export function lumaCalendarIds(env: NodeJS.ProcessEnv = process.env): string[] {
  const ids = (env.LUMA_CALENDAR_API_IDS ?? "").split(",").map((id) => id.trim());
  return [...new Set(ids.filter((id) => CALENDAR_ID.test(id)))];
}

/** Next 00:15 America/New_York (before the catalog poll at 00:30). */
export function nextLumaSyncAt(now = new Date()): Date {
  return nextNewYorkTimeAt(0, 15, now);
}

export function msUntilLumaSync(now = new Date()): number {
  return Math.max(0, nextLumaSyncAt(now).getTime() - now.getTime());
}
