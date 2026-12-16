import Link from "next/link";
import type { ReactNode } from "react";
import { formatEtIst, formatPct, formatQty, formatSignedUsd, formatUsd } from "@/lib/public/format";
import type { OpenLine, ReportFacts, TradeLine } from "@/lib/reports/facts";
import { exitReasonLabel, safeHref } from "@/lib/reports/render";

// Read-only sections of the pre-open report, rendered from validated facts only (D-15). No database id, address,
// token or raw JSON is printed; React escapes every string and only http and https links are emitted.
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section data-section={id} className="mt-8">
      <h3 className="border-b border-zinc-200 pb-1 text-base font-semibold text-teal-800">{title}</h3>
      <div className="mt-3 space-y-3 text-sm">{children}</div>
    </section>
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
        <Link href={`/trades/${t.tradeId}`} className="text-teal-700 underline underline-offset-2">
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
  const quiet = facts.bought.length === 0 && facts.sold.length === 0;
  return (
    <>
      <Section id="portfolio" title="Portfolio">
        {facts.account ? (
          <dl data-portfolio className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
            <dt className="text-zinc-500">Portfolio value</dt>
            <dd className="font-medium">{formatUsd(facts.account.equity)}</dd>
            <dt className="text-zinc-500">Against the {formatUsd(facts.account.startingNav)} start</dt>
            <dd>
              {formatSignedUsd(facts.account.pnlVsStart)} ({formatPct(facts.account.returnPct)})
            </dd>
            <dt className="text-zinc-500">Cash</dt>
            <dd>{formatUsd(facts.account.cash)}</dd>
            <dt className="text-zinc-500">Open positions</dt>
            <dd>{facts.account.openPositions}</dd>
          </dl>
        ) : (
          <p data-portfolio-unavailable className="text-zinc-600">
            Portfolio value was unavailable when this report was built.
          </p>
        )}
        {quiet ? <p className="text-zinc-700">No trades were opened or closed since the previous session&apos;s open.</p> : null}
      </Section>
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
      <Section id="rules" title="Rule changes">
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
