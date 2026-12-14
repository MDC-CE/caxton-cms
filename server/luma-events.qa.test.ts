/** QA (independent of the builder tests): edge and adversarial cases for LUMA-1. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { mergeLumaEvents, needsDescription, parseLumaEntry, type LumaEventRow } from "@shared/luma-events";
import { lumaEventsPaths, readLumaEvents, syncLumaEvents } from "./luma-events-sync";

vi.mock("./jobs/queue", () => ({ enqueueJob: vi.fn(async () => undefined) }));

const NOW = new Date("2026-12-11T15:00:00Z");
const A = "cal-AAAA1111";
const B = "cal-BBBB2222";

function entry(id: string, name = `Event ${id}`) {
  return { api_id: `e-${id}`, event: { api_id: id, name, start_at: "2026-12-20T23:00:00Z", url: `s-${id}`, location_type: "offline" } };
}

function fetchFrom(map: Record<string, { status?: number; body?: unknown }>) {
  return (async (input: string | URL) => {
    const url = String(input);
    const key = Object.keys(map).find((k) => url.includes(k));
    const r = key ? map[key] : { status: 404 };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
}

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "luma-qa-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const opts = (fetchImpl: typeof fetch, calendars = [A]) => ({
  contentRoot: root, calendars, fetchImpl, now: () => NOW, sleep: async () => undefined, reload: false,
});

describe("QA LUMA-1", () => {
  it("one calendar failing aborts the whole run even if the other worked", async () => {
    const report = await syncLumaEvents(opts(fetchFrom({
      [`calendar_api_id=${A}`]: { body: { entries: [entry("evt-1")] } },
      [`calendar_api_id=${B}`]: { status: 503 },
    }), [A, B]));
    expect(report).toMatchObject({ aborted: true, wrote: false });
    expect(fs.existsSync(lumaEventsPaths(root).itemsPath)).toBe(false);
  });

  it("Unicode titles and Spanish campus names survive parse and write", async () => {
    await syncLumaEvents(opts(fetchFrom({
      [`calendar_api_id=${A}`]: { body: { entries: [entry("evt-ñ", "Sesión informativa — impuestos (Kendall Campus)")] } },
      "event/get": { body: { locale: "es", description_mirror: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "¡Únete! 🎓" }] }] } } },
    })));
    const [row] = readLumaEvents(root);
    expect(row).toMatchObject({ title: "Sesión informativa — impuestos", campus: "Kendall Campus", description: "¡Únete! 🎓", format: "in_person" });
  });

  it("entries that are not objects are ignored instead of crashing", async () => {
    const report = await syncLumaEvents(opts(fetchFrom({
      [`calendar_api_id=${A}`]: { body: { entries: [null, 5, "x", { event: [] }, entry("evt-ok")] } },
      "event/get": { body: {} },
    })));
    expect(report).toMatchObject({ wrote: true, total: 1 });
  });

  it("a detail answer without description keeps an empty description but marks it synced", async () => {
    await syncLumaEvents(opts(fetchFrom({
      [`calendar_api_id=${A}`]: { body: { entries: [entry("evt-1")] } },
      "event/get": { body: { locale: 7 } },
    })));
    const [row] = readLumaEvents(root);
    expect(row).toMatchObject({ description: "", lang: "", description_synced_at: NOW.toISOString() });
  });

  it("no .tmp file is left behind after writing", async () => {
    await syncLumaEvents(opts(fetchFrom({ [`calendar_api_id=${A}`]: { body: { entries: [] } } })));
    const files = fs.readdirSync(lumaEventsPaths(root).dbDir);
    expect(files.sort()).toEqual(["config.yml", "items.json"]);
  });

  it("a corrupt items.json stops the run without overwriting it", async () => {
    const { dbDir, itemsPath } = lumaEventsPaths(root);
    fs.mkdirSync(dbDir, { recursive: true });
    fs.writeFileSync(itemsPath, "{not json", "utf8");
    await expect(syncLumaEvents(opts(fetchFrom({ [`calendar_api_id=${A}`]: { body: { entries: [] } } })))).rejects.toThrow();
    expect(fs.readFileSync(itemsPath, "utf8")).toBe("{not json");
  });

  it("an event Luma still lists after it ended is stored as past and needs no description", () => {
    const fresh = parseLumaEntry({ event: { api_id: "evt-p", name: "Old", start_at: "2026-12-01T10:00:00Z" } }, A)!;
    const { items } = mergeLumaEvents([], [fresh], NOW);
    expect(items[0].status).toBe("past");
    expect(needsDescription(items[0] as LumaEventRow, undefined, NOW)).toBe(false);
  });
});
