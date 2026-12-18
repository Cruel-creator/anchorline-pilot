import { PilotProgress } from "@/components/dash/PilotProgress";
import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db/client";
import { AlertsBanner, DecisionsList, FunnelStrip, RulesPanel, TrustTable } from "@/components/dash/Panels";
import { BlotterFilters, PositionsTable, TradeBlotter, type BlotterRow } from "@/components/dash/Blotters";
import { ComplianceScoreboard } from "@/components/dash/ComplianceScoreboard";
import { DbDown } from "@/components/dash/DbDown";
import { ExitsTimeline } from "@/components/dash/ExitsTimeline";
import { BarChart, HBars, LineChart } from "@/components/dash/charts";
import { Card, Kpi, PageShell, PctPnl, Pnl, Unavailable } from "@/components/dash/ui";
import { buildAlerts } from "@/lib/dash/alerts";
import { filterTrades, parseBlotterQuery } from "@/lib/dash/blotter";
import {
  loadCooldowns,
  loadDecisions,
  loadFunnel,
  loadRules,
  loadTrust,
  loadUsage,
  type CooldownView,
  type DecisionView,
  type Funnel,
  type RulesPanel as RulesData,
  type TrustRowView,
  type UsageRec,
} from "@/lib/dash/book";
import { computeCosts, costOnDay } from "@/lib/dash/costs";
import { loadCore } from "@/lib/dash/core";
import { etDayStart, usd0, usd4 } from "@/lib/dash/fmt";
import { catalystStats, dailyPnlBars, sectorExposure } from "@/lib/dash/metrics";
import { dec } from "@/lib/dash/num";
import { parseSort, sortRows, stopDistance, type Sortable } from "@/lib/dash/sort";
import { JOB_SCHEDULES } from "@/lib/jobs/schedules";
import { formatPct } from "@/lib/public/format";
import { COMPLETED_TARGET } from "@/lib/public/scoreboard";
import { STARTING_NAV } from "@/lib/reports/facts";
import { buildStatusView, createDbStatusSource, type JobHealth } from "@/lib/status/viewModel";

// Karthik: the investment head's desk view. Dense, read-only, server-rendered.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Desk view - Anchorline Pilot", robots: { index: false } };

async function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

