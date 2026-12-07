/**
 * Shared-secret Bearer for the playground → Caxton listings search proxy.
 * When present and valid, /api/listings/search skips publicRead so Heroku's
 * few egress IPs do not share the 300/min anonymous bucket.
 */
import { timingSafeEqual } from "crypto";
import type { NextFunction, Request, Response } from "express";
import { createRateLimitMiddleware } from "./limiter.js";
import type { RateLimitStore } from "./types.js";

export function configuredListingsProxyToken(): string {
  return process.env.CAXTON_LISTINGS_PROXY_TOKEN?.trim() || "";
}

export function presentedBearerToken(req: Request): string {
  const header = req.headers.authorization || "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

export function listingsProxyTokenMatches(req: Request): boolean {
  const expected = configuredListingsProxyToken();
  if (!expected) return false;
  const presented = presentedBearerToken(req);
  if (!presented) return false;
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * publicRead for anonymous callers; no quota when the playground proxy token matches.
 */
export function publicReadUnlessListingsProxy(store?: RateLimitStore) {
  const publicRead = createRateLimitMiddleware("publicRead", store);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (listingsProxyTokenMatches(req)) {
      next();
      return;
    }
    publicRead(req, res, next);
  };
}
