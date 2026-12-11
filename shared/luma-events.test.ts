import { describe, expect, it } from "vitest";
import {
  LUMA_DESCRIPTION_MAX,
  lumaCalendarIds,
  lumaFormat,
  mergeLumaEvents,
  mirrorToText,
  needsDescription,
  nextLumaSyncAt,
  parseLumaEntry,
  splitTitleCampus,
  type LumaEventRow,
} from "./luma-events";

const NOW = new Date("2026-12-11T15:00:00Z");
const CAL = "cal-lDho7CXKCVOxmDE";

function entry(over: Record<string, unknown> = {}, eventOver: Record<string, unknown> = {}) {
  return {
    api_id: "calev-1",
    event: {
      api_id: "evt-1",
      name: "Info Session (Kendall Campus)",
      start_at: "2026-12-20T23:00:00.000Z",
      end_at: "2026-12-21T00:00:00.000Z",
      timezone: "America/New_York",
      location_type: "zoom",
      url: "info-1",
      cover_url: "https://images.lumacdn.com/x.png",
      ...eventOver,
    },
    ...over,
  };
}

function row(over: Partial<LumaEventRow> = {}): LumaEventRow {
  return {
    id: "evt-1",
    entry_id: "calev-1",
    calendar_id: CAL,
    title: "Info Session",
    campus: "Kendall Campus",
    slug: "info-1",
    url: "https://luma.com/info-1",
    starts_at: "2026-12-20T23:00:00.000Z",
    ends_at: "2026-12-21T00:00:00.000Z",
    timezone: "America/New_York",
    location_type: "zoom",
    format: "online",
    cover_url: null,
    description: "",
    description_synced_at: null,
    lang: "",
    status: "active",
    removed_at: null,
    first_seen_at: "2026-12-01T00:00:00.000Z",
    synced_at: "2026-12-10T05:15:00.000Z",
    ...over,
  };
}

describe("parseLumaEntry (A1, A2)", () => {
  it("A1: splits campus, maps format and builds the public url", () => {
    const parsed = parseLumaEntry(entry(), CAL);
    expect(parsed).toMatchObject({
      id: "evt-1",
      entry_id: "calev-1",
      calendar_id: CAL,
      title: "Info Session",
      campus: "Kendall Campus",
      slug: "info-1",
      url: "https://luma.com/info-1",
      starts_at: "2026-12-20T23:00:00.000Z",
      ends_at: "2026-12-21T00:00:00.000Z",
      timezone: "America/New_York",
      location_type: "zoom",
      format: "online",
      cover_url: "https://images.lumacdn.com/x.png",
    });
  });

  it("A2: skips entries without event id or valid start", () => {
    expect(parseLumaEntry(entry({}, { api_id: "" }), CAL)).toBeNull();
    expect(parseLumaEntry(entry({}, { start_at: "not a date" }), CAL)).toBeNull();
    expect(parseLumaEntry(entry({}, { start_at: undefined }), CAL)).toBeNull();
    expect(parseLumaEntry({ api_id: "x" }, CAL)).toBeNull();
    expect(parseLumaEntry(null, CAL)).toBeNull();
  });

  it("defaults: Untitled event, UTC timezone, no end, empty url, null cover", () => {
    const parsed = parseLumaEntry(
      entry({ api_id: undefined }, { name: "  ", timezone: "", end_at: null, url: "", cover_url: 5 }),
      CAL,
    );
    expect(parsed).toMatchObject({
      title: "Untitled event",
      campus: "",
      timezone: "UTC",
      ends_at: null,
      url: "",
      cover_url: null,
      entry_id: null,
    });
  });

  it("normalizes offsets to UTC with Z", () => {
    const parsed = parseLumaEntry(entry({}, { start_at: "2026-12-20T18:00:00-05:00" }), CAL);
    expect(parsed?.starts_at).toBe("2026-12-20T23:00:00.000Z");
  });
});

describe("splitTitleCampus", () => {
  it("only peels a trailing parenthesis that names a campus", () => {
    expect(splitTitleCampus("Open House (North Campus)")).toEqual({ title: "Open House", campus: "North Campus" });
    expect(splitTitleCampus("Workshop (online)")).toEqual({ title: "Workshop (online)", campus: "" });
    expect(splitTitleCampus("(Wolfson Campus)")).toEqual({ title: "(Wolfson Campus)", campus: "Wolfson Campus" });
  });
});

