import { dec } from "@/lib/dash/num";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatEtIst, formatPct, formatQty, formatSignedUsd, formatUsd } from "@/lib/public/format";
import type { OpenLine, ReportFacts, TradeLine } from "@/lib/reports/facts";
import { exitReasonLabel, safeHref } from "@/lib/reports/render";

// Read-only sections of the pre-open report, rendered from validated facts only (D-15). No database id, address,
// token or raw JSON is printed; React escapes every string and only http and https links are emitted.
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <details data-section={id} className="report-section">
      <summary>{title}</summary>
      <div className="mt-3 space-y-3 text-sm">{children}</div>
    </details>
  );
}

const Empty = ({ children = "None since the last report." }: { children?: string }) => <p className="text-zinc-500">{children}</p>;

function TradeCard({ t, extra }: { t: TradeLine | OpenLine; extra?: ReactNode }) {
  const href = safeHref(t.newsUrl);
  const qty = t.qty !== null ? formatQty(t.qty) : null;
  return (
    <li data-trade-line className="rounded border border-zinc-200 p-3">
      <p className="font-medium">
        <span className="text-teal-800">{t.symbol}</span>{" "}
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
            {t.headline ?? "(no headline stored)"}
          </a>
        ) : (
          <span>{t.headline ?? "(no headline stored)"}</span>
        )}
      </p>
      <p className="mt-1 text-zinc-700">Why: {t.rationale}</p>
      <p className="mt-1 text-zinc-600">
        {qty ? `${qty} shares` : "Quantity not recorded"}
        {t.entryPrice !== null ? ` bought at ${formatUsd(t.entryPrice)}` : ""}
        {t.exitPrice !== null ? `, sold at ${formatUsd(t.exitPrice)}` : ""}
        {t.exitReason !== null || t.exitAt !== null ? ` (${exitReasonLabel(t.exitReason, t.breach)})` : ""}
        {t.pnl !== null ? `. P&L ${formatSignedUsd(t.pnl)}${t.pnlPct !== null ? ` (${formatPct(t.pnlPct)})` : ""}` : ""}
      </p>
      {extra}
      <p className="mt-1">
        <Link prefetch={false} href={`/trades/${t.tradeId}`} className="text-teal-700 underline underline-offset-2">
          Full trace
        </Link>
      </p>
    </li>
  );
}

function TradeList({ lines, omitted }: { lines: TradeLine[]; omitted: number }) {
  if (lines.length === 0) return <Empty />;
  return (
    <>
      <ul className="space-y-3">
        {lines.map((t) => (
          <TradeCard key={t.tradeId} t={t} />
        ))}
      </ul>
      {omitted > 0 ? (
        <p className="text-zinc-500">
          and {omitted} more.{" "}
          <Link href="/trades" className="text-teal-700 underline underline-offset-2">
            See all trades
          </Link>
        </p>
      ) : null}
    </>
  );
}

