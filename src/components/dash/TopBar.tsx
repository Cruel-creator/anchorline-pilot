import Link from "next/link";
import { NavLinks } from "./NavLinks";

// Shared top bar for every page: wordmark, PAPER TRADING badge and the view tabs. Per-page freshness stamps live in PageShell.
export function TopBar() {
  return (
    <header className="border-b border-line bg-card">
      <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-4 gap-y-1 px-4 pt-2 sm:px-6">
        <Link href="/" className="flex items-baseline gap-2 py-1">
          <span className="font-serif text-lg font-semibold tracking-tight text-ink">Anchorline</span>
          <span className="text-sm font-medium text-accent">Pilot</span>
        </Link>
        <span
          className="rounded border border-accent-2/40 bg-accent-2-soft px-1.5 py-0.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-accent-2"
          title="All trades are on a paper (simulated) account. No real money."
        >
          Paper trading
        </span>
      </div>
      <div className="mx-auto w-full max-w-7xl px-2 sm:px-5">
        <NavLinks />
      </div>
    </header>
  );
}
