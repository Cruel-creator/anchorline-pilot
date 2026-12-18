import { DbDown } from "@/components/dash/DbDown";
import { HeroChart, RangeChips } from "@/components/dash/Hero";
import { Portfolio } from "@/components/dash/Portfolio";
import { loadCore } from "@/lib/dash/core";
import { inPilot } from "@/lib/dash/pilot";
import { isCompleted } from "@/lib/dash/metrics";
import { filterSeries, parseRange } from "@/lib/dash/range";
import { etDateOf, formatEtIst } from "@/lib/public/format";
import { COMPLETED_TARGET } from "@/lib/public/scoreboard";
import { STARTING_NAV } from "@/lib/reports/facts";

export const dynamic = "force-dynamic";
export const metadata = {title:"Portfolio · Anchorline", robots:{index:false}};

export default async function OwnerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const range = parseRange(await searchParams);
  const core = await loadCore();
  if (!core) return <DbDown title="Portfolio" />;
  const { returns, positions, board, account } = core;
  const series = filterSeries(core.series, range, core.todayEt);
  const closed = core.trades.filter(t => isCompleted(t) && inPilot(
    t.entryAt && etDateOf(t.entryAt), t.exitAt && etDateOf(t.exitAt)
  ));
  return <Portfolio
    nav={returns.nav} change={returns.pnlVsStart} rate={returns.returnFraction}
    cash={account?.cash ?? null} timestamp={account ? formatEtIst(account.asOf).et : null}
    target={COMPLETED_TARGET} risk={board.overall}
    open={positions.map(p => ({
      id:p.tradeId, symbol:p.symbol, state:"Open", closed:false, qty:p.qty, entry:p.entry, price:p.last,
      pnl:p.pnl, pct:p.pnlPct, planned:p.plannedExitDate, overdue:p.overdue, sector:p.sector, value:p.marketValue
    }))}
    closed={closed.map(t=>({
      id:t.id, symbol:t.symbol, state:"Closed", closed:true, qty:t.qty, entry:t.avgEntry, price:t.avgExit,
      pnl:t.realizedPnl, pct:t.realizedPnlPct, sector:t.sector, value:null, headline:t.headline
    }))}>
    {series.length>=2 && <details className="folio-history" open={range!=="all"}>
      <summary>Portfolio history</summary>
      <RangeChips base="/owner" range={range}/>
      <HeroChart points={series} baseline={Number(STARTING_NAV)} label="Portfolio value by date"/>
    </details>}
  </Portfolio>;
}
