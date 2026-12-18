import { TradePhoto } from "@/components/dash/TradePhoto";
import { Suspense } from "react";
import { TradePrice } from "@/components/dash/TradePrice";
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
// uses read-only market history after validating the public trade.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Trade trace - Anchorline Pilot", robots: { index: false } };

export default async function TradePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{panel?:string}> }) {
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
  const content = <>
    <Suspense fallback={<p>Loading share prices…</p>}><TradePrice view={view}/></Suspense>
    <TradeTraceView view={view} photo={<Suspense fallback={null}><TradePhoto url={view.news.url}/></Suspense>} />
  </>;
  if ((await searchParams).panel==="1") return <main className="stock-embed">{content}</main>;
  return (
    <PageShell dataView="trade" title="Trade details" asOf={now} now={now} width="narrow">
      <p className="mb-4 text-sm">
        <Link href="/trades" className="text-accent underline underline-offset-2">
          ← Back to holdings
        </Link>
      </p>
      {content}
    </PageShell>
  );
}
