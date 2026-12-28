import { describe, expect, it } from "vitest";
import { pointPayload, searchChunks, vectorSearchFilter } from "./vector-search";

describe("vector payload and chunk filter", () => {
  it("stores kind and destiny code beside the vector", () => {
    expect(pointPayload({
      slug: "en:course:1170129",
      locale: "en",
      kind: "course",
      destiny_code: "1170129",
      description: "Patient care",
    }, 4)).toEqual({
      _idx: 4,
      slug: "en:course:1170129",
      locale: "en",
      kind: "course",
      destiny_code: "1170129",
    });
  });

  it("filters chunk search to the codes from the first pass", () => {
    expect(vectorSearchFilter({
      locale: "en",
      destinyCodes: ["1170129", "CM000080"],
    })).toBe("locale = 'en' AND destiny_code IN ('1170129', 'CM000080')");
    expect(vectorSearchFilter({ kind: "course" })).toBe("kind = 'course'");
    expect(vectorSearchFilter({ destinyCodes: ["  ", ""] })).toBeUndefined();
    expect(vectorSearchFilter({})).toBeUndefined();
  });

  it("escapes single quotes in filter values", () => {
    expect(vectorSearchFilter({ locale: "e'n", destinyCodes: ["a'b"] })).toBe(
      "locale = 'e''n' AND destiny_code IN ('a''b')",
    );
  });

  it("does not search chunks when the first pass returned no codes", async () => {
    await expect(searchChunks("to code", [])).resolves.toEqual([]);
    await expect(searchChunks("   ", ["1170129"])).resolves.toEqual([]);
  });
});
