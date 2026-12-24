import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import yaml from "js-yaml";
import type { LumaEventRow } from "@shared/luma-events";
import { lumaEventsPaths, readLumaEvents, syncLumaEvents } from "./luma-events-sync";
import { LumaEventsSyncJob } from "./jobs/definitions/luma-events-sync";
import { applyFilters, applyMatchCountSort } from "./query-entries";

vi.mock("./jobs/queue", () => ({ enqueueJob: vi.fn(async () => undefined) }));

const NOW = new Date("2026-12-11T15:00:00Z");
const CEPD = "cal-lDho7CXKCVOxmDE";
const OTHER = "cal-tfuVCh0ocGWHhpr";

type Route = { status?: number; body?: unknown; throws?: boolean };

function lumaEntry(id: string, over: Record<string, unknown> = {}) {
  return {
    api_id: `calev-${id}`,
    event: {
      api_id: id,
      name: `Event ${id} (North Campus)`,
      start_at: "2026-12-20T23:00:00.000Z",
      end_at: "2026-12-21T00:00:00.000Z",
      timezone: "America/New_York",
      location_type: "zoom",
      url: `slug-${id}`,
      ...over,
    },
  };
}

function detail(text: string, locale = "es") {
  return { locale, description_mirror: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } };
}

function fakeFetch(routes: Record<string, Route>) {
  const calls: string[] = [];
  const impl = vi.fn(async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    const route = key ? routes[key] : { status: 404, body: {} };
    if (route.throws) throw new Error("network down");
    return new Response(JSON.stringify(route.body ?? {}), { status: route.status ?? 200 });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

function storedRow(over: Partial<LumaEventRow> = {}): LumaEventRow {
  return {
    id: "evt-1",
    entry_id: "calev-evt-1",
    calendar_id: CEPD,
    title: "Event evt-1",
    campus: "North Campus",
    slug: "slug-evt-1",
    url: "https://luma.com/slug-evt-1",
    starts_at: "2026-12-20T23:00:00.000Z",
    ends_at: "2026-12-21T00:00:00.000Z",
    timezone: "America/New_York",
    location_type: "zoom",
    format: "online",
    cover_url: null,
    description: "Kept text",
    description_synced_at: "2026-12-10T05:15:00.000Z",
    lang: "en",
    status: "active",
    removed_at: null,
    first_seen_at: "2026-12-01T00:00:00.000Z",
    synced_at: "2026-12-10T05:15:00.000Z",
    ...over,
  };
}

let root = "";
const sleep = vi.fn(async () => undefined);

function writeItems(items: LumaEventRow[]) {
  const { dbDir, itemsPath } = lumaEventsPaths(root);
  fs.mkdirSync(dbDir, { recursive: true });
  fs.writeFileSync(itemsPath, JSON.stringify({ items }), "utf8");
}

function run(fetchImpl: typeof fetch, calendars = [CEPD], extra: Record<string, unknown> = {}) {
  return syncLumaEvents({ contentRoot: root, calendars, fetchImpl, now: () => NOW, sleep, reload: false, ...extra });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "luma-sync-"));
  sleep.mockClear();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("syncLumaEvents", () => {
  it("writes items.json and a default config.yml for a first sync (A9: description + lang)", async () => {
    const { impl } = fakeFetch({
      [`calendar_api_id=${CEPD}`]: { body: { entries: [lumaEntry("evt-1")] } },
      "event_api_id=evt-1": { body: detail("Charla en vivo") },
    });
    const report = await run(impl);
    expect(report).toMatchObject({ wrote: true, fetched: 1, added: 1, total: 1 });
    expect(report.descriptions).toMatchObject({ requested: 1, ok: 1, failed: 0 });
    const items = readLumaEvents(root);
    expect(items[0]).toMatchObject({
      id: "evt-1",
      title: "Event evt-1",
      campus: "North Campus",
      description: "Charla en vivo",
      lang: "es",
      description_synced_at: NOW.toISOString(),
      status: "active",
    });
    const config = yaml.load(fs.readFileSync(lumaEventsPaths(root).configPath, "utf8")) as Record<string, unknown>;
    expect(config).toMatchObject({ name: "luma-events", source: { type: "local", local: { filename: "items.json" } } });
  });

  it("does not overwrite an existing config.yml", async () => {
    const { dbDir, configPath } = lumaEventsPaths(root);
    fs.mkdirSync(dbDir, { recursive: true });
    fs.writeFileSync(configPath, "name: luma-events\ncustom: true\n", "utf8");
    const { impl } = fakeFetch({ [`calendar_api_id=${CEPD}`]: { body: { entries: [] } } });
    await run(impl);
    expect(fs.readFileSync(configPath, "utf8")).toContain("custom: true");
  });

  it("A8: a failed list call leaves the file unchanged", async () => {
    writeItems([storedRow()]);
    const before = fs.readFileSync(lumaEventsPaths(root).itemsPath, "utf8");
    for (const route of [{ throws: true }, { status: 500, body: {} }, { body: { nope: 1 } }] as Route[]) {
      const { impl } = fakeFetch({ [`calendar_api_id=${CEPD}`]: route });
      const report = await run(impl);
      expect(report).toMatchObject({ aborted: true, wrote: false });
      expect(fs.readFileSync(lumaEventsPaths(root).itemsPath, "utf8")).toBe(before);
    }
  });

  it("A8: 0 entries while more than 3 future events are active aborts", async () => {
    writeItems(["a", "b", "c", "d"].map((id) => storedRow({ id: `evt-${id}` })));
    const { impl } = fakeFetch({ [`calendar_api_id=${CEPD}`]: { body: { entries: [] } } });
    const report = await run(impl);
    expect(report).toMatchObject({ aborted: true, wrote: false });
    expect(report.abortReason).toMatch(/0 events/);
  });

  it("A8: 0 entries with 3 or fewer active events is accepted (they become removed)", async () => {
    writeItems([storedRow()]);
    const { impl } = fakeFetch({ [`calendar_api_id=${CEPD}`]: { body: { entries: [] } } });
    const report = await run(impl);
    expect(report).toMatchObject({ wrote: true, removed: 1 });
    expect(readLumaEvents(root)[0].status).toBe("removed");
  });

  it("A12: unchanged events with a fresh description make no detail call", async () => {
    writeItems([storedRow()]);
    const { impl, calls } = fakeFetch({ [`calendar_api_id=${CEPD}`]: { body: { entries: [lumaEntry("evt-1")] } } });
    const report = await run(impl);
    expect(calls.some((u) => u.includes("event/get"))).toBe(false);
    expect(report.descriptions.requested).toBe(0);
    expect(readLumaEvents(root)[0].description).toBe("Kept text");
  });

  it("A11: a failing detail call keeps the previous description and the sync goes on", async () => {
    writeItems([storedRow({ description_synced_at: "2026-11-01T00:00:00.000Z" })]);
    const { impl } = fakeFetch({
      [`calendar_api_id=${CEPD}`]: { body: { entries: [lumaEntry("evt-1"), lumaEntry("evt-2")] } },
      "event_api_id=evt-1": { status: 500, body: {} },
      "event_api_id=evt-2": { body: detail("Nuevo") },
    });
    const report = await run(impl);
    expect(report).toMatchObject({ wrote: true });
    expect(report.descriptions).toMatchObject({ requested: 2, ok: 1, failed: 1 });
    const byId = Object.fromEntries(readLumaEvents(root).map((r) => [r.id, r]));
    expect(byId["evt-1"]).toMatchObject({ description: "Kept text", description_synced_at: "2026-11-01T00:00:00.000Z" });
    expect(byId["evt-2"].description).toBe("Nuevo");
  });

  it("A10: at most 60 detail calls per run, with a pause between calls", async () => {
    const entries = Array.from({ length: 65 }, (_, i) => lumaEntry(`evt-${i}`));
    const { impl, calls } = fakeFetch({
      [`calendar_api_id=${CEPD}`]: { body: { entries } },
      "event_api_id=": { body: detail("d") },
    });
    const report = await run(impl);
    expect(calls.filter((u) => u.includes("event/get"))).toHaveLength(60);
    expect(report.descriptions.requested).toBe(60);
    expect(report.descriptions.deferred).toBe(5);
    expect(sleep).toHaveBeenCalledTimes(59);
    expect(sleep).toHaveBeenCalledWith(500);
  });

  it("syncs two calendars and keeps one row per event", async () => {
    const { impl } = fakeFetch({
      [`calendar_api_id=${CEPD}`]: { body: { entries: [lumaEntry("evt-1")] } },
      [`calendar_api_id=${OTHER}`]: { body: { entries: [lumaEntry("evt-1"), lumaEntry("evt-9")] } },
      "event_api_id=": { body: detail("x") },
    });
    const report = await run(impl, [CEPD, OTHER]);
    expect(report.total).toBe(2);
    const rows = readLumaEvents(root);
    expect(rows.find((r) => r.id === "evt-1")?.calendar_id).toBe(CEPD);
    expect(rows.find((r) => r.id === "evt-9")?.calendar_id).toBe(OTHER);
  });

  it("A13: no calendars configured → skipped, nothing fetched", async () => {
    const { impl, calls } = fakeFetch({});
    const report = await syncLumaEvents({ contentRoot: root, env: {}, fetchImpl: impl, now: () => NOW, sleep, reload: false });
    expect(report).toMatchObject({ skipped: true, wrote: false });
    expect(calls).toHaveLength(0);
  });
});

describe("A14: listings filter + sort over luma-events rows", () => {
  it("returns only active rows ordered by starts_at", () => {
    const rows = [
      storedRow({ id: "evt-late", starts_at: "2026-12-30T10:00:00.000Z" }),
      storedRow({ id: "evt-gone", status: "removed" }),
      storedRow({ id: "evt-old", status: "past" }),
      storedRow({ id: "evt-soon", starts_at: "2026-12-14T10:00:00.000Z" }),
    ] as unknown as Record<string, unknown>[];
    const filters = [{ field: "status", value: "active" }];
    const out = applyMatchCountSort(applyFilters(rows, filters), filters, "starts_at");
    expect(out.map((r) => r.id)).toEqual(["evt-soon", "evt-late"]);
  });
});

describe("LumaEventsSyncJob", () => {
  it("skips when LUMA_CALENDAR_API_IDS is not set", async () => {
    const prev = process.env.LUMA_CALENDAR_API_IDS;
    delete process.env.LUMA_CALENDAR_API_IDS;
    try {
      const job = new LumaEventsSyncJob();
      const result = await job.run();
      expect(result).toMatchObject({ ok: true, skipped: true });
    } finally {
      if (prev !== undefined) process.env.LUMA_CALENDAR_API_IDS = prev;
    }
  });
});
