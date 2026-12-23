import type { Request } from "express";
import { timingSafeEqual } from "crypto";

export function mcpServerSecret(): string {
  return process.env.MCP_SERVER_SECRET || process.env.MCP_API_KEY || "";
}

/**
 * Direct TCP connection from this host. nginx proxies public traffic from 127.0.0.1 too,
 * but always adds X-Forwarded-For, so any proxy header means the caller is remote.
 */
export function isLoopbackSocket(req: Request): boolean {
  const addr = req.socket?.remoteAddress ?? "";
  const loop = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  const forwarded =
    !!req.headers["x-forwarded-for"] ||
    !!req.headers["x-real-ip"] ||
    !!req.headers["cf-connecting-ip"] ||
    !!req.headers.forwarded;
  return loop && !forwarded;
}

function secretMatches(token: string, secret: string): boolean {
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True when the request is a trusted MCP server loopback call: Bearer secret from this host only. */
export function isMcpLoopbackRequest(req: Request): boolean {
  const secret = mcpServerSecret();
  if (!secret) return false;
  const authHeader = req.headers.authorization || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!bearerToken || !secretMatches(bearerToken, secret)) return false;
  return isLoopbackSocket(req);
}
