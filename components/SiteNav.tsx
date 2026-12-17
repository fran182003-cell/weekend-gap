"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export const NAV_LINKS = [
  { href: "/", label: "Desk" },
  { href: "/wallet", label: "Wallet" },
  { href: "/methodology", label: "Methodology" },
] as const;

function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" || pathname.startsWith("/t/") : pathname.startsWith(href);
}

/** Static fallback (no active state) for prerendering under cacheComponents. */
export function SiteNavFallback() {
  return <SiteNavLinks pathname="" />;
}

export function SiteNav() {
  const pathname = usePathname();
  return <SiteNavLinks pathname={pathname} />;
}

function SiteNavLinks({ pathname }: { pathname: string }) {
  return (
    <nav aria-label="Main" className="flex items-center gap-1 text-sm">
      {NAV_LINKS.map((l) => {
        const active = isActive(pathname, l.href);
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? "page" : undefined}
            className={`rounded px-2.5 py-1 transition-colors ${
              active ? "bg-foreground/10 text-foreground" : "text-muted hover:text-foreground"
            }`}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
