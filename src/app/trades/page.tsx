import type { Metadata } from "next";
import { getDb } from "@/db/client";
import { BlotterFilters } from "@/components/dash/Blotters";
import { ComplianceScoreboard } from "@/components/dash/ComplianceScoreboard";
import { DbDown } from "@/components/dash/DbDown";
import { TradeListTable } from "@/components/dash/TradeListTable";
import { Card, PageShell } from "@/components/dash/ui";
import { filterTrades, parseBlotterQuery } from "@/lib/dash/blotter";
import { loadCore } from "@/lib/dash/core";
import { safeHttpUrl } from "@/lib/public/format";
import { loadTradeList } from "@/lib/public/trades";

// Public trade list with filters and the compliance scoreboard. Read-only; filters are plain links.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Trades - Anchorline Pilot", robots: { index: false } };

export default async function TradesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = parseBlotterQuery(await searchParams);
  const core = await loadCore();
  if (!core) return <DbDown title="Trades" />;
  const all = await loadTradeList({ db: getDb() }).catch(() => []);
  const rows = filterTrades(all, query);
  // Links come from the already-loaded records (safe http and https only).
  const links = new Map(core.trades.map((t) => [t.id, safeHttpUrl(t.url)]));
  return (
    <PageShell dataView="trades" title="Holdings" lede="Open and closed trades, newest first. Select a symbol to see the original news and decision." asOf={core.asOf} now={core.now}>
      <Card className="mt-4" title="All trades" aside={`${rows.length} shown of ${all.length}`}>
        <BlotterFilters base="/trades" q={query} rows={all} />
        <TradeListTable rows={rows} links={links} emptyText={all.length > 0 ? "No trade matches these filters." : undefined} />
      </Card>
      <div className="mt-6"><ComplianceScoreboard board={core.board} cash={core.account?.cash} compact /></div>
    </PageShell>
  );
}
