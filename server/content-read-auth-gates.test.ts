import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import { createServer } from "http";

vi.mock("./staff-session-resolve", () => ({
  resolveOwnedStaffSession: vi.fn(),
}));

vi.mock("./content-path-guard", () => ({
  isPathUnderContentRoots: vi.fn((p: string) => {
    if (typeof p !== "string") return false;
    if (p.includes("..") || p.startsWith("/") || p === ".env") return false;
    return p.startsWith("site_");
  }),
}));

import { resolveOwnedStaffSession } from "./staff-session-resolve";
import { requireStaffSession } from "./routes/_helpers";
import { isPathUnderContentRoots } from "./content-path-guard";

const SECRET = "test-mcp-server-secret";

/**
 * Mirrors the production gate used by content/git read endpoints after the
 * 2026-12 sibling hardening: staff session (or MCP bearer) first, then path allowlist.
 */
function registerMirrorGates(app: express.Express) {
  app.get("/api/content/file", async (req, res) => {
    const auth = await requireStaffSession(req, res);
    if (!auth.authorized) return;
    const filePath = String(req.query.path || "");
    if (!isPathUnderContentRoots(filePath)) {
      res.status(400).json({ error: "Invalid file path" });
      return;
    }
    res.status(200).json({ ok: true });
  });

  app.get("/api/content/raw-file", async (req, res) => {
    const auth = await requireStaffSession(req, res);
    if (!auth.authorized) return;
    res.status(200).json({ exists: true });
  });

  app.post("/api/content/index/refresh", async (req, res) => {
    const auth = await requireStaffSession(req, res);
    if (!auth.authorized) return;
    res.status(200).json({ refreshed: true });
  });

  app.get("/api/git/file-at", async (req, res) => {
    const auth = await requireStaffSession(req, res);
    if (!auth.authorized) return;
    const filePath = String(req.query.file || "");
    if (!isPathUnderContentRoots(filePath)) {
      res.status(400).json({ error: "Invalid file path" });
      return;
    }
    res.type("text/plain").send("ok");
  });
}

async function withApp(run: (base: string) => Promise<void>) {
  const app = express();
  registerMirrorGates(app);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  try {
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

describe("content/git read auth gates", () => {
  const prevEnv = process.env.NODE_ENV;
  const prevSecret = process.env.MCP_SERVER_SECRET;

  beforeEach(() => {
    vi.resetAllMocks();
    process.env.NODE_ENV = "production";
    process.env.MCP_SERVER_SECRET = SECRET;
    vi.mocked(resolveOwnedStaffSession).mockResolvedValue(null);
    vi.mocked(isPathUnderContentRoots).mockImplementation((p: string) => {
      if (typeof p !== "string") return false;
      if (p.includes("..") || p.startsWith("/") || p === ".env") return false;
      return p.startsWith("site_");
    });
  });

  afterEach(() => {
    process.env.NODE_ENV = prevEnv;
    if (prevSecret === undefined) delete process.env.MCP_SERVER_SECRET;
    else process.env.MCP_SERVER_SECRET = prevSecret;
  });

  it("returns 401 for anonymous content and git reads", async () => {
    await withApp(async (base) => {
      const paths = [
        "/api/content/file?path=site_x/pages/home/en.yml",
        "/api/content/raw-file?contentType=page&slug=home",
        "/api/git/file-at?file=site_x/pages/home/en.yml&sha=abcdef1",
      ];
      for (const p of paths) {
        const res = await fetch(`${base}${p}`);
        expect(res.status, p).toBe(401);
      }
      const refresh = await fetch(`${base}/api/content/index/refresh`, { method: "POST" });
      expect(refresh.status).toBe(401);
    });
  });

  it("returns 400 for traversal after MCP auth", async () => {
    await withApp(async (base) => {
      const headers = { Authorization: `Bearer ${SECRET}` };
      const badFile = await fetch(`${base}/api/content/file?path=../../.env`, { headers });
      expect(badFile.status).toBe(400);
      const badGit = await fetch(`${base}/api/git/file-at?file=.env&sha=abcdef1`, { headers });
      expect(badGit.status).toBe(400);
    });
  });

  it("allows MCP bearer for a content-root path", async () => {
    await withApp(async (base) => {
      const headers = { Authorization: `Bearer ${SECRET}` };
      const ok = await fetch(`${base}/api/content/file?path=site_x/pages/home/en.yml`, { headers });
      expect(ok.status).toBe(200);
    });
  });
});
