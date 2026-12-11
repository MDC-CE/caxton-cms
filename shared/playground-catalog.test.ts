import { describe, expect, it, vi } from "vitest";
import {
  catalogDetailUrl,
  catalogListUrl,
  catalogSearchUrl,
  fetchAllCatalog,
  fetchCatalogDetail,
  fetchCatalogSearch,
  msUntilCatalogPoll,
  nextCatalogPollAt,
  offeringsFromCatalog,
  playgroundCatalogBaseUrl,
  toChunkDocuments,
  toDescriptionDocuments,
  toSearchDocuments,
  descriptionEmbeddingText,
  descriptionSkipReason,
  DESCRIPTION_VECTOR_FIELDS,
  type CatalogItem,
} from "./playground-catalog";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe("playground catalog client", () => {
  it("defaults the catalog host to the deployed playground", () => {
    expect(playgroundCatalogBaseUrl({})).toBe("https://mdc-playground.herokuapp.com");
  });

  it("builds list and detail URLs", () => {
    expect(catalogListUrl("http://127.0.0.1:3000", { lang: "es", offset: 0, limit: 100 })).toBe(
      "http://127.0.0.1:3000/api/v2/destiny/catalog?offset=0&limit=100&lang=es",
    );
    expect(catalogDetailUrl("http://127.0.0.1:3000/", "content_piece", "CM000061", "en")).toBe(
      "http://127.0.0.1:3000/api/v2/destiny/catalog/content_piece/CM000061?lang=en",
    );
    expect(catalogDetailUrl("http://127.0.0.1:3000", "course", "20001023")).toBe(
      "http://127.0.0.1:3000/api/v2/destiny/catalog/course/20001023",
    );
  });

  it("pages the list and keeps courses and content pieces", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push(url);
      expect(init?.headers?.Authorization).toBe("Bearer test-token");
      const parsed = new URL(url);
      const offset = Number(parsed.searchParams.get("offset"));
      if (offset === 0) {
        return jsonResponse({
          count: 2,
          next: "http://127.0.0.1:3000/api/v2/destiny/catalog?offset=100",
          results: Array.from({ length: 100 }, (_, index) => ({
            kind: "course",
            destiny_code: String(1000 + index),
            title: `Course ${index}`,
            is_active: true,
            sections: [],
            description: "course text",
            description_source: "database",
          })),
        });
      }
      return jsonResponse({
        count: 2,
        next: null,
        results: [{
          kind: "content_piece",
          destiny_code: "CM000061",
          title: "ESOL",
          is_active: true,
          sections: [],
          description: "The ESOL program at MDC prepares non-native English speakers.",
          description_source: "landing_yaml",
          landing_slug: "esol",
        }],
      });
    });

    const items = await fetchAllCatalog("http://127.0.0.1:3000", "test-token", ["en"], fetchImpl as never);
    expect(calls).toHaveLength(2);
    expect(items.filter((item) => item.kind === "course")).toHaveLength(100);
    const esol = items.find((item) => item.destiny_code === "CM000061");
    expect(esol?.kind).toBe("content_piece");
    expect(esol?.lang).toBe("en");
  });

  it("searches courses and content pieces without dropping kind", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      expect(init?.headers?.Authorization).toBe("Bearer test-token");
      expect(url).toBe(
        catalogSearchUrl("https://mdc-playground.herokuapp.com", { q: "esol", limit: 20 }),
      );
      expect(catalogSearchUrl("https://mdc-playground.herokuapp.com", {
        q: "esol",
        kind: "content_piece",
        offset: 0,
        limit: 20,
        lang: "es",
      })).toBe(
        "https://mdc-playground.herokuapp.com/api/v2/destiny/catalog/search?q=esol&kind=content_piece&offset=0&limit=20&lang=es",
      );
      expect(new URL(url).searchParams.has("kind")).toBe(false);
      return jsonResponse({
        count: 1,
        q: "esol",
        results: [{
          kind: "content_piece",
          destiny_code: "CM000061",
          title: "ESOL",
          description: "ESOL landing",
          score: 8,
          matched_fields: ["title", "description"],
        }],
      });
    });
    const page = await fetchCatalogSearch(
      "https://mdc-playground.herokuapp.com",
      "test-token",
      { q: "esol", limit: 20 },
      fetchImpl as never,
    );
    expect(page.results).toHaveLength(1);
    expect(page.results[0]?.kind).toBe("content_piece");
    expect(page.results[0]?.score).toBe(8);
    const docs = toSearchDocuments(page.results);
    expect(docs[0]?.kind).toBe("content_piece");
  });

  it("loads one content piece from the detail endpoint", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("/api/v2/destiny/catalog/content_piece/CM000061");
      return jsonResponse({
        kind: "content_piece",
        destiny_code: "CM000061",
        title: "ESOL",
        description: "ESOL landing",
        description_source: "landing_yaml",
        sections: [],
      });
    });
    const item = await fetchCatalogDetail(
      "http://127.0.0.1:3000",
      "test-token",
      "content_piece",
      "CM000061",
      "ht",
      fetchImpl as never,
    );
    expect(item.lang).toBe("ht");
    expect(item.title).toBe("ESOL");
  });

  it("indexes content pieces beside courses and does not turn them into date rows", () => {
    const items: CatalogItem[] = [
      {
        kind: "course",
        destiny_code: "20001023",
        title: "Photoshop",
        lang: "en",
        is_active: true,
        program_area_name: "Business",
        description: "Photo editing",
        sections: [{
          start_date: "2026-11-02",
          end_date: "2026-12-01",
          campus: "Hialeah Campus",
          is_available: true,
          contact_hours: 24,
          delivery_options: "Live",
        }],
      },
      {
        kind: "content_piece",
        destiny_code: "CM000061",
        title: "ESOL",
        lang: "en",
        is_active: true,
        description: "The ESOL program at MDC prepares non-native English speakers.",
        description_source: "landing_yaml",
        landing_slug: "esol",
        sections: [],
      },
    ];
    const docs = toSearchDocuments(items);
    expect(docs.map((doc) => doc.kind)).toEqual(["course", "content_piece"]);
    expect(docs[1]).toMatchObject({ slug: "en:content_piece:CM000061", title: "ESOL" });
    const offerings = offeringsFromCatalog(items, "2026-10-28");
    expect(offerings).toHaveLength(1);
    expect(offerings[0].course_title).toBe("Photoshop");
    expect(offerings[0].campus).toBe("Hialeah");
    expect(offerings[0].course_url).toContain("courseId=20001023");
  });

  it("embeds title, program area, stream and description and keeps one English row per destiny code", () => {
    const items: CatalogItem[] = [
      {
        kind: "course",
        destiny_code: "1170129",
        title: "Practical Nursing",
        lang: "en",
        program_area_name: "Health",
        program_stream_name: "Nursing",
        description: "Patient care and the Florida exam.",
        sections: [{ campus: "Wolfson", days: "Monday", start_date: "2026-11-02" }],
      },
      {
        kind: "course",
        destiny_code: "1170129",
        title: "Practical Nursing copy",
        lang: "en",
        description: "A second English row for the same code.",
        sections: [],
      },
      {
        kind: "content_piece",
        destiny_code: "CM000080",
        title: "A blog post",
        lang: "en",
        description: "   ",
        sections: [],
      },
    ];
    const docs = toDescriptionDocuments(items);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      slug: "en:course:1170129",
      locale: "en",
      title: "Practical Nursing",
      program_area_name: "Health",
      program_stream_name: "Nursing",
    });
    expect(descriptionEmbeddingText(docs[0])).toBe(
      "Practical Nursing Health Nursing Patient care and the Florida exam.",
    );
    expect(descriptionEmbeddingText(docs[0])).not.toContain("1170129");
    expect(descriptionEmbeddingText(docs[0])).not.toContain("Wolfson");
    expect(descriptionEmbeddingText(docs[0])).not.toContain("Monday");
  });

  it("joins the embedded fields in order and skips empty ones", () => {
    expect([...DESCRIPTION_VECTOR_FIELDS]).toEqual(["title", "program_area_name", "program_stream_name", "description"]);
    expect(descriptionEmbeddingText({ title: "  AI Clinics  ", program_area_name: "", description: "Become an AI Pro." }))
      .toBe("AI Clinics Become an AI Pro.");
    expect(descriptionEmbeddingText({ description: "Only a description." })).toBe("Only a description.");
  });

  it("indexes English rows only", () => {
    const base = { kind: "course" as const, destiny_code: "25060014", title: "Corporate Income Tax Preparation", description: "Master corporate tax preparation." };
    const docs = toDescriptionDocuments([
      { ...base, lang: "es" },
      { ...base, lang: "ht" },
      { ...base, lang: "en" },
    ]);
    expect(docs.map((doc) => doc.slug)).toEqual(["en:course:25060014"]);
    expect(descriptionSkipReason({ ...base, lang: "es" })).toBe("not_english");
    expect(descriptionSkipReason({ ...base, lang: "ht" })).toBe("not_english");
    expect(descriptionSkipReason({ ...base, lang: "en" })).toBeNull();
  });

  it("leaves inactive rows out", () => {
    const row: CatalogItem = { kind: "course", destiny_code: "1159795", title: "Camp", lang: "en", description: "Fun.", is_active: false };
    expect(descriptionSkipReason(row)).toBe("inactive");
    expect(toDescriptionDocuments([row])).toEqual([]);
    expect(descriptionSkipReason({ ...row, is_active: null })).toBeNull();
  });

  it("leaves placeholder rows out", () => {
    const row = (title: string, description: string): CatalogItem => ({
      kind: "content_piece", destiny_code: `CM${title.length}${description.length}`, title, lang: "en", description, landing_slug: "x",
    });
    expect(descriptionSkipReason(row("TESTING SORT", "Lorem ipsum dolor sit amet consectetur."))).toBe("placeholder_description");
    expect(descriptionSkipReason(row("TESTING NODE 24", "Real looking text."))).toBe("placeholder_title");
    expect(descriptionSkipReason(row("Title not found", "Description not found"))).toBe("placeholder_description");
    expect(descriptionSkipReason(row("Title not found", "Some text."))).toBe("placeholder_title");
    expect(descriptionSkipReason(row("Validation error", "Some text."))).toBe("placeholder_title");
    // A real course whose title starts with "Testing" in normal case stays.
    expect(descriptionSkipReason(row("Testing and Inspection Basics", "Learn to inspect welds."))).toBeNull();
    expect(descriptionSkipReason(row("Lorem Ipsum Typography", "A class on fonts."))).toBeNull();
  });

  it("indexes one copy of a repeated content piece text without its own landing page", () => {
    const ged = "Toma el control de tu futuro con el programa de preparación GED de MDC.";
    const docs = toDescriptionDocuments([
      { kind: "content_piece", destiny_code: "CM962084", title: "Tu camino", lang: "en", description: ged, landing_slug: null },
      { kind: "content_piece", destiny_code: "CM095511", title: "Tu camino", lang: "en", description: `  ${ged.toUpperCase()} ` },
      { kind: "content_piece", destiny_code: "CM000062", title: "Your journey", lang: "en", description: ged, landing_slug: "ged" },
      { kind: "content_piece", destiny_code: "CM000067", title: "Vwayaj", lang: "en", description: ged, landing_slug: "ged.ht" },
      { kind: "course", destiny_code: "1173073", title: "GED en Español (Padron Campus)", lang: "en", description: ged },
      { kind: "course", destiny_code: "1159539", title: "GED en Español (Kendall Campus)", lang: "en", description: ged },
    ]);
    // Landings with their own page and courses (one per campus) are not collapsed here.
    expect(docs.map((doc) => doc.destiny_code)).toEqual(["CM962084", "CM000062", "CM000067", "1173073", "1159539"]);
  });

  it("keeps short chunks and does not split a long page", () => {
    const docs = toChunkDocuments([
      {
        lang: "en",
        kind: "content_piece",
        destiny_code: "CM000080",
        subtype: "module",
        text: "How makeup works on a film set.",
      },
      {
        lang: "en",
        kind: "content_piece",
        destiny_code: "CM000080",
        subtype: "module",
        text: "duplicate",
      },
      {
        lang: "en",
        kind: "course",
        destiny_code: "1170129",
        subtype: "outcomes",
        text: new Array(201).fill("word").join(" "),
      },
      {
        lang: "en",
        kind: "course",
        destiny_code: "1170129",
        subtype: "outcomes",
        text: "   ",
      },
    ]);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      slug: "en:content_piece:CM000080:module",
      destiny_code: "CM000080",
      text: "How makeup works on a film set.",
    });
  });

  it("schedules the next poll at 00:30 America/New_York", () => {
    const before = nextCatalogPollAt(new Date("2026-01-15T05:00:00.000Z"));
    expect(before.toISOString()).toBe("2026-01-15T05:30:00.000Z");
    const after = nextCatalogPollAt(new Date("2026-01-15T05:45:00.000Z"));
    expect(after.toISOString()).toBe("2026-01-16T05:30:00.000Z");
    const summer = nextCatalogPollAt(new Date("2026-07-15T04:00:00.000Z"));
    expect(summer.toISOString()).toBe("2026-07-15T04:30:00.000Z");
    expect(msUntilCatalogPoll(new Date("2026-01-15T05:00:00.000Z"))).toBe(30 * 60 * 1000);
  });
});
