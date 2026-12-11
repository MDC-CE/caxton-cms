import { describe, expect, it } from "vitest";
import { getSuggestedUnbindDefault } from "./templateUnbind";

describe("getSuggestedUnbindDefault with money variables", () => {
  it("suggests the formatted price, not an object", () => {
    const definitions = { "global.price": { default: { amount: 10999, currency: "USD" } } };
    expect(getSuggestedUnbindDefault("{{ global.price }}", { definitions })).toBe("$10,999");
  });

  it("formats a money value chosen by a condition", () => {
    const definitions = {
      "global.price": {
        default: "free",
        conditions: [{ query: { locale: "es" }, value: { amount: 6800, currency: "EUR" } }],
      },
    };
    expect(getSuggestedUnbindDefault("{{ global.price }}", { definitions, context: { locale: "es" } })).toBe("€6,800");
  });
});
