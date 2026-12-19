import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db/client";
import { BarChart } from "@/components/dash/charts";
import { DbDown } from "@/components/dash/DbDown";
import { Card, Empty, Kpi, PageShell, Unavailable } from "@/components/dash/ui";
import { loadDaily, loadTrades, loadUsage, type DailyRec, type UsageRec } from "@/lib/dash/book";
import { COST_METHOD, computeCosts } from "@/lib/dash/costs";
import { clip, shortDate, usd4 } from "@/lib/dash/fmt";
import { dec } from "@/lib/dash/num";
import { formatPct, formatSignedUsd } from "@/lib/public/format";

// Cost-per-trade page (12.6): what the AI and infrastructure spend buys, per trade, day and week.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Costs - Anchorline Pilot", robots: { index: false } };

export default async function CostsPage() {
  const now = new Date();
  let data: { costs: ReturnType<typeof computeCosts>; usageOk: boolean } | null = null;
  try {
    const db = getDb();
    const [trades, daily, usage] = await Promise.all([
      loadTrades(db),
      loadDaily(db).catch(() => [] as DailyRec[]),
      loadUsage(db, 90).catch(() => null as UsageRec[] | null),
    ]);
    data = { costs: computeCosts(trades, usage ?? [], daily), usageOk: usage !== null };
  } catch {
    data = null;
  }
  if (!data) return <DbDown title="Costs" />;
  const { costs, usageOk } = data;
  const days = costs.perDay.slice(-14);
  const bars = days.map((d) => ({ label: d.key, value: Number(d.total) }));

  return (
    <PageShell dataView="costs" title="Cost per trade" lede="What the AI and infrastructure spend comes to, and what it bought." asOf={now} now={now}>
      {usageOk ? null : <Unavailable what="The AI cost ledger" />}
      <p data-method className="mb-4 rounded-md bg-zinc-50 px-3 py-2 text-xs text-muted">
        <span className="font-semibold text-ink">Method.</span> {COST_METHOD}
      </p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Total spend" tip="All AI and estimated infrastructure cost recorded in the last 90 days." value={usd4(costs.totalCost)} />
        <Kpi label="Per completed trade" tip="Total spend divided by trades that were bought and sold." value={costs.costPerCompleted ? usd4(costs.costPerCompleted) : "—"} sub={`${costs.completed} completed`} />
        <Kpi
          label="Cost vs profit"
          tip="Total spend as a share of total realised profit. Shown only while the pilot is in profit."
          value={costs.costPctOfTotalPnl ? formatPct(costs.costPctOfTotalPnl).replace("+", "") : "—"}
          sub={costs.costPctOfTotalPnl ? "of realised profit" : "needs a net profit"}
        />
        <Kpi label="Not tied to a trade" tip="AI spend on articles the bot skipped, reports and emails. It is shared across the day's trades." value={usd4(costs.unattributed)} />
      </div>

      <Card className="mt-4" title="Spend per day" aside="last 14 days">
        <BarChart bars={bars} label="Total daily AI and infrastructure cost in dollars" fmt={(n) => `$${n.toFixed(2)}`} />
      </Card>

      <details className="more-data"><summary>Explore daily, weekly and per-trade costs</summary>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Per day">
          {costs.perDay.length === 0 ? (
            <Empty>No AI usage recorded yet.</Empty>
          ) : (
            <div className="scroll-y">
              <table className="dtable" data-table="cost-days">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th className="num">AI</th>
                    <th className="num">Infra (est.)</th>
                    <th className="num">Total</th>
                    <th className="num">Tokens</th>
                    <th className="num">Trades</th>
                  </tr>
                </thead>
                <tbody>
                  {[...costs.perDay].reverse().map((d) => (
                    <tr key={d.key}>
                      <td>{shortDate(d.key)}</td>
                      <td className="num">{usd4(d.llm)}</td>
                      <td className="num">{usd4(d.infra)}</td>
                      <td className="num font-semibold">{usd4(d.total)}</td>
                      <td className="num">{d.tokens.toLocaleString("en-US")}</td>
                      <td className="num">{d.tradesOpened}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Per week" aside="weeks start Monday">
          {costs.perWeek.length === 0 ? (
            <Empty>No AI usage recorded yet.</Empty>
          ) : (
            <table className="dtable" data-table="cost-weeks">
              <thead>
                <tr>
                  <th>Week of</th>
                  <th className="num">AI</th>
                  <th className="num">Infra (est.)</th>
                  <th className="num">Total</th>
                  <th className="num">Trades</th>
                </tr>
              </thead>
              <tbody>
                {[...costs.perWeek].reverse().map((w) => (
                  <tr key={w.key}>
                    <td>{shortDate(w.key)}</td>
                    <td className="num">{usd4(w.llm)}</td>
                    <td className="num">{usd4(w.infra)}</td>
                    <td className="num font-semibold">{usd4(w.total)}</td>
                    <td className="num">{w.tradesOpened}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <Card className="mt-4" title="Per trade" tip="Direct = AI spend tied to the trade's own news item. Shared = its slice of the day's other AI spend. Infra = its slice of the day's estimated hosting cost.">
        {costs.perTrade.length === 0 ? (
          <Empty>No trades yet. The bot trades only when a specific news event clears the bar, so there is no per-trade cost to show.</Empty>
        ) : (
          <div className="scroll-x">
            <table className="dtable" data-table="cost-trades">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Symbol</th>
                  <th>News</th>
                  <th className="num">Direct AI</th>
                  <th className="num">Shared AI</th>
                  <th className="num">Infra</th>
                  <th className="num">Total</th>
                  <th className="num">P&amp;L</th>
                  <th className="num">Cost % of P&amp;L</th>
                  <th>Trace</th>
                </tr>
              </thead>
              <tbody>
                {costs.perTrade.map((t) => (
                  <tr key={t.tradeId}>
                    <td>{shortDate(t.day)}</td>
                    <td className="font-semibold">{t.symbol}</td>
                    <td className="wrap">{clip(t.headline, 70) || "(no headline)"}</td>
                    <td className="num">{usd4(t.direct)}</td>
                    <td className="num">{usd4(t.sharedLlm)}</td>
                    <td className="num">{usd4(t.infra)}</td>
                    <td className="num font-semibold">{usd4(t.total)}</td>
                    <td className="num">{t.pnl && dec(t.pnl) ? formatSignedUsd(t.pnl) : "open"}</td>
                    <td className="num">{t.costPctOfPnl ? formatPct(t.costPctOfPnl).replace("+", "") : "—"}</td>
                    <td>
                      <Link href={`/trades/${t.tradeId}`} className="text-accent underline underline-offset-2">
                        Trace
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      </details>
    </PageShell>
  );
}
