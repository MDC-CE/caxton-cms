import { describe, expect, it, beforeEach, afterEach } from "vitest";
import type { Request } from "express";
import { isMcpLoopbackRequest } from "../mcp-loopback-auth";

describe("file-status / pull-file auth gates", () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevSecret = process.env.MCP_SERVER_SECRET;

  beforeEach(() => {
    process.env.NODE_ENV = "production";
    process.env.MCP_SERVER_SECRET = "test-mcp-secret";
  });

  afterEach(() => {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevSecret === undefined) delete process.env.MCP_SERVER_SECRET;
    else process.env.MCP_SERVER_SECRET = prevSecret;
  });

  it("recognizes MCP loopback bearer as trusted", () => {
    const req = {
      headers: { authorization: "Bearer test-mcp-secret" },
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as Request;
    expect(isMcpLoopbackRequest(req)).toBe(true);
  });

  it("rejects the right bearer from a non-loopback or proxied socket", () => {
    expect(
      isMcpLoopbackRequest({
        headers: { authorization: "Bearer test-mcp-secret" },
        socket: { remoteAddress: "203.0.113.7" },
      } as unknown as Request),
    ).toBe(false);
    expect(
      isMcpLoopbackRequest({
        headers: { authorization: "Bearer test-mcp-secret", "x-forwarded-for": "203.0.113.7" },
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as Request),
    ).toBe(false);
  });

  it("rejects missing or wrong bearer as non-loopback", () => {
    expect(
      isMcpLoopbackRequest({ headers: {} } as unknown as Request),
    ).toBe(false);
    expect(
      isMcpLoopbackRequest({
        headers: { authorization: "Bearer wrong" },
      } as unknown as Request),
    ).toBe(false);
    expect(
      isMcpLoopbackRequest({
        headers: { authorization: "Token staff-token" },
      } as unknown as Request),
    ).toBe(false);
  });
});
