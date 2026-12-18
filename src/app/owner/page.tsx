import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db/client";
import { ComplianceScoreboard } from "@/components/dash/ComplianceScoreboard";
import { DbDown } from "@/components/dash/DbDown";
import { ExitsTimeline } from "@/components/dash/ExitsTimeline";
import { HeroChart, HeroFigure, QuietCard, RangeChips } from "@/components/dash/Hero";
import { Empty, PageShell, PctPnl, Unavailable } from "@/components/dash/ui";
import { loadFunnel } from "@/lib/dash/book";
import { loadCore } from "@/lib/dash/core";
import { etDayStart, shortEt, usd0 } from "@/lib/dash/fmt";
import { recentActivity } from "@/lib/dash/activity";
import { botDoingNow, ownerStatusSentence } from "@/lib/dash/owner";
import { filterSeries, parseRange } from "@/lib/dash/range";
import { PilotProgress } from "@/components/dash/PilotProgress";
import { type ScoreStatus } from "@/lib/public/scoreboard";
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
const WORD: Record<ScoreStatus, string> = { pass: "OK", fail: "Breach", unknown: "Unknown", progress: "In progress" };
const SYM: Record<ScoreStatus, string> = { pass: "✓", fail: "✗", unknown: "?", progress: "…" };
const LIGHT_TONE: Record<ScoreStatus, string> = { pass: "text-accent", fail: "text-neg", unknown: "text-warn", progress: "text-accent" };

export default async function OwnerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const range = parseRange(await searchParams);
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
  const series = filterSeries(core.series, range, core.todayEt);
  const activity = recentActivity(core.trades, 5);

  return (
    <PageShell dataView="owner" title="Owner view" lede="Where the pilot stands, in plain words." asOf={core.asOf} now={core.now} width="hero">
      <div className="mt-6">
        <HeroFigure
          label="Portfolio value"
          tip="What the whole portfolio is worth right now, cash included."
          value={returns.nav ? usd0(returns.nav) : "—"}
          pnl={returns.pnlVsStart}
          pct={returns.returnFraction}
          foot={`Started at ${usd0(STARTING_NAV)}. ${stats.wins} profitable out of ${stats.n} completed pilot trades.`}
        />
      </div>
      <PilotProgress completed={stats.n} open={core.open.length} today={core.todayEt} />
      {core.account === null ? (
        <div className="mt-4">
          <Unavailable />
        </div>
      ) : null}

      <div className="mt-8">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold text-ink">Portfolio value vs the $100,000 start</h2>
          <RangeChips base="/owner" range={range} />
        </div>
        <HeroChart
          points={series}
          baseline={Number(STARTING_NAV)}
          label="Portfolio value over time compared with the 100,000 dollar starting value"
          note="Dashed line: the $100,000 start. A market benchmark (SPY) line is not shown: no benchmark prices are stored yet."
        />
      </div>

      <p data-owner-status className="mt-10 text-lg font-medium leading-snug text-ink sm:text-xl">
        {sentence}
      </p>

      <ul role="list" aria-label="Safety rules" className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {LIGHTS.map((l) => {
          const row = board.rows.find((r) => r.key === l.key);
          const status: ScoreStatus = row?.status ?? "unknown";
          return (
            <li key={l.key} data-light={l.key} data-status={status} data-reveal className="lift rounded-2xl border px-4 py-3">
              <p className="text-xs text-muted">{l.label}</p>
              <p className={`mt-1 text-sm font-semibold ${LIGHT_TONE[status]}`}>
                <span aria-hidden>{SYM[status]}</span> {WORD[status]}
              </p>
            </li>
          );
        })}
      </ul>

      <QuietCard className="mt-6" title="What the bot is doing right now">
        <p data-doing-now className="text-sm">
          {doing}
        </p>
      </QuietCard>

      <QuietCard className="mt-4" title="Recent activity" aside="last 5 events">
        {activity.length === 0 ? (
          <p data-activity-empty className="text-sm text-muted">
            Nothing yet. Each time the bot buys or sells, it shows up here in one line.
          </p>
        ) : (
          <ul role="list" data-activity className="divide-y divide-line">
            {activity.map((e) => (
              <li key={`${e.tradeId}-${e.kind}`} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                <span>
                  <span aria-hidden className={`mr-2 inline-block size-2 rounded-full ${e.kind === "bought" ? "bg-accent" : "bg-accent-2"}`} />
                  <Link href={`/trades/${e.tradeId}`} className="font-medium text-ink underline-offset-2 hover:underline">
                    {e.kind === "bought" ? "Bought" : "Sold"} {e.symbol}
                  </Link>
                  {e.pnlPct ? <PctPnl v={e.pnlPct} className="ml-1.5 font-medium" /> : null}
                </span>
                <time dateTime={e.at.toISOString()} className="shrink-0 text-xs text-faint">
                  {shortEt(e.at)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </QuietCard>

      <QuietCard className="mt-4" title="Upcoming exits" tip="Every position is sold within three trading days. These are the next sessions.">
        <ExitsTimeline timeline={core.exits} compact hasPositions={core.open.length > 0} />
      </QuietCard>

      <div className="mt-4">
        <ComplianceScoreboard board={board} compact />
      </div>

      <QuietCard className="mt-4" title="Why the bot never goes all-in">
        <p className="text-sm leading-relaxed text-muted">
          The risk rules exist so no single bet can wipe out the portfolio: no stock may be more than 10% of the total, cash can never go below zero, and every position is sold within three trading days. The bot only trades when one specific news event, with a link you can open, justifies it.
        </p>
      </QuietCard>
      {core.trades.length === 0 ? (
        <div className="mt-4">
          <Empty>No trades yet. The bot trades only when a specific news event clears the bar.</Empty>
        </div>
      ) : null}
    </PageShell>
  );
}
