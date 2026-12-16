"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export const NAV: ReadonlyArray<{ href: string; label: string }> = [
  { href: "/owner", label: "Owner" },
  { href: "/karthik", label: "Karthik" },
  { href: "/family", label: "Family" },
  { href: "/trades", label: "Trades" },
  { href: "/reports/latest", label: "Reports" },
  { href: "/costs", label: "Costs" },
  { href: "/compliance", label: "Compliance" },
  { href: "/", label: "Status" },
];

function isActive(path: string, href: string): boolean {
  if (href === "/") return path === "/";
  if (href === "/reports/latest") return path.startsWith("/reports");
  return path === href || path.startsWith(`${href}/`);
}

// The only client code in the shell: it highlights the current view. Everything else is server-rendered.
export function NavLinks() {
  const path = usePathname() ?? "/";
  return (
    <nav aria-label="Views" className="-mb-px flex gap-1 overflow-x-auto whitespace-nowrap">
      {NAV.map((n) => {
        const active = isActive(path, n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={`border-b-2 px-3 py-2 text-sm font-medium ${active ? "border-accent text-accent" : "border-transparent text-muted hover:text-ink"}`}
          >
            {n.label}
          </Link>
        );
      })}
    </nav>
  );
}
