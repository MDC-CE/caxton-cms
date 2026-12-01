import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./user-store", () => ({
  getUser: vi.fn(),
  getUserRoles: vi.fn(),
  createAdmittedUser: vi.fn(),
  assignRoles: vi.fn(),
  getOrCreateStaffUserId: vi.fn(),
  hasAnyRole: vi.fn(),
  setMcpAccess: vi.fn(() => ({ ok: true, access: { mcpReadEnabled: true, mcpWriteEnabled: true } })),
  renameUser: vi.fn(),
  markConnectionTokenOwner: vi.fn(),
  getEffectiveCapabilities: vi.fn(() => [{ name: "users_manage" }]),
}));

vi.mock("./staff-session", () => ({
  getStaffSession: vi.fn(),
}));

vi.mock("./staff-github-login", async () => {
  const actual = await vi.importActual<typeof import("./staff-github-login")>(
    "./staff-github-login",
  );
  return {
    ...actual,
    isConnectionTokenStaffAllowed: vi.fn(),
  };
});

import * as userStore from "./user-store";
import { getStaffSession } from "./staff-session";
import { isConnectionTokenStaffAllowed } from "./staff-github-login";
import { resolveOwnedStaffSession } from "./staff-session-resolve";
import {
  WEBLIFY_OWNER_PACK_ROLES,
  ensureConnectionTokenOwner,
} from "./weblify-connection-token";

/** Isolate from the developer's real `.local/connection-owner`. */
function useIsolatedProjectRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wfy-owner-"));
  process.env.WEBLIFY_PROJECT_ROOT = root;
  return root;
}

describe("ensureConnectionTokenOwner", () => {
  let isolatedRoot = "";

  beforeEach(() => {
    vi.resetAllMocks();
    delete process.env.WEBLIFY_CONNECTION_OWNER;
    isolatedRoot = useIsolatedProjectRoot();
    vi.mocked(userStore.getOrCreateStaffUserId).mockReturnValue("dev-alice");
    vi.mocked(userStore.renameUser).mockReturnValue({ ok: true });
  });

  afterEach(() => {
    delete process.env.WEBLIFY_CONNECTION_OWNER;
    delete process.env.WEBLIFY_PROJECT_ROOT;
    if (isolatedRoot) fs.rmSync(isolatedRoot, { recursive: true, force: true });
  });

  it("throws when owner file/env missing", () => {
    expect(() => ensureConnectionTokenOwner()).toThrow(/owner missing/i);
  });

  it("creates flagged owner when missing", () => {
    process.env.WEBLIFY_CONNECTION_OWNER = "dev-alice";
    vi.mocked(userStore.getUser).mockReturnValue(null);
    vi.mocked(userStore.getUserRoles).mockReturnValue([...WEBLIFY_OWNER_PACK_ROLES]);
    const result = ensureConnectionTokenOwner();
    expect(userStore.createAdmittedUser).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "dev-alice",
        connectionTokenOwner: true,
        roles: expect.arrayContaining(["user_admin", "platform_steward"]),
      }),
    );
    expect(userStore.setMcpAccess).toHaveBeenCalledWith("dev-alice", {
      mcpReadEnabled: true,
      mcpWriteEnabled: true,
    });
    expect(result.username).toBe("dev-alice");
  });

  it("rejects colliding real staff user", () => {
    process.env.WEBLIFY_CONNECTION_OWNER = "real-user";
    vi.mocked(userStore.getUser).mockReturnValue({
      id: "x",
      username: "real-user",
      roles: ["user_admin"],
    } as any);
    expect(() => ensureConnectionTokenOwner()).toThrow(/already exists as a real staff user/i);
  });
});

describe("resolveOwnedStaffSession connection token", () => {
  const token = "wfy_test_connection_token_value_xx";
  let isolatedRoot = "";

  beforeEach(() => {
    vi.resetAllMocks();
    delete process.env.WEBLIFY_CONNECTION_TOKEN;
    delete process.env.WEBLIFY_CONNECTION_OWNER;
    isolatedRoot = useIsolatedProjectRoot();
    vi.mocked(getStaffSession).mockResolvedValue(null);
    vi.mocked(userStore.getOrCreateStaffUserId).mockReturnValue("dev-alice");
    vi.mocked(userStore.getUserRoles).mockReturnValue([...WEBLIFY_OWNER_PACK_ROLES]);
    vi.mocked(userStore.getUser).mockReturnValue(null);
    vi.mocked(userStore.renameUser).mockReturnValue({ ok: true });
  });

  afterEach(() => {
    delete process.env.WEBLIFY_CONNECTION_TOKEN;
    delete process.env.WEBLIFY_CONNECTION_OWNER;
    delete process.env.WEBLIFY_PROJECT_ROOT;
    if (isolatedRoot) fs.rmSync(isolatedRoot, { recursive: true, force: true });
  });

  it("accepts matching connection token when allowed and owner set", async () => {
    process.env.WEBLIFY_CONNECTION_TOKEN = token;
    process.env.WEBLIFY_CONNECTION_OWNER = "dev-alice";
    vi.mocked(isConnectionTokenStaffAllowed).mockReturnValue(true);
    const resolved = await resolveOwnedStaffSession(token);
    expect(resolved?.username).toBe("dev-alice");
    expect(resolved?.token).toBe(token);
    expect(userStore.createAdmittedUser).toHaveBeenCalled();
  });

  it("rejects matching token when owner missing", async () => {
    process.env.WEBLIFY_CONNECTION_TOKEN = token;
    vi.mocked(isConnectionTokenStaffAllowed).mockReturnValue(true);
    const resolved = await resolveOwnedStaffSession(token);
    expect(resolved).toBeNull();
  });

  it("rejects matching connection token when not allowed", async () => {
    process.env.WEBLIFY_CONNECTION_TOKEN = token;
    process.env.WEBLIFY_CONNECTION_OWNER = "dev-alice";
    vi.mocked(isConnectionTokenStaffAllowed).mockReturnValue(false);
    const resolved = await resolveOwnedStaffSession(token);
    expect(resolved).toBeNull();
  });

  it("rejects wrong token", async () => {
    process.env.WEBLIFY_CONNECTION_TOKEN = token;
    process.env.WEBLIFY_CONNECTION_OWNER = "dev-alice";
    vi.mocked(isConnectionTokenStaffAllowed).mockReturnValue(true);
    const resolved = await resolveOwnedStaffSession("wfy_wrong");
    expect(resolved).toBeNull();
  });
});
