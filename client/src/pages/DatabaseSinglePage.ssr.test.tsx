import React from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { getApiPath } from "@shared/api-paths";
import DatabaseSinglePage from "./DatabaseSinglePage";

vi.mock("@/contexts/SessionContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contexts/SessionContext")>()),
  useSession: () => ({ session: { location: null } }),
}));

function renderSsr(ssrPath: string, seed?: Record<string, unknown>): string {
  const qc = new QueryClient();
  if (seed) {
    qc.setQueryData([getApiPath("blog"), "some-post", "en"], seed);
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <Router ssrPath={ssrPath}>
        <DatabaseSinglePage contentType="blog" />
      </Router>
    </QueryClientProvider>,
  );
}

describe("DatabaseSinglePage SSR", () => {
  it("does not bake the not-found screen when variant data was not preloaded (?force_variant=draft)", () => {
    const html = renderSsr("/en/blog/some-post?force_variant=draft");
    expect(html).not.toContain("error-database-single");
    expect(html).not.toContain("Page not found");
    expect(html).toBe("");
  });

  it("does not bake the Spanish not-found screen for an unpreloaded variant URL", () => {
    const html = renderSsr("/es/blog/some-post?force_variant=draft");
    expect(html).not.toContain("Página no encontrada");
    expect(html).not.toContain("error-database-single");
  });

  it("still renders the entry when its data is preloaded", () => {
    const html = renderSsr("/en/blog/some-post", {
      slug: "some-post",
      title: "Some post",
      sections: [],
    });
    expect(html).not.toContain("error-database-single");
    expect(html.length).toBeGreaterThan(0);
  });
});