export function ReportSections({ facts }: { facts: ReportFacts }) {
  const account=facts.account;
  const cash=dec(account?.cash);
  const equity=dec(account?.equity);
  const share=cash && equity?.gt(0) && cash.gte(0) && cash.lte(equity) ? cash.div(equity).times(100).toFixed(1) : null;
  const sold=facts.sold.filter(t=>dec(t.pnl)).sort((a,b)=>Number(b.pnl)-Number(a.pnl));
  const peak=Math.max(0.01,...sold.map(t=>Math.abs(Number(t.pnl))));
  const quiet = facts.bought.length === 0 && facts.sold.length === 0;
  return (
    <>
      <section className="report-visual" data-section="portfolio">
        {account ? <div data-portfolio>
          <h3>Portfolio at report time</h3>
          <strong>{formatUsd(account.equity)}</strong>
          <p>{formatSignedUsd(account.pnlVsStart)} ({formatPct(account.returnPct)}) since start</p>
          {share !== null && <>
            <div className="fund-track" aria-hidden="true"><i style={{width:share+"%"}}/></div>
            <div className="fund-legend"><span>Invested {(100-Number(share)).toFixed(1)}%</span><span>Cash {share}%</span></div>
          </>}
          <small>{formatUsd(account.cash)} cash · {account.openPositions} open positions</small>
        </div> : <p data-portfolio-unavailable>Account snapshot unavailable.</p>}
        <div className="report-sales">
          <h3>Gains and losses on sales</h3>
          <small>Since the previous market open · USD</small>
          {sold.map(t=><Link key={t.tradeId} prefetch={false} href={`/trades/${t.tradeId}`}>
            <b>{t.symbol}</b><span aria-hidden="true"><i style={{width:Math.abs(Number(t.pnl))/peak*50+"%",left:Number(t.pnl)>=0?"50%":undefined,right:Number(t.pnl)<0?"50%":undefined,background:Number(t.pnl)<0?"#b75237":"#157257"}}/></span>
            {formatSignedUsd(t.pnl!)}
          </Link>)}
          {!sold.length && <p>{quiet ? "No purchases or sales in this period." : facts.sold.length ? "Sale results unavailable." : "No sales in this period."}</p>}
          {facts.truncated.sold>0 && <small>{facts.truncated.sold} additional sales omitted.</small>}
        </div>
      </section>
      <h3 className="report-sub">Trade records</h3>
      <Section id="bought" title={`Bought since the previous open (${facts.bought.length + facts.truncated.bought})`}>
        <TradeList lines={facts.bought} omitted={facts.truncated.bought} />
      </Section>
      <Section id="sold" title={`Sold since the previous open (${facts.sold.length + facts.truncated.sold})`}>
        <TradeList lines={facts.sold} omitted={facts.truncated.sold} />
      </Section>
      <Section id="open" title={`Open positions (${facts.open.length})`}>
        {facts.open.length === 0 ? (
          <Empty>No open positions.</Empty>
        ) : (
          <ul className="space-y-3">
            {facts.open.map((t) => (
              <TradeCard
                key={t.tradeId}
                t={t}
                extra={
                  <>
                    <p className="mt-1 text-zinc-700" data-day-of-hold>
                      Day {t.dayK} of {t.dayN}. Planned exit {t.plannedExitDate ?? "not set"}, hard deadline {t.exitByDate ?? "not set"}.
                    </p>
                    <p className="mt-1 text-zinc-600">
                      {t.marketValue !== null
                        ? `Market value ${formatUsd(t.marketValue)}${t.unrealizedPnl !== null ? `, unrealised ${formatSignedUsd(t.unrealizedPnl)}${t.unrealizedPct !== null ? ` (${formatPct(t.unrealizedPct)})` : ""}` : ""}`
                        : "Market value unavailable"}
                    </p>
                  </>
                }
              />
            ))}
          </ul>
        )}
      </Section>
      <Section id="earlier" title="Earlier outcomes">
        <p className="text-zinc-700">
          Completed trades: {facts.closedTotals.completedTrades}, wins: {facts.closedTotals.wins}, realised P&amp;L{" "}
          {formatSignedUsd(facts.closedTotals.realizedPnlTotal)}.
        </p>
        <TradeList lines={facts.earlier} omitted={facts.truncated.earlier} />
      </Section>
      <Section id="rules" title={`Rule changes (${facts.ruleChanges.length})`}>
        {facts.ruleChanges.length === 0 ? (
          <Empty />
        ) : (
          <ul className="space-y-2">
            {facts.ruleChanges.map((r) => (
              <li key={r.version}>
                Version {r.version}, effective {formatEtIst(new Date(r.effectiveFrom)).et}
                {r.changedKeys.length ? `, changed: ${r.changedKeys.join(", ")}` : ""}.
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section id="activity" title="Research activity">
        <p className="text-zinc-700">
          Since the previous open: {facts.activity.articlesStored} articles stored, {facts.activity.judgements} judgements ({facts.activity.buyJudgements} buy),{" "}
          {facts.activity.signalsQueued} signals queued.
        </p>
      </Section>
    </>
  );
}
