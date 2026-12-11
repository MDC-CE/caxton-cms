# SPEC-LUMA-1: luma-events database (v1.0, frozen 2026-12-11)

Source plan: playground `internal/luma-caxton-plan.md` (sections 3 and 7). Owner decisions: Gabe, 2026-12-11.

## 1. Responsibility
Keep a Caxton database `luma-events` (site `site_learning-mdc-edu`) with the CE events of the configured public Luma calendars, refreshed once a day.
It does NOT: render a calendar, call Luma during a page or search request, touch the playground table, or use a Luma API key.

## 2. Contracts
- Env `LUMA_CALENDAR_API_IDS`: comma-separated `cal-…` ids. Empty → the job is skipped and logs a warning.
- Luma list: `GET https://api.lu.ma/calendar/get-items?calendar_api_id=<id>` → `{ entries: [{ api_id, event: { api_id, name, start_at, end_at, timezone, location_type, url, cover_url } }] }`.
- Luma detail: `GET https://api.lu.ma/event/get?event_api_id=<evt>` → `{ description_mirror: ProseMirror doc, locale?: string }`.
- Storage: `<contentRoot>/db/luma-events/items.json` (`{ "items": LumaEventRow[] }`) and `config.yml` (written only when missing).

```ts
type LumaEventStatus = "active" | "removed" | "past";
interface LumaEventRow {
  id: string;               // evt-…, unique
  entry_id: string | null;
  calendar_id: string;
  title: string;            // without trailing "(… Campus)"
  campus: string;
  slug: string;
  url: string;              // https://luma.com/<slug> or ""
  starts_at: string;        // ISO UTC, ends with Z
  ends_at: string | null;
  timezone: string;         // default "UTC"
  location_type: string;
  format: "online" | "in_person";
  cover_url: string | null;
  description: string;      // plain text, max 4000 chars
  description_synced_at: string | null;
  lang: string;             // Luma locale or ""
  status: LumaEventStatus;
  removed_at: string | null;
  first_seen_at: string;
  synced_at: string;
}
```

## 3. Invariants
1. `id` is unique in the file. An event present in two calendars appears once (the first configured calendar wins `calendar_id`).
2. `format` is only `online` or `in_person`. Blank `location_type` → `in_person`; zoom/virtual/online/meet/teams/webinar/stream (or a value containing virtual/zoom/online/webinar) → `online`.
3. A failed or suspicious fetch never changes the file.
4. Rows are never deleted on the day they disappear: they become `removed`.
5. Rows that are `past` or `removed` for more than 90 days are dropped.
6. `description` length ≤ 4000.

## 4. Ports
`fetchImpl: typeof fetch`, `now: () => Date`, `sleep: (ms) => Promise<void>`, file system via the content root. Unit tests use fakes; no network.

## 5. Quality budget
Functions < 20 lines where practical, complexity ≤ 6, no `console.log`, no new dependencies.

## 6. Acceptance (Gherkin)
- **A1 parse:** Given a Luma entry with name "Info Session (Kendall Campus)", start "…Z" and location "zoom", When parsed, Then title "Info Session", campus "Kendall Campus", format "online", url "https://luma.com/<slug>", starts_at ISO UTC.
- **A2 skip:** Given an entry without `event.api_id` or without a valid `start_at`, When parsed, Then it is skipped.
- **A3 upsert:** Given a stored event and a fetched event with the same id and a new date, When merged, Then starts_at is updated, first_seen_at is kept and status is active.
- **A4 removed:** Given a stored active future event that is not fetched, When merged, Then status removed and removed_at = now.
- **A5 back:** Given a removed event fetched again, When merged, Then status active and removed_at null.
- **A6 past:** Given a stored event whose ends_at (or starts_at when no end) is before now, When merged, Then status past.
- **A7 prune:** Given a past or removed event whose end/removed_at is more than 90 days ago, When merged, Then it is dropped.
- **A8 guard:** Given the fetch for a calendar fails, or returns 0 entries while the file has more than 3 active future events of that calendar, When the sync runs, Then the file is unchanged and the report says aborted.
- **A9 description:** Given a new or changed active event, When the sync runs, Then `event/get` is called and description is the plain text of `description_mirror` (paragraphs and headings joined by new lines) and lang = locale.
- **A10 description budget:** Given more than 60 events need a description, When the sync runs, Then at most 60 detail calls are made, with a pause between calls; the rest keep their previous description.
- **A11 description failure:** Given `event/get` fails for one event, When the sync runs, Then the event is saved with its previous description and the sync continues.
- **A12 fresh description:** Given an unchanged event with a description synced less than 7 days ago, When the sync runs, Then no detail call is made for it.
- **A13 env:** Given `LUMA_CALENDAR_API_IDS` is empty, When the job runs, Then nothing is fetched and the report says skipped.
- **A14 listing:** Given items.json with active, removed and past rows, When `/api/listings/search` logic runs with filter status=active and sort starts_at, Then only active rows come back in date order.
- **A15 schedule:** Given a time in New York, When the next run is computed, Then it is the next 00:15 America/New_York.

## 7. Errors
Network/HTTP/JSON errors on the list call → abort that sync without writing (A8). Detail errors → logged per event, not fatal (A11). Missing learning site → YAML written, reload skipped with a reason.

## 8. QA plan
Property-style checks on parse (random location types always give a valid format). Merge idempotence: merging the same fetch twice gives the same rows. Full vitest suite for regressions.
