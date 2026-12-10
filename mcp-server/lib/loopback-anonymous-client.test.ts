import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth.js", () => ({
  getActiveRoleId: () => "seo_specialist",
  getActiveMcpToken: () => "tok",
}));
vi.mock("./oauth.js", () => ({
  getTokenUsername: () => "alice",
  getTokenClientName: () => "Unknown client",
}));
vi.mock("./content.js", () => ({
  resolveSiteContext: () => ({ ok: true, contentFolder: "site_test", domain: "test.example" }),
}));
vi.mock("./role-connector-guide.js", async () => {
  const actual = await vi.importActual<typeof import("./role-connector-guide.js")>(
    "./role-connector-guide.js",
  );
  return {
    ...actual,
    denyUnscopedProductionMutate: async () => ({ content: [{ type: "text", text: "{}" }] }),
  };
});

const { assertMutatingAgentIdentity } = await import("./loopback");
const { registerAgentSession, clearAgentSessionsForTests } = await import("./agent-session-store");

function parse(result: { content: Array<{ text: string }> } | null) {
  return result ? JSON.parse(result.content[0]!.text) : null;
}

const scope = {
  model: "cursor/auto",
  username: "alice",
  role: "seo_specialist",
  client: "Unknown client",
  site: "site_test",
};

describe("assertMutatingAgentIdentity: anonymous MCP client in production", () => {
  const prevEnv = process.env.NODE_ENV;

  beforeEach(() => {
    clearAgentSessionsForTests();
    process.env.NODE_ENV = "production";
  });

  afterEach(() => {
    process.env.NODE_ENV = prevEnv;
  });

  it("denies direct mutates with named_mcp_client_required", async () => {
    const sid = "d2b2f51c-9fc3-4f86-93bd-03951f678da2";
    registerAgentSession({ agentSessionId: sid, ...scope });
    const out = parse(
      await assertMutatingAgentIdentity("update_fields", {
        agent_session_id: sid,
        site: "test.example",
      }),
    );
    expect(out?.code).toBe("named_mcp_client_required");
    expect(out?.action_required).toBe("named_mcp_client_required");
    expect(out?.next_actions?.[0]?.tool).toBe("propose_change");
  });

  it("still allows propose-only tools", async () => {
    const sid = "d2b2f51c-9fc3-4f86-93bd-03951f678da2";
    registerAgentSession({ agentSessionId: sid, ...scope });
    expect(
      await assertMutatingAgentIdentity("propose_change", {
        agent_session_id: sid,
        site: "test.example",
      }),
    ).toBeNull();
    expect(
      await assertMutatingAgentIdentity("agent_session", {
        action: "start",
        site: "test.example",
      }),
    ).toBeNull();
  });
});
