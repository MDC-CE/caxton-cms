import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./site-config", () => ({
  getSiteConfigs: () => [
    { domain: "example.com", contentFolder: "site_example-com" },
    { domain: "other.com", contentFolder: "site_other" },
  ],
}));

import { isPathUnderContentRoots } from "./content-path-guard";

describe("isPathUnderContentRoots", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("allows paths under a configured content root", () => {
    expect(isPathUnderContentRoots("site_example-com/pages/en/home.yml")).toBe(true);
    expect(isPathUnderContentRoots("site_other/theme.json")).toBe(true);
  });

  it("rejects repo-root secrets and app files", () => {
    expect(isPathUnderContentRoots(".env")).toBe(false);
    expect(isPathUnderContentRoots(".env.local")).toBe(false);
    expect(isPathUnderContentRoots("package.json")).toBe(false);
  });

  it("rejects path traversal and absolutes", () => {
    expect(isPathUnderContentRoots("../../.env")).toBe(false);
    expect(isPathUnderContentRoots("../.env")).toBe(false);
    expect(isPathUnderContentRoots("site_example-com/../../.env")).toBe(false);
    expect(isPathUnderContentRoots("/etc/passwd")).toBe(false);
    expect(isPathUnderContentRoots("/opt/caxton/.env")).toBe(false);
  });

  it("rejects null bytes, empty, and shell metacharacters", () => {
    expect(isPathUnderContentRoots("")).toBe(false);
    expect(isPathUnderContentRoots("site_example-com/\0.env")).toBe(false);
    expect(isPathUnderContentRoots("site_example-com/$(whoami)")).toBe(false);
  });

  it("rejects a content-root name that is not configured", () => {
    expect(isPathUnderContentRoots("site_unknown/pages/en/x.yml")).toBe(false);
  });
});