describe("lumaFormat (invariant 2)", () => {
  it("maps known virtual types to online and the rest to in_person", () => {
    for (const t of ["zoom", "Virtual", "online", "meet", "teams", "webinar", "stream", "google-zoom-link", "online_event"]) {
      expect(lumaFormat(t)).toBe("online");
    }
    for (const t of ["", undefined, null, "offline", "address", "in-person"]) {
      expect(lumaFormat(t as string)).toBe("in_person");
    }
  });

  it("property: any input gives a valid format", () => {
    const samples = ["", "x", "ZOOM ", "🎉", "a".repeat(500), "virtual-ish", "0", "null"];
    for (const s of samples) expect(["online", "in_person"]).toContain(lumaFormat(s));
  });
});

describe("mirrorToText (A9)", () => {
  it("joins headings and paragraphs with new lines and keeps inline text together", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "¿Listo?" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Join us " },
            { type: "text", text: "live", marks: [{ type: "bold" }] },
            { type: "hard_break" },
            { type: "text", text: "online." },
          ],
        },
        { type: "bullet_list", content: [{ type: "list_item", content: [{ type: "paragraph", content: [{ type: "text", text: "Q&A" }] }] }] },
      ],
    };
    expect(mirrorToText(doc)).toBe("¿Listo?\nJoin us live\nonline.\nQ&A");
  });

  it("is empty for missing or broken docs and caps the length", () => {
    expect(mirrorToText(null)).toBe("");
    expect(mirrorToText("text")).toBe("");
    expect(mirrorToText({ type: "doc" })).toBe("");
    const long = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "a".repeat(5000) }] }] };
    expect(mirrorToText(long)).toHaveLength(LUMA_DESCRIPTION_MAX);
  });
});

describe("mergeLumaEvents (A3–A7)", () => {
  const fresh = (over: Partial<LumaEventRow> = {}) => ({ ...row(), ...over });

  it("A3: updates date, keeps first_seen_at and description", () => {
    const existing = [row({ description: "Old text", description_synced_at: "2026-12-09T00:00:00.000Z" })];
    const fetched = [fresh({ starts_at: "2026-12-22T23:00:00.000Z", ends_at: null })];
    const { items, counts } = mergeLumaEvents(existing, fetched, NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      starts_at: "2026-12-22T23:00:00.000Z",
      first_seen_at: "2026-12-01T00:00:00.000Z",
      description: "Old text",
      status: "active",
      synced_at: NOW.toISOString(),
    });
    expect(counts).toMatchObject({ fetched: 1, added: 0, changed: 1 });
  });

  it("new events get first_seen_at = now and count as added", () => {
    const { items, counts } = mergeLumaEvents([], [fresh({ id: "evt-new" })], NOW);
    expect(items[0].first_seen_at).toBe(NOW.toISOString());
    expect(counts.added).toBe(1);
  });

  it("A4: a future active event that is no longer fetched becomes removed", () => {
    const { items, counts } = mergeLumaEvents([row()], [], NOW, { calendars: [CAL] });
    expect(items[0]).toMatchObject({ status: "removed", removed_at: NOW.toISOString() });
    expect(counts.removed).toBe(1);
  });

  it("A4: events of calendars that were not synced are left alone", () => {
    const other = row({ id: "evt-2", calendar_id: "cal-other" });
    const { items } = mergeLumaEvents([other], [], NOW, { calendars: [CAL] });
    expect(items[0].status).toBe("active");
  });

  it("A5: a removed event that comes back is active again", () => {
    const existing = [row({ status: "removed", removed_at: "2026-12-05T00:00:00.000Z" })];
    const { items } = mergeLumaEvents(existing, [fresh()], NOW);
    expect(items[0]).toMatchObject({ status: "active", removed_at: null });
  });

  it("A6: events that ended become past (uses start when there is no end)", () => {
    const ended = row({ id: "evt-a", starts_at: "2026-12-10T10:00:00.000Z", ends_at: "2026-12-10T11:00:00.000Z" });
    const noEnd = row({ id: "evt-b", starts_at: "2026-12-11T14:00:00.000Z", ends_at: null });
    const { items, counts } = mergeLumaEvents([ended, noEnd], [], NOW, { calendars: [CAL] });
    expect(items.map((r) => r.status)).toEqual(["past", "past"]);
    expect(counts.past).toBe(2);
  });

  it("A7: past or removed rows older than 90 days are dropped", () => {
    const oldPast = row({ id: "evt-old", status: "past", starts_at: "2026-08-01T10:00:00.000Z", ends_at: "2026-08-01T11:00:00.000Z" });
    const oldRemoved = row({ id: "evt-gone", status: "removed", removed_at: "2026-09-01T00:00:00.000Z" });
    const recentPast = row({ id: "evt-recent", status: "past", starts_at: "2026-11-30T10:00:00.000Z", ends_at: "2026-11-30T11:00:00.000Z" });
    const { items, counts } = mergeLumaEvents([oldPast, oldRemoved, recentPast], [], NOW, { calendars: [CAL] });
    expect(items.map((r) => r.id)).toEqual(["evt-recent"]);
    expect(counts.dropped).toBe(2);
  });

  it("invariant 1: duplicates across calendars appear once; first calendar wins", () => {
    const a = fresh({ calendar_id: CAL });
    const b = fresh({ calendar_id: "cal-tfuVCh0ocGWHhpr" });
    const { items } = mergeLumaEvents([], [a, b], NOW);
    expect(items).toHaveLength(1);
    expect(items[0].calendar_id).toBe(CAL);
  });

  it("is idempotent and sorts by starts_at", () => {
    const later = fresh({ id: "evt-later", starts_at: "2026-12-30T10:00:00.000Z" });
    const sooner = fresh({ id: "evt-sooner", starts_at: "2026-12-15T10:00:00.000Z" });
    const once = mergeLumaEvents([], [later, sooner], NOW).items;
    const twice = mergeLumaEvents(once, [later, sooner], NOW).items;
    expect(twice).toEqual(once);
    expect(once.map((r) => r.id)).toEqual(["evt-sooner", "evt-later"]);
  });
});

