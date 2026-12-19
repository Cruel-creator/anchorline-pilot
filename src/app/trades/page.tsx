import { prices } from "@/lib/dash/markets";
import type { Metadata } from "next";
import { getDb } from "@/db/client";
import { BlotterFilters } from "@/components/dash/Blotters";
import { ComplianceScoreboard } from "@/components/dash/ComplianceScoreboard";
import { DbDown } from "@/components/dash/DbDown";
import { StockTable } from "@/components/dash/StockTable";
import { Card, PageShell } from "@/components/dash/ui";
import { filterTrades, parseBlotterQuery } from "@/lib/dash/blotter";
import { loadCore } from "@/lib/dash/core";
import { Empty } from "@/components/dash/ui";
import { loadTradeList } from "@/lib/public/trades";

// Public trade list with filters and the compliance scoreboard. Read-only; filters are plain links.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Trades - Anchorline Pilot", robots: { index: false } };

export default async function TradesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = parseBlotterQuery(await searchParams);
  const core = await loadCore();
  if (!core) return <DbDown title="Trades" />;
  const all = await loadTradeList({ db: getDb() }).catch(() => null);
  if (!all) return <DbDown title="Holdings" />
  const rows = filterTrades(all, query);
  const trends=await prices(all.map(t=>t.symbol));
  const positions = new Map(core.positions.map(p => [p.tradeId,p]));
  const exits = new Map(core.trades.map(t => [t.id,t.avgExit]));
  return (
    <PageShell dataView="trades" title="Holdings" lede="Select a ticker to explore the price chart, buy and sell history, and original news." asOf={core.asOf} now={core.now}>
      <Card className="mt-4" title="Trades">
        <details className="more-data" open={!!(query.source || query.catalyst || query.status!=="all")}><summary>Filter by status, news source or event</summary><BlotterFilters base="/trades" q={query} rows={all} /></details>
        {rows.length ? <StockTable rows={rows.map(r => {
          const p = positions.get(r.tradeId);
          const closed = r.status === "closed";
          return {
            trend:trends[r.symbol], headline:r.headline, id:r.tradeId, symbol:r.symbol, state:r.statusLabel, closed, qty:p?.qty ?? r.qty,
            entry:r.avgEntry, price:closed ? exits.get(r.tradeId) ?? null : p?.last ?? null,
            pnl:closed ? r.realizedPnl : p?.pnl ?? null, pct:closed ? r.realizedPnlPct : p?.pnlPct ?? null,
          };
        })}/> : <Empty>{all.length ? "No trades match the filters." : "No trades to display."}</Empty>}
        <p className="mt-4 text-xs text-muted">Mini charts show available Dec 7–18 IEX closing prices. Quantity shows shares remaining for open trades and shares bought for closed trades.</p>
      </Card>
      <div className="mt-6"><ComplianceScoreboard board={core.board} cash={core.account?.cash} compact /></div>
    </PageShell>
  );
}
