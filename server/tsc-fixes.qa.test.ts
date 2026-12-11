import { describe, expect, it } from "vitest";
import { variableValueText } from "@shared/variable-money";
import { getSuggestedUnbindDefault } from "@shared/templateUnbind";
import { consentDefinitionToLocales } from "@shared/consent-settings";

describe("QA: variableValueText edges", () => {
  it("keeps whitespace-only and template strings untouched", () => {
    expect(variableValueText("  ")).toBe("  ");
    expect(variableValueText("{{ global.x }}")).toBe("{{ global.x }}");
  });
  it("uses a custom display, trimmed", () => {
    expect(variableValueText({ amount: 1, currency: "USD", display: "  Free  " })).toBe("Free");
  });
  it("falls back to code + amount for an unknown currency", () => {
    expect(variableValueText({ amount: 5, currency: "ZZZ1" })).toBe("ZZZ1 5");
  });
  it("shows cents when the amount has them", () => {
    expect(variableValueText({ amount: 19.5, currency: "USD" })).toBe("$19.50");
  });
});

describe("QA: unbind keeps old behavior for text", () => {
  it("string defaults that look like prices stay as typed", () => {
    expect(getSuggestedUnbindDefault("{{ global.p }}", { definitions: { "global.p": { default: "$10,999" } } })).toBe("$10,999");
  });
  it("inline pipe fallback still wins over the money default", () => {
    const definitions = { "global.p": { default: { amount: 5, currency: "USD" } } };
    expect(getSuggestedUnbindDefault("{{ global.p | 7 }}", { definitions })).toBe(7);
  });
  it("by_locale strings still beat the default", () => {
    const definitions = { "global.p": { default: { amount: 5, currency: "USD" }, by_locale: { es: "gratis" } } };
    expect(getSuggestedUnbindDefault("{{ global.p }}", { definitions, context: { locale: "es" } })).toBe("gratis");
  });
});

describe("QA: consent shape from text values", () => {
  it("maps default and locale conditions to locales", () => {
    const shape = { default: "Yes", conditions: [{ query: { locale: "es" }, value: "Sí" }] };
    expect(consentDefinitionToLocales(shape, "en")).toEqual({ en: "Yes", es: "Sí" });
  });
});

describe("QA: URLSearchParams has no clear()", () => {
  it("the delete loop empties params with repeated keys", () => {
    const p = new URLSearchParams("a=1&a=2&b=3");
    expect((p as unknown as { clear?: unknown }).clear).toBeUndefined();
    for (const key of Array.from(p.keys())) p.delete(key);
    expect(p.toString()).toBe("");
  });
});

import { reapplyFormOverrideConditionOperands } from "@shared/preserveFormOverrideOperands";

describe("QA: form override operands still restored", () => {
  it("puts back template operands and keeps resolved outcomes", () => {
    const original = { form: { form_overrides: [{ conditions: [{ value: "{{ entry.slug }}", op: "eq" }], title: "{{ t }}" }] } };
    const resolved = { form: { form_overrides: [{ conditions: [{ value: 42, op: "eq" }], title: "Hello" }] } };
    expect(reapplyFormOverrideConditionOperands(original, resolved)).toEqual({
      form: { form_overrides: [{ conditions: [{ value: "{{ entry.slug }}", op: "eq" }], title: "Hello" }] },
    });
  });
  it("leaves overrides alone when the original has no condition list", () => {
    const original = { form_overrides: [{ conditions: "x" }] };
    const resolved = { form_overrides: [{ conditions: [{ value: 1 }] }] };
    expect(reapplyFormOverrideConditionOperands(original as any, resolved as any)).toEqual(resolved);
  });
});
