/**
 * Blog header chrome: contextual CTA + breadcrumbs.
 * Post CTA prefers entry.call_to_action (same URL + button text as mid/soft CTA).
 * Fallbacks: first funnel product+persona landing, then Continuing Education home.
 */

import {
  normalizeFunnelBlock,
  readFunnelProducts,
  type FunnelBlock,
} from "@shared/funnel";

export const CE_MDC_HOME_URL = "https://ce.mdc.edu/";

export type NavbarCta = {
  label: string;
  href: string;
};

export type NavbarBreadcrumbItem = {
  label: string;
  url?: string;
};

export type NavbarCallToAction = {
  text?: string;
  url?: string;
};

type LocaleKey = "en" | "es" | "ht";

function localeKey(locale: string): LocaleKey {
  const base = (locale || "en").split("-")[0].toLowerCase();
  if (base === "es") return "es";
  if (base === "ht") return "ht";
  return "en";
}

const VISIT_CE_LABEL: Record<LocaleKey, string> = {
  en: "Visit Continuing Education",
  es: "Visitar Educación Continua",
  ht: "Vizite Edikasyon Kontini",
};

const EXPLORE_PATH_LABEL: Record<LocaleKey, string> = {
  en: "Explore this path",
  es: "Explora este camino",
  ht: "Eksplore chemen sa a",
};

const BLOG_LABEL: Record<LocaleKey, string> = {
  en: "Blog",
  es: "Blog",
  ht: "Blog",
};

const HOME_LABEL: Record<LocaleKey, string> = {
  en: "Home",
  es: "Inicio",
  ht: "Akèy",
};

export function visitCeCta(locale: string): NavbarCta {
  return {
    label: VISIT_CE_LABEL[localeKey(locale)],
    href: CE_MDC_HOME_URL,
  };
}

/** First product+persona binding → /{locale}/{product}-{persona}. */
export function personaLandingPath(
  product: string,
  persona: string,
  locale: string,
): string {
  const loc = localeKey(locale);
  return `/${loc}/${product}-${persona}`;
}

export function isCeMdcUrl(href: string): boolean {
  const raw = href.trim();
  if (!raw) return false;
  // Relative/on-site paths are never the CE institutional home.
  if (raw.startsWith("/") || raw.startsWith("#") || raw.startsWith("?")) return false;
  try {
    const u = new URL(raw);
    return u.hostname === "ce.mdc.edu" || u.hostname.endsWith(".ce.mdc.edu");
  } catch {
    return false;
  }
}

function readCallToAction(raw: unknown): NavbarCallToAction | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const url = typeof o.url === "string" ? o.url.trim() : "";
  const text = typeof o.text === "string" ? o.text.trim() : "";
  if (!url && !text) return null;
  return {
    ...(url ? { url } : {}),
    ...(text ? { text } : {}),
  };
}

function ctaFromCallToAction(cta: NavbarCallToAction, locale: string): NavbarCta | null {
  const url = cta.url?.trim();
  if (!url) return null;
  const loc = localeKey(locale);
  const text = cta.text?.trim();
  // Prefer the entry CTA copy so the header matches mid/soft CTA.
  if (text) {
    return { label: text, href: url };
  }
  if (isCeMdcUrl(url)) {
    return { label: VISIT_CE_LABEL[loc], href: url };
  }
  return {
    label: EXPLORE_PATH_LABEL[loc],
    href: url,
  };
}

function ctaFromFunnelPersona(funnelRaw: unknown, locale: string): NavbarCta | null {
  const funnel = normalizeFunnelBlock(funnelRaw) as FunnelBlock;
  const products = readFunnelProducts(funnel);
  if (!Array.isArray(products)) return null;
  const firstWithPersona = products.find((b) => b.persona && b.product);
  if (!firstWithPersona?.persona) return null;
  return {
    label: EXPLORE_PATH_LABEL[localeKey(locale)],
    href: personaLandingPath(firstWithPersona.product, firstWithPersona.persona, locale),
  };
}

export function resolveNavbarCta(args: {
  contentType: string;
  slug: string;
  funnel?: unknown;
  callToAction?: unknown;
  locale: string;
}): NavbarCta {
  const { contentType, slug, locale } = args;

  // Blog hub page always points at CE.
  if (contentType === "page" && slug === "blog") {
    return visitCeCta(locale);
  }

  if (contentType === "blog") {
    const fromEntry = ctaFromCallToAction(readCallToAction(args.callToAction) ?? {}, locale);
    if (fromEntry) return fromEntry;

    const fromPersona = ctaFromFunnelPersona(args.funnel, locale);
    if (fromPersona) return fromPersona;

    return visitCeCta(locale);
  }

  return visitCeCta(locale);
}

export function resolveNavbarBreadcrumbs(args: {
  contentType: string;
  slug: string;
  title?: string;
  locale: string;
}): NavbarBreadcrumbItem[] {
  const { contentType, slug, title, locale } = args;
  const loc = localeKey(locale);

  if (contentType === "page" && slug === "blog") {
    return [
      { label: HOME_LABEL[loc], url: `/${loc}/home` },
      { label: BLOG_LABEL[loc] },
    ];
  }

  if (contentType === "blog") {
    const items: NavbarBreadcrumbItem[] = [
      { label: BLOG_LABEL[loc], url: `/${loc}/blog` },
    ];
    const current = (title || "").trim();
    if (current) items.push({ label: current });
    return items;
  }

  return [];
}
