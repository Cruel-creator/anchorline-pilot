import type { Metadata } from "next";
import { getDb } from "@/db/client";
import { ComplianceScoreboard } from "@/components/dash/ComplianceScoreboard";
import { DbDown } from "@/components/dash/DbDown";
import { ExitsTimeline } from "@/components/dash/ExitsTimeline";
import { LineChart } from "@/components/dash/charts";
import { Card, Empty, Kpi, Pill, Unavailable, Pnl, PageShell, type PillTone } from "@/components/dash/ui";
import { loadFunnel } from "@/lib/dash/book";
import { loadCore } from "@/lib/dash/core";
import { etDayStart, usd0 } from "@/lib/dash/fmt";
import { pnlTone } from "@/lib/dash/num";
import { botDoingNow, ownerStatusSentence } from "@/lib/dash/owner";
import { formatPct } from "@/lib/public/format";
import { COMPLETED_TARGET, type ScoreStatus } from "@/lib/public/scoreboard";
import { STARTING_NAV } from "@/lib/reports/facts";

// Owner (Mr Anand): the five-second view. Read-only, server-rendered, no client code.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Owner view - Anchorline Pilot", robots: { index: false } };

const LIGHTS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "cash", label: "Cash" },
  { key: "position_cap", label: "Size cap" },
  { key: "hold_age", label: "Exits on time" },
  { key: "missing_links", label: "News links" },
];
const TONE: Record<ScoreStatus, PillTone> = { pass: "ok", fail: "bad", unknown: "warn", progress: "info" };
const SYM: Record<ScoreStatus, string> = { pass: "✓", fail: "✗", unknown: "?", progress: "…" };

export default async function OwnerPage() {
  const core = await loadCore();
  if (!core) return <DbDown title="Owner view" />;
  let articlesToday: number | null = null;
  try {
    articlesToday = (await loadFunnel(getDb(), etDayStart(core.todayEt))).articles;
  } catch {
    articlesToday = null;
  }
  const { returns, stats, board } = core;
  const sentence = ownerStatusSentence({ weekPnl: core.weekPnl, navNow: returns.nav, openCount: core.open.length, scoreboard: board, accountOk: core.account !== null });
  const doing = botDoingNow({ articlesToday, now: core.now, marketOpen: null });

  return (
    <PageShell
      dataView="owner"
      title="Owner view"
      lede="Where the pilot stands, in plain words."
      asOf={core.asOf}
      now={core.now}
      width="narrow"
    >
      <p data-owner-status className="rounded-lg border border-line bg-card px-4 py-3 text-base font-medium leading-snug sm:text-lg">
        {sentence}
      </p>
      {core.account === null ? (
        <div className="mt-3">
          <Unavailable />
        </div>
      ) : null}

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <Kpi big label="Value" tip="What the whole portfolio is worth right now, cash included." value={returns.nav ? usd0(returns.nav) : "—"} sub={`Started at ${usd0(STARTING_NAV)}`} />
        <Kpi
          big
          label="Return"
          tip="Gain or loss since the pilot started with $100,000."
          value={returns.returnFraction ? <span className={pnlTone(returns.returnFraction) === "pos" ? "text-pos" : pnlTone(returns.returnFraction) === "neg" ? "text-neg" : ""}>{formatPct(returns.returnFraction)}</span> : "—"}
          sub={returns.pnlVsStart ? <Pnl v={returns.pnlVsStart} /> : "since the start"}
        />
        <Kpi big label="Trades done" tip="Completed trades (bought and sold). The pilot needs 20." value={`${stats.n} of ${COMPLETED_TARGET}`} sub={stats.n ? `${stats.wins} won, ${stats.n - stats.wins} not` : "No trade has closed yet"} />
      </div>

      <ul role="list" aria-label="Safety rules" className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {LIGHTS.map((l) => {
          const row = board.rows.find((r) => r.key === l.key);
          const status: ScoreStatus = row?.status ?? "unknown";
          return (
            <li key={l.key} data-light={l.key} data-status={status} className="flex items-center justify-between rounded-lg border border-line bg-card px-3 py-2.5">
              <span className="text-sm font-medium">{l.label}</span>
              <Pill tone={TONE[status]}>
                <span aria-hidden>{SYM[status]}</span> {status === "pass" ? "OK" : status === "fail" ? "Breach" : "Unknown"}
              </Pill>
            </li>
          );
        })}
      </ul>

      <Card className="mt-4" title="Portfolio value vs the $100,000 start" tip="The line is the portfolio's closing value each day. The dashed line is where it started.">
        <LineChart points={core.series} baseline={Number(STARTING_NAV)} label="Portfolio value over time compared with the 100,000 dollar starting value" />
        <p className="mt-2 text-xs text-faint">A market benchmark (SPY) line is not shown: no benchmark prices are stored yet.</p>
      </Card>

      <Card className="mt-4" title="What the bot is doing right now">
        <p data-doing-now className="text-sm">
          {doing}
        </p>
      </Card>

      <Card className="mt-4" title="Upcoming exits" tip="Every position is sold within three trading days. These are the next sessions.">
        <ExitsTimeline timeline={core.exits} compact hasPositions={core.open.length > 0} />
      </Card>

      <div className="mt-4">
        <ComplianceScoreboard board={board} compact />
      </div>

      <Card className="mt-4" title="Why the bot never goes all-in">
        <p className="text-sm leading-relaxed text-muted">
          The risk rules exist so no single bet can wipe out the portfolio: no stock may be more than 10% of the total, cash can never go below zero, and every position is sold within three trading days. The bot only trades when one specific news event, with a link you can open, justifies it.
        </p>
      </Card>
      {core.trades.length === 0 ? (
        <div className="mt-4">
          <Empty>No trades yet. The bot trades only when a specific news event clears the bar.</Empty>
        </div>
      ) : null}
    </PageShell>
  );
}
