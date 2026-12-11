import { describe, expect, it } from "vitest";
import { variableValueText } from "./variable-money";

describe("variableValueText", () => {
  it("returns strings unchanged, even price-looking ones", () => {
    expect(variableValueText("4Geeks Academy")).toBe("4Geeks Academy");
    expect(variableValueText("$10,999")).toBe("$10,999");
    expect(variableValueText("")).toBe("");
  });

  it("formats money values instead of leaking an object", () => {
    expect(variableValueText({ amount: 299, currency: "USD" })).toBe("$299");
    expect(variableValueText({ amount: 5, currency: "USD", display: "5 bucks" })).toBe("5 bucks");
  });

  it("returns undefined for missing values so ?? fallbacks still apply", () => {
    expect(variableValueText(undefined)).toBeUndefined();
    expect(variableValueText(null)).toBeUndefined();
  });
});
