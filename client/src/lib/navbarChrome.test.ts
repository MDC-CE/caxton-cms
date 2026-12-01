import { describe, expect, it } from "vitest";
import {
  CE_MDC_HOME_URL,
  personaLandingPath,
  resolveNavbarBreadcrumbs,
  resolveNavbarCta,
  visitCeCta,
} from "./navbarChrome";

describe("personaLandingPath", () => {
  it("builds /{locale}/{product}-{persona}", () => {
    expect(personaLandingPath("esol", "passed-over-at-work", "en")).toBe(
      "/en/esol-passed-over-at-work",
    );
    expect(personaLandingPath("esol", "new-arrival-job-seeker", "es")).toBe(
      "/es/esol-new-arrival-job-seeker",
    );
  });
});

describe("resolveNavbarCta", () => {
  it("sends blog hub to CE home", () => {
    expect(resolveNavbarCta({ contentType: "page", slug: "blog", locale: "en" })).toEqual({
      label: "Visit Continuing Education",
      href: CE_MDC_HOME_URL,
    });
    expect(resolveNavbarCta({ contentType: "page", slug: "blog", locale: "es" }).label).toBe(
      "Visitar Educación Continua",
    );
  });

  it("prefers entry call_to_action URL and visible text (same as mid-CTA)", () => {
    const cta = resolveNavbarCta({
      contentType: "blog",
      slug: "ged-for-working-adults-miami-dade",
      locale: "en",
      funnel: {
        stage: "awareness",
        products: [{ product: "ged", persona: "diploma-blocked-worker" }],
      },
      callToAction: {
        text: "Open Continuing Education (ce.mdc.edu)",
        url: "https://ce.mdc.edu/",
      },
    });
    expect(cta).toEqual({
      label: "Open Continuing Education (ce.mdc.edu)",
      href: "https://ce.mdc.edu/",
    });
  });

  it("falls back to Visit CE label when call_to_action has URL but no text", () => {
    expect(
      resolveNavbarCta({
        contentType: "blog",
        slug: "ged-for-working-adults-miami-dade",
        locale: "en",
        callToAction: { url: "https://ce.mdc.edu/" },
      }),
    ).toEqual({
      label: "Visit Continuing Education",
      href: "https://ce.mdc.edu/",
    });
  });

  it("uses call_to_action text when URL is not CE home", () => {
    const cta = resolveNavbarCta({
      contentType: "blog",
      slug: "how-we-pick-careers",
      locale: "en",
      callToAction: {
        text: "Read the certificates guide",
        url: "/en/blog/miami-dade-high-paying-certificates",
      },
    });
    expect(cta).toEqual({
      label: "Read the certificates guide",
      href: "/en/blog/miami-dade-high-paying-certificates",
    });
  });

  it("falls back to first funnel persona when call_to_action has no url", () => {
    const cta = resolveNavbarCta({
      contentType: "blog",
      slug: "english-for-work-in-miami-dade",
      locale: "en",
      funnel: {
        stage: "awareness",
        products: [{ product: "esol", persona: "passed-over-at-work" }],
      },
      callToAction: { text: "Missing url only" },
    });
    expect(cta).toEqual({
      label: "Explore this path",
      href: "/en/esol-passed-over-at-work",
    });
  });

  it("falls back to CE when there is no call_to_action and no persona", () => {
    expect(
      resolveNavbarCta({
        contentType: "blog",
        slug: "how-we-pick-careers",
        locale: "en",
        funnel: { stage: "awareness" },
      }),
    ).toEqual(visitCeCta("en"));
  });
});

describe("resolveNavbarBreadcrumbs", () => {
  it("builds hub trail Home → Blog", () => {
    expect(
      resolveNavbarBreadcrumbs({ contentType: "page", slug: "blog", locale: "en" }),
    ).toEqual([
      { label: "Home", url: "/en/home" },
      { label: "Blog" },
    ]);
  });

  it("builds post trail Blog → title", () => {
    expect(
      resolveNavbarBreadcrumbs({
        contentType: "blog",
        slug: "why-adults-learn-english-at-mdc",
        title: "Why adults learn English at MDC",
        locale: "en",
      }),
    ).toEqual([
      { label: "Blog", url: "/en/blog" },
      { label: "Why adults learn English at MDC" },
    ]);
  });

  it("returns empty for unrelated pages", () => {
    expect(
      resolveNavbarBreadcrumbs({ contentType: "page", slug: "home", locale: "en" }),
    ).toEqual([]);
  });
});
