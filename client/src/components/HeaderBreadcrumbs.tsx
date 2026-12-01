import { InternalLink } from "@/components/InternalLink";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import type { NavbarBreadcrumbItem } from "@/lib/navbarChrome";
import { cn } from "@/lib/utils";

export function HeaderBreadcrumbs({
  items,
  className,
}: {
  items: NavbarBreadcrumbItem[];
  className?: string;
}) {
  if (!items.length) return null;

  return (
    <Breadcrumb className={cn("min-w-0 flex-1", className)} data-testid="header-breadcrumbs">
      <BreadcrumbList className="flex-nowrap gap-1.5 overflow-hidden text-xs sm:gap-2">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <span key={`${item.label}-${index}`} className="contents">
              {index > 0 && <BreadcrumbSeparator className="shrink-0" />}
              <BreadcrumbItem className="min-w-0">
                {isLast || !item.url ? (
                  <BreadcrumbPage className="truncate max-w-[14rem] lg:max-w-[22rem]">
                    {item.label}
                  </BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <InternalLink href={item.url} className="truncate max-w-[10rem]">
                      {item.label}
                    </InternalLink>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </span>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
