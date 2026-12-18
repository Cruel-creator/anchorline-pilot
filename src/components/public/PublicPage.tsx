import Link from "next/link";
import type { ReactNode } from "react";
import { formatEtIst } from "@/lib/public/format";

// Shared frame for every public, read-only view (DASH-05, D-04). Server component, no client JavaScript.
// The footer always carries a data-freshness stamp in ET and IST. Light, calm, one teal accent, tabular numerals.
export function PublicPage({
  title,
  width = "narrow",
  asOf,
  children,
}: {
  title: string;
  width?: "narrow" | "wide";
  asOf: Date;
  children?: ReactNode;
}) {
  const stamp = formatEtIst(asOf);
  return (
    <div className="flex min-h-screen flex-1 flex-col bg-white text-zinc-900 [font-variant-numeric:tabular-nums]">
      <header className="border-b border-zinc-200">
        <div className={`mx-auto flex w-full items-baseline justify-between gap-4 px-6 py-4 ${width === "wide" ? "max-w-5xl" : "max-w-2xl"}`}>
          <h1 className="text-xl font-semibold tracking-tight text-teal-800">{title}</h1>
          <Link href="/status" className="text-sm text-teal-700 underline-offset-2 hover:underline">
            Status
          </Link>
        </div>
      </header>
      <main className={`mx-auto w-full flex-1 px-6 py-8 ${width === "wide" ? "max-w-5xl" : "max-w-2xl"}`}>{children}</main>
      <footer className="border-t border-zinc-200">
        <p
          data-freshness={asOf.toISOString()}
          className={`mx-auto w-full px-6 py-4 text-xs text-zinc-500 ${width === "wide" ? "max-w-5xl" : "max-w-2xl"}`}
        >
          Data as of {stamp.both}. Read-only view of a paper-trading pilot.
        </p>
      </footer>
    </div>
  );
}
