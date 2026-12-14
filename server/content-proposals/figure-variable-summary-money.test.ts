import { describe, expect, it } from "vitest";
import { summarizeFigureVariables } from "./figure-variable-tokens";

describe("summarizeFigureVariables default text", () => {
  it("shows a money default as formatted text, not an object", () => {
    const defs = { "global.price": { category: "price", default: { amount: 299, currency: "USD" } } };
    const [row] = summarizeFigureVariables([{ name: "global.price", category: "price" }], defs);
    expect(row.default).toBe("$299");
  });

  it("keeps string defaults and missing defaults as before", () => {
    const defs = { "global.rate": { category: "outcome_claim", default: "84%" }, "global.none": { category: "price" } };
    const rows = summarizeFigureVariables(
      [{ name: "global.rate", category: "outcome_claim" }, { name: "global.none", category: "price" }],
      defs,
    );
    expect(rows.map((r) => r.default)).toEqual(["84%", null]);
  });
});