describe("needsDescription (A12)", () => {
  it("is true for new, changed or stale rows and false for fresh unchanged rows", () => {
    const freshRow = row({ description_synced_at: "2026-12-09T00:00:00.000Z" });
    expect(needsDescription(freshRow, freshRow, NOW)).toBe(false);
    expect(needsDescription(freshRow, undefined, NOW)).toBe(true);
    expect(needsDescription(row({ title: "Renamed", description_synced_at: "2026-12-09T00:00:00.000Z" }), freshRow, NOW)).toBe(true);
    expect(needsDescription(row({ starts_at: "2026-12-25T00:00:00.000Z", description_synced_at: "2026-12-09T00:00:00.000Z" }), freshRow, NOW)).toBe(true);
    const stale = row({ description_synced_at: "2026-12-01T00:00:00.000Z" });
    expect(needsDescription(stale, stale, NOW)).toBe(true);
    const never = row({ description_synced_at: null });
    expect(needsDescription(never, never, NOW)).toBe(true);
    expect(needsDescription(row({ status: "removed" }), row(), NOW)).toBe(false);
  });
});

describe("lumaCalendarIds (A13)", () => {
  it("reads comma-separated ids, trims and drops junk and duplicates", () => {
    expect(lumaCalendarIds({ LUMA_CALENDAR_API_IDS: " cal-A1 , cal-B2,,cal-A1, bad id " })).toEqual(["cal-A1", "cal-B2"]);
    expect(lumaCalendarIds({})).toEqual([]);
  });
});

describe("nextLumaSyncAt (A15)", () => {
  it("is the next 00:15 New York time", () => {
    expect(nextLumaSyncAt(new Date("2026-12-11T15:00:00Z")).toISOString()).toBe("2026-12-12T05:15:00.000Z");
    expect(nextLumaSyncAt(new Date("2026-12-12T05:00:00Z")).toISOString()).toBe("2026-12-12T05:15:00.000Z");
    expect(nextLumaSyncAt(new Date("2026-07-01T03:00:00Z")).toISOString()).toBe("2026-07-01T04:15:00.000Z");
  });
});
