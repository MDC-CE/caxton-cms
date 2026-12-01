import { createContext, useContext, type ReactNode } from "react";
import type { NavbarBreadcrumbItem, NavbarCta } from "@/lib/navbarChrome";

export type PageChromeValue = {
  breadcrumbs: NavbarBreadcrumbItem[];
  navbarCta: NavbarCta | null;
};

const defaultValue: PageChromeValue = {
  breadcrumbs: [],
  navbarCta: null,
};

const PageChromeContext = createContext<PageChromeValue>(defaultValue);

export function PageChromeProvider({
  children,
  value,
}: {
  children: ReactNode;
  value: Partial<PageChromeValue> | null | undefined;
}) {
  const merged: PageChromeValue = {
    breadcrumbs: value?.breadcrumbs ?? defaultValue.breadcrumbs,
    navbarCta: value?.navbarCta ?? defaultValue.navbarCta,
  };
  return <PageChromeContext.Provider value={merged}>{children}</PageChromeContext.Provider>;
}

export function usePageChrome(): PageChromeValue {
  return useContext(PageChromeContext);
}

export function usePageChromeOptional(): PageChromeValue | null {
  return useContext(PageChromeContext);
}
