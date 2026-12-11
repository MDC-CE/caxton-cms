import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Request, Response } from "express";

vi.mock("./staff-session-resolve", () => ({
  resolveOwnedStaffSession: vi.fn(),
}));

import { resolveOwnedStaffSession } from "./staff-session-resolve";
import { requireStaffSession } from "./routes/_helpers";

const SECRET = "test-mcp-server-secret";

function mockRes(): Response {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response;
}

describe("requireStaffSession MCP secret", () => {
  const prevEnv = process.env.NODE_ENV;
  const prevSecret = process.env.MCP_SERVER_SECRET;
  const prevApiKey = process.env.MCP_API_KEY;

  beforeEach(() => {
    vi.resetAllMocks();
    process.env.NODE_ENV = "production";
    process.env.MCP_SERVER_SECRET = SECRET;
    delete process.env.MCP_API_KEY;
  });

  afterEach(() => {
    process.env.NODE_ENV = prevEnv;
    if (prevSecret === undefined) delete process.env.MCP_SERVER_SECRET;
    else process.env.MCP_SERVER_SECRET = prevSecret;
    if (prevApiKey === undefined) delete process.env.MCP_API_KEY;
    else process.env.MCP_API_KEY = prevApiKey;
  });

  it("returns 401 when production request has no auth", async () => {
    const req = { headers: {} } as Request;
    const res = mockRes();
    const result = await requireStaffSession(req, res);
    expect(result.authorized).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(resolveOwnedStaffSession).not.toHaveBeenCalled();
  });

  it("allows Bearer MCP_SERVER_SECRET without a staff session", async () => {
    const req = {
      headers: {
        authorization: `Bearer ${SECRET}`,
        "x-mcp-author": "agent",
      },
    } as Request;
    const res = mockRes();
    const result = await requireStaffSession(req, res);
    expect(result.authorized).toBe(true);
    expect(result.username).toBe("agent");
    expect(resolveOwnedStaffSession).not.toHaveBeenCalled();
  });

  it("rejects a wrong Bearer secret", async () => {
    const req = { headers: { authorization: "Bearer wrong" } } as Request;
    const res = mockRes();
    const result = await requireStaffSession(req, res);
    expect(result.authorized).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it("allows a valid staff Token session", async () => {
    vi.mocked(resolveOwnedStaffSession).mockResolvedValue({
      token: "staff-tok",
      username: "editor",
      staffId: null,
      roles: ["editor"],
      expiresAt: Date.now() + 60_000,
    } as Awaited<ReturnType<typeof resolveOwnedStaffSession>>);

    const req = { headers: { authorization: "Token staff-tok" } } as Request;
    const res = mockRes();
    const result = await requireStaffSession(req, res);
    expect(result.authorized).toBe(true);
    expect(result.username).toBe("editor");
  });
});
