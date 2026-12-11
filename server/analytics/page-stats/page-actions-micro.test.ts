import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../component-registry", () => ({ loadAllMicroEvents: vi.fn() }));
vi.mock("../../versioning/enroll-buttons", () => ({ trackedEnrollButtonsByVersion: vi.fn(() => ({})) }));
vi.mock("../../form-state", () => ({ getAllFormEntries: vi.fn(() => []) }));
vi.mock("../../settings", () => ({ getLeadConversionEventNames: vi.fn(() => []) }));

import * as componentRegistry from "../../component-registry";
import { resolvePageActions } from "./page-actions";

const vm = { getLatestRun: vi.fn(() => null) };
const run = () =>
  resolvePageActions({
    contentFolder: "site_test",
    contentRoot: "site_test",
    entry: { content_type: "program", slug: "test", locale: "en" },
    locales: ["en"],
    vm: vm as any,
  });

describe("page actions micro events from the real catalog shape", () => {
  beforeEach(() => vi.clearAllMocks());

  it("collects event names from a map keyed by element and is not broken", () => {
    vi.mocked(componentRegistry.loadAllMicroEvents).mockReturnValue({
      hero: { status: "ok", map: { cta: [{ event: "click_begin_checkout", source: "auto" }] } },
      pricing: { status: "ok", map: { buy: [{ event: "add_to_cart", source: "auto" }, { event: "click_begin_checkout", source: "auto" }] } },
    } as any);
    expect(run().micro).toEqual({ event_names: ["add_to_cart", "click_begin_checkout"], broken: false });
  });

  it("is broken when any file failed to load", () => {
    vi.mocked(componentRegistry.loadAllMicroEvents).mockReturnValue({
      hero: { status: "ok", map: { cta: [{ event: "add_to_cart", source: "auto" }] } },
      faq: { status: "error", error: "Parse error" },
    } as any);
    expect(run().micro.broken).toBe(true);
  });
});
