import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { DbDown } from "@/components/dash/DbDown";
import { TradeTraceView } from "@/components/dash/TradeTraceView";
import { PageShell } from "@/components/dash/ui";
import { addDays } from "@/lib/dash/core";
import { loadSessionsSafely } from "@/lib/dash/book";
import { etDateOf } from "@/lib/public/format";
import { isTradeId, loadTradeTrace, type TraceView } from "@/lib/public/trades";

// Public trade permalink (DASH-02, D-04, D-16). Read-only. A malformed id 404s before any database call; this page
// makes no Alpaca call. Rendered from the whitelisted view only.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Trade trace - Anchorline Pilot", robots: { index: false } };

export default async function TradePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isTradeId(id)) notFound();
  const now = new Date();
  let view: TraceView | null;
  try {
    const db = getDb();
    const today = etDateOf(now);
    const sessions = await loadSessionsSafely(db, addDays(today, -14), addDays(today, 21));
    view = await loadTradeTrace({ db, sessions, now }, id);
  } catch {
    // No error detail leaves the server.
    return <DbDown title="Trade trace" />;
  }
  if (!view) notFound();
  return (
    <PageShell dataView="trade" title="Trade trace" lede="Why the bot made this trade, step by step, with the source." asOf={now} now={now} width="narrow">
      <p className="mb-4 text-sm">
        <Link href="/trades" className="text-accent underline underline-offset-2">
          All trades
        </Link>
      </p>
      <TradeTraceView view={view} />
    </PageShell>
  );
}