export default async function KarthikPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const query = parseBlotterQuery(sp);
  const sort = parseSort(sp);
  const core = await loadCore();
  if (!core) return <DbDown title="Desk view" />;
  const db = getDb();
  const [usage, funnel, decisions, rules, trust, cooldowns, jobs] = await Promise.all([
    safe<UsageRec[] | null>(loadUsage(db, 30), null),
    safe<Funnel | null>(loadFunnel(db, etDayStart(core.todayEt)), null),
    safe<DecisionView[] | null>(loadDecisions(db, false, 50), null),
    safe<RulesData | null>(loadRules(db), null),
    safe<TrustRowView[]>(loadTrust(db), []),
    safe<CooldownView[]>(loadCooldowns(db), []),
    safe<JobHealth[] | null>(
      createDbStatusSource(db)
        .latestRuns()
        .then((rows) => buildStatusView(rows, JOB_SCHEDULES).jobs),
      null,
    ),
  ]);

  const { returns, risk, stats, positions } = core;
  const costs = computeCosts(core.trades, usage ?? [], core.daily);
  const alerts = buildAlerts({ board: core.board, jobs, asOf: core.account?.asOf ?? null, now: core.now });
  const cash = core.account ? dec(core.account.cash) : null;
  const eq = core.account ? dec(core.account.equity) : null;
  const cashPct = cash && eq && eq.gt(0) ? cash.div(eq).toFixed(6) : null;
  const sortCtx = { base: "/karthik", q: query, sort };
  const sortedPositions = sortRows(positions, (p): Sortable => ({ symbol: p.symbol, pnl: p.pnl, pnlPct: p.pnlPct, dayK: p.dayK > 0 ? p.dayK : null, stopDist: stopDistance(p.last, p.stop) }), sort);
  const live = new Map(positions.map((p) => [p.tradeId, p]));
  const blotterRows: BlotterRow[] = filterTrades(core.trades, query).map((t) => {
    const p = live.get(t.id);
    return { ...t, live: p ? { pnl: p.pnl, pnlPct: p.pnlPct, dayK: p.dayK, dayN: p.dayN, last: p.last } : null };
  });
  const rows = sortRows(
    blotterRows,
    (t): Sortable => ({
      symbol: t.symbol,
      pnl: t.live ? t.live.pnl : t.realizedPnl,
      pnlPct: t.live ? t.live.pnlPct : t.realizedPnlPct,
      dayK: t.live && t.live.dayK > 0 ? t.live.dayK : null,
      stopDist: t.live ? stopDistance(t.live.last, t.stop ?? null) : null,
    }),
    sort,
  ).slice(0, 60);
  const cat = catalystStats(core.trades);
  const sectors = sectorExposure(positions, core.account?.equity);
  const costBars = costs.perDay.slice(-14).map((d) => ({ label: d.key, value: Number(d.total) }));
  const tokens14 = costs.perDay.slice(-14).reduce((a, d) => a + d.tokens, 0);
  const pct = (n: number) => `${(n * 100).toFixed(0)}%`;

  return (
    <PageShell dataView="karthik" title="Desk view" lede="Positions, trades, risk and cost for the paper book." asOf={core.asOf} now={core.now}>
      <div className="desk" data-desk>
      <AlertsBanner alerts={alerts} />
      <PilotProgress completed={stats.n} open={core.open.length} today={core.todayEt} />
      {core.account === null ? (
        <div className="mt-3">
          <Unavailable />
        </div>
      ) : null}

      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7" data-kpis>
        <Kpi
          label="NAV"
          tip="Net asset value: cash plus the market value of every position."
          value={returns.nav ? usd0(returns.nav) : "—"}
          sub={returns.returnFraction ? <>vs {usd0(STARTING_NAV)}: <PctPnl v={returns.returnFraction} /></> : `vs ${usd0(STARTING_NAV)} start`}
        />
        <Kpi label="Day P&L" tip="Change in NAV since the previous close." value={<Pnl v={core.dayPnl} />} sub={core.dayPnl === null ? "Comparison unavailable" : core.todayEt === "2026-12-14" ? "vs pilot start" : "vs last close"} />
        <Kpi label="Week P&L" tip="Change in NAV since the close before this week began." value={<Pnl v={core.weekPnl} />} sub={core.weekPnl === null ? "Comparison unavailable" : "since Monday"} />
        <Kpi
          tone="amber"
          label="Open risk"
          tip="How much we lose if every stop is hit, counting only positions that have a stop."
          value={risk.usd ? usd0(risk.usd) : "—"}
          sub={
            risk.usd
              ? `${risk.pctNav ? `${dec(risk.pctNav)!.times(100).toFixed(2)}% of NAV` : ""} · ${risk.covered} of ${risk.total} with a stop`
              : positions.length
                ? "No stops recorded yet"
                : "No open positions"
          }
        />
        <Kpi label="Cash" tip="Cash as a share of NAV. It can never go below zero." value={cashPct ? `${dec(cashPct)!.times(100).toFixed(1)}%` : "—"} sub={cash ? usd0(cash.toFixed(2)) : "unavailable"} />
        <Kpi label="Completed" tip="Trades bought and sold. The pilot needs 20." value={`${stats.n} of ${COMPLETED_TARGET}`} sub={stats.winRate !== null ? `${pct(stats.winRate)} win rate` : "no closed trade yet"} />
        <Kpi
          tone="amber"
          label="AI cost today"
          tip="Gemini spend since midnight ET, from the token ledger."
          value={usage ? usd4(costOnDay(usage, core.todayEt)) : "Unavailable"}
          sub={
            <Link href="/costs" className="text-accent underline underline-offset-2">
              View daily spend
            </Link>
          }
        />
      </div>

      <div className="mt-4">
        <ComplianceScoreboard board={core.board} compact />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-12">
        <Card className="xl:col-span-8" title="Open positions" tip="Every holding with its stop, target and how many of the three allowed days it has used." aside={`${core.open.length} open`}>
          <PositionsTable rows={sortedPositions} sortCtx={sortCtx} />
        </Card>
        <Card className="xl:col-span-4" title="Upcoming exits" tip="Next three sessions. Overdue positions show in red.">
          <ExitsTimeline timeline={core.exits} hasPositions={core.open.length > 0} compact />
        </Card>
      </div>

      <Card
        className="mt-4"
        title="Trade blotter"
        aside={
          <Link href="/trades" className="text-accent underline underline-offset-2">
            All trades
          </Link>
        }
      >
        <BlotterFilters base="/karthik" q={query} rows={core.trades} />
        <TradeBlotter rows={rows} sortCtx={sortCtx} emptyText={core.trades.length === 0 ? undefined : "No trade matches these filters."} />
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Equity vs the $100,000 start">
          <LineChart points={core.series} baseline={Number(STARTING_NAV)} label="Portfolio value over time compared with the starting value" />
          <p className="mt-1 text-xs text-faint">No SPY line yet: benchmark prices are not stored.</p>
        </Card>
        <Card title="Daily P&L" tip="Profit or loss per day. Bars above the line are gains, below are losses. The latest day is highlighted in teal.">
          <BarChart bars={dailyPnlBars(core.trades, core.daily)} label="Daily profit and loss in dollars. The latest day is highlighted." signed highlightLast />
        </Card>
        <Card title="Win rate by catalyst" tip="Share of closed trades that made money, grouped by the type of news that triggered them.">
          <HBars label="Win rate by catalyst type" fmt={pct} rows={cat.map((c) => ({ label: c.catalyst, value: c.winRate, note: `n=${c.n}` }))} />
        </Card>
        <Card title="Average P&L by catalyst">
          <HBars signed label="Average return per trade by catalyst type" fmt={(n) => formatPct(String(n))} rows={cat.map((c) => ({ label: c.catalyst, value: Number(c.avgPnlPct), note: `n=${c.n}` }))} />
        </Card>
        <Card title="Exposure by sector" tip="Share of NAV held in each sector right now.">
          <HBars label="Open exposure by sector as a share of NAV" fmt={(n) => `${(n * 100).toFixed(1)}%`} rows={sectors.map((s) => ({ label: s.sector, value: s.pct }))} />
        </Card>
        <Card title="Daily AI and infrastructure cost" aside={usage ? `${tokens14.toLocaleString("en-US")} tokens, last 14 days` : "Cost ledger unavailable"}>
          {usage && <BarChart bars={costBars} label="Daily running cost in dollars" fmt={(n) => `$${n.toFixed(2)}`} />}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="News and trading activity" aside="today, ET">
          {funnel ? <FunnelStrip f={funnel} /> : <p className="text-sm text-muted">Funnel data unavailable.</p>}
          <p className="mt-3 text-xs text-muted">Articles, assessments and entries use their own timestamps. Today’s entries can follow earlier news. A BUY is a recommendation, not a fill.</p>
          <h3 className="mb-1 mt-4 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">10 latest decisions</h3>
          {decisions ? <DecisionsList rows={decisions.slice(0, 10)} /> : <p>Decision history unavailable.</p>}
          {decisions && decisions.length > 0 && (
            <details className="mt-4 rounded-lg border border-line p-3 text-sm">
              <summary className="cursor-pointer font-medium">Review non-buy decisions · {decisions.filter(d => d.decision !== "BUY").length} of the last {decisions.length}</summary>
              <p className="my-2 text-xs text-muted">Recent valid AI decisions across sessions. Later risk checks and order failures are outside this sample.</p>
              {decisions.some(d => d.decision !== "BUY")
                ? <DecisionsList rows={decisions.filter(d => d.decision !== "BUY")} />
                : <p>All decisions in this sample were buys.</p>}
            </details>
          )}
        </Card>
        <div className="space-y-4">
          <Card title="Rules">
            <RulesPanel rules={rules} cooldowns={cooldowns} />
          </Card>
          <Card title="Source trust" tip="How much the bot trusts each news source and catalyst type, learned from closed trades.">
            <TrustTable rows={trust} />
          </Card>
        </div>
      </div>
      </div>
    </PageShell>
  );
}
