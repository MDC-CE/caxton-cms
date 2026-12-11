import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./content-path-guard", () => ({
  isPathUnderContentRoots: vi.fn(),
}));

import { isPathUnderContentRoots } from "./content-path-guard";
import { getRemoteFileStatus } from "./github";

describe("getRemoteFileStatus path guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("throws Invalid file path before reading disk when path is not under content roots", async () => {
    vi.mocked(isPathUnderContentRoots).mockReturnValue(false);
    await expect(getRemoteFileStatus("../../.env")).rejects.toThrow("Invalid file path");
    await expect(getRemoteFileStatus(".env")).rejects.toThrow("Invalid file path");
    expect(isPathUnderContentRoots).toHaveBeenCalledWith("../../.env");
    expect(isPathUnderContentRoots).toHaveBeenCalledWith(".env");
  });
});
