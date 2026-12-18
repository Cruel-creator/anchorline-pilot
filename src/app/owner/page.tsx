import Link from "next/link";
import { DbDown } from "@/components/dash/DbDown";
import { HeroChart, RangeChips } from "@/components/dash/Hero";
import { PctPnl, Pnl, Unavailable } from "@/components/dash/ui";
import { loadCore } from "@/lib/dash/core";
import { shortDate } from "@/lib/dash/fmt";
import { dec } from "@/lib/dash/num";
import { filterSeries, parseRange } from "@/lib/dash/range";
import { formatEtIst, formatUsd } from "@/lib/public/format";
import { COMPLETED_TARGET } from "@/lib/public/scoreboard";
import { STARTING_NAV } from "@/lib/reports/facts";

export const dynamic = "force-dynamic";
export const metadata = {title:"Portfolio · Anchorline", robots:{index:false}};

export default async function OwnerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const range = parseRange(await searchParams);
  const core = await loadCore();
  if (!core) return <DbDown title="Portfolio" />;
  const { returns, positions, stats, board, account } = core;
  const series = filterSeries(core.series, range, core.todayEt);
  const nav = dec(returns.nav);
  const cash = dec(account?.cash);
  const share = cash && nav?.gt(0) ? cash.div(nav).times(100).toNumber() : null;
  const stamp = formatEtIst(core.asOf);
  return <main data-view="owner" className="al-overview">
    <div className="al-split">
      <h1>Portfolio value</h1>
      {account && <time title={stamp.both} dateTime={core.asOf.toISOString()}>{stamp.et}</time>}
    </div>
    <div className="al-balance">{returns.nav ? formatUsd(returns.nav) : "—"}</div>
    {account ? <p className="al-change"><Pnl v={returns.pnlVsStart} pct={returns.returnFraction}/> <span>since start</span></p> : <Unavailable/>}
    {series.length >= 2 ? <section className="al-chart">
      <div className="al-split"><span>Portfolio history</span><RangeChips base="/owner" range={range}/></div>
      <HeroChart points={series} baseline={Number(STARTING_NAV)} label="Portfolio value in USD by date" note="Dashed line shows the $100,000 starting value."/>
    </section> : share !== null && cash && nav && share >= 0 && share <= 100 ?
      <section className="al-allocation" aria-label="Portfolio allocation">
        <div className="al-split"><span>Cash <b>{formatUsd(cash.toFixed(2))}</b></span><span>Invested <b>{formatUsd(nav.minus(cash).toFixed(2))}</b></span></div>
        <div className="al-track"><div style={{width:share+"%"}}/></div>
        <p>Performance history appears after two dated valuations.</p>
      </section> : null}
    <div className="al-summary">
      <div>Cash <strong>{share === null ? "—" : share.toFixed(1)+"%"}</strong></div>
      <Link href="/compliance">Pilot trades <strong>{stats.n} / {COMPLETED_TARGET} closed</strong></Link>
      <Link href="/compliance">Risk checks <strong className={board.overall === "pass" ? "text-accent" : "text-warn"}>{board.overall === "pass" ? "Passed" : board.overall === "fail" ? "Breach" : "Unverified"} ›</strong></Link>
    </div>
    <div className="al-split al-heading"><h2>Open holdings</h2><Link href="/trades">All trades →</Link></div>
    {positions.length ? <table className="al-table">
      <thead><tr><th>Symbol</th><th>Open P&amp;L</th><th>Return</th><th>Planned exit</th><th aria-label="Details"/></tr></thead>
      <tbody>{positions.map(p => <tr key={p.tradeId}>
        <td><Link href={`/trades/${p.tradeId}`}>{p.symbol}</Link></td>
        <td><Pnl v={p.pnl}/></td><td><PctPnl v={p.pnlPct}/></td>
        <td>{p.overdue ? <strong className="text-neg">Overdue</strong> : p.plannedExitDate ? shortDate(p.plannedExitDate).slice(4) : "—"}</td><td aria-hidden="true">›</td>
      </tr>)}</tbody>
    </table> : <p className="py-6 text-muted">No open holdings in the trade ledger.</p>}
    <footer className="al-split"><span>USD · Paper account</span><Link href="/activity">Recent activity →</Link></footer>
  </main>;
}
