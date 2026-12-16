import Decimal from "decimal.js";
import { and, asc, eq, gt, gte, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { equitySnapshots, newsItems, trades, trustEvents } from "@/db/tables";
import type { Session } from "@/lib/calendar/sessions";
import type { AccountReader } from "@/lib/public/account";
import { safeHttpUrl } from "@/lib/public/format";
import type { BenchmarkReader } from "./benchmark";
import { STARTING_NAV, cutText, readAccountFacts, type ReportDb } from "./facts";

// Weekly summary facts for Mr Anand (spec 12.6). Everything comes from database rows, one read-only account read
// and one optional SPY read. assembleWeeklyFacts is pure; loadWeeklyInputs does the reads.

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const WEEKLY_TRADE_TARGET = 20;
export const POSITION_CAP = "0.10";
/** Fractional shares and rounding: the cap check allows half a percentage point. */
export const CAP_TOLERANCE = "0.005";

const str = z.string();
const strN = z.string().nullable();

export const WeeklyTradeSchema = z.object({
  tradeId: str,
  symbol: str,
  headline: strN,
  newsUrl: strN,
  reason: str,
  pnl: str,
  pnlPct: strN,
});

export const WeeklyFactsSchema = z.object({
  schemaVersion: z.literal(1),
  weekStart: str,
  weekEnd: str,
  sessionCount: z.number().int().nonnegative(),
  generatedAt: str,
  degraded: z.array(str),
  account: z
    .object({ equity: str, cash: str, startingNav: str, pnlVsStart: str, returnPct: str })
    .nullable(),
  week: z.object({
    startEquity: strN,
    returnPct: strN,
    spyReturnPct: strN,
    vsSpyPct: strN,
  }),
  trades: z.object({
    opened: z.number().int().nonnegative(),
    closed: z.number().int().nonnegative(),
    wins: z.number().int().nonnegative(),
    losses: z.number().int().nonnegative(),
    winRate: strN,
    doneToDate: z.number().int().nonnegative(),
    target: z.number().int().positive(),
    realizedPnl: str,
  }),
  best: WeeklyTradeSchema.nullable(),
  worst: WeeklyTradeSchema.nullable(),
  safety: z.array(z.object({ id: str, label: str, held: z.boolean().nullable() })),
  trust: z.object({ label: str, before: str, after: str }).nullable(),
});

export type WeeklyFacts = z.infer<typeof WeeklyFactsSchema>;
export type WeeklyTrade = z.infer<typeof WeeklyTradeSchema>;

// ---- Pure part --------------------------------------------------------------------------------------------

export interface ClosedTradeInput {
  tradeId: string;
  symbol: string;
  headline: string | null;
  url: string | null;
  rationale: string;
  pnl: string | null;
  pnlPct: string | null;
  breach: boolean;
}

export interface WeeklyInputs {
  weekStart: string;
  weekEnd: string;
  sessionCount: number;
  now: Date;
  account: { equity: string; cash: string; startingNav: string; pnlVsStart: string; returnPct: string } | null;
  degraded: string[];
  startEquity: string | null;
  spyReturn: string | null;
  closed: ClosedTradeInput[];
  openedCount: number;
  doneToDate: number;
  minCash: string | null;
  /** Entry notional and the equity just before it, for the 10% cap check. */
  entries: { notional: string; equity: string }[];
  trust: { label: string; before: string; after: string } | null;
}

const pct = (v: Decimal) => v.toFixed(6);

function toWeeklyTrade(t: ClosedTradeInput): WeeklyTrade {
  return {
    tradeId: t.tradeId,
    symbol: t.symbol,
    headline: t.headline,
    newsUrl: safeHttpUrl(t.url),
    reason: cutText(t.rationale, 240),
    pnl: new D(t.pnl ?? "0").toFixed(2),
    pnlPct: t.pnlPct === null ? null : new D(t.pnlPct).toFixed(6),
  };
}

export function assembleWeeklyFacts(i: WeeklyInputs): WeeklyFacts {
  const withPnl = i.closed.filter((t) => t.pnl !== null && new D(t.pnl).isFinite());
  const wins = withPnl.filter((t) => new D(t.pnl as string).gt(0)).length;
  const losses = withPnl.filter((t) => new D(t.pnl as string).lt(0)).length;
  const sorted = [...withPnl].sort((a, b) => new D(b.pnl as string).cmp(new D(a.pnl as string)));
  const realized = withPnl.reduce((acc, t) => acc.plus(t.pnl as string), new D(0));

  let weekReturn: Decimal | null = null;
  if (i.account && i.startEquity !== null && new D(i.startEquity).gt(0)) {
    weekReturn = new D(i.account.equity).div(i.startEquity).minus(1);
  }
  const spy = i.spyReturn !== null ? new D(i.spyReturn) : null;

  const capRatios = i.entries.filter((e) => new D(e.equity).gt(0)).map((e) => new D(e.notional).div(e.equity));
  const maxRatio = capRatios.length ? D.max(...capRatios) : null;
  const breaches = i.closed.filter((t) => t.breach).length;

  return WeeklyFactsSchema.parse({
    schemaVersion: 1,
    weekStart: i.weekStart,
    weekEnd: i.weekEnd,
    sessionCount: i.sessionCount,
    generatedAt: i.now.toISOString(),
    degraded: i.degraded,
    account: i.account,
    week: {
      startEquity: i.startEquity,
      returnPct: weekReturn ? pct(weekReturn) : null,
      spyReturnPct: spy ? pct(spy) : null,
      vsSpyPct: weekReturn && spy ? pct(weekReturn.minus(spy)) : null,
    },
    trades: {
      opened: i.openedCount,
      closed: withPnl.length,
      wins,
      losses,
      winRate: withPnl.length ? pct(new D(wins).div(withPnl.length)) : null,
      doneToDate: i.doneToDate,
      target: WEEKLY_TRADE_TARGET,
      realizedPnl: realized.toFixed(2),
    },
    best: sorted.length ? toWeeklyTrade(sorted[0]) : null,
    worst: sorted.length > 1 ? toWeeklyTrade(sorted[sorted.length - 1]) : null,
    safety: [
      { id: "paper_only", label: "Paper trading only", held: true },
      { id: "cash_never_negative", label: "Cash never went below zero", held: i.minCash === null ? null : new D(i.minCash).gte(0) },
      {
        id: "position_cap",
        label: "No stock above 10% of the portfolio",
        held: maxRatio === null ? true : maxRatio.lte(new D(POSITION_CAP).plus(CAP_TOLERANCE)),
      },
      { id: "exit_within_3_days", label: "Every position closed within 3 trading days", held: breaches === 0 },
    ],
    trust: i.trust,
  });
}

/** Monday to the given Friday of the week containing `date`, as YYYY-MM-DD (calendar arithmetic only). */
export function mondayOf(date: string): string {
  const t = new Date(`${date}T12:00:00Z`);
  const dow = (t.getUTCDay() + 6) % 7;
  return new Date(t.getTime() - dow * 86_400_000).toISOString().slice(0, 10);
}

/** The last session of the week containing `today` that is on or before `today`; null when none. */
export function weekEndFor(sessions: readonly Session[], today: string): Session | null {
  const monday = mondayOf(today);
  const inWeek = sessions.filter((s) => s.date >= monday && s.date <= today);
  return inWeek.length ? inWeek[inWeek.length - 1] : null;
}

/** Biggest net move of one trust weight over the events (first before to last after), by absolute size. */
export function biggestTrustChange(
  events: readonly { dimension: string; key: string; before: string | null; after: string | null }[],
): { label: string; before: string; after: string } | null {
  const by = new Map<string, { dimension: string; key: string; before: Decimal; after: Decimal }>();
  for (const e of events) {
    if (e.before === null || e.after === null) continue;
    const k = `${e.dimension}|${e.key}`;
    const cur = by.get(k);
    if (!cur) by.set(k, { dimension: e.dimension, key: e.key, before: new D(e.before), after: new D(e.after) });
    else cur.after = new D(e.after);
  }
  let best: { dimension: string; key: string; before: Decimal; after: Decimal } | null = null;
  for (const v of by.values()) if (!best || v.after.minus(v.before).abs().gt(best.after.minus(best.before).abs())) best = v;
  if (!best || best.after.minus(best.before).isZero()) return null;
  const dim: Record<string, string> = { source: "source", author: "author", catalyst_type: "type of news", source_x_catalyst: "source and news type" };
  return { label: `${dim[best.dimension] ?? best.dimension} ${best.key}`.slice(0, 80), before: best.before.toFixed(2), after: best.after.toFixed(2) };
}

// ---- Database reads ---------------------------------------------------------------------------------------

export interface WeeklyDeps {
  db: ReportDb;
  reader: AccountReader;
  benchmark: BenchmarkReader;
  sessions: readonly Session[];
  now: Date;
}

const entryQty = sql<string | null>`(select nullif(sum(o.filled_qty), 0)::text from orders o where o.trade_id = ${trades.id} and o.side = 'buy')`;

export async function buildWeeklyFacts(deps: WeeklyDeps, opts: { weekEnd: string; includeTestRows?: boolean }): Promise<WeeklyFacts> {
  const { db, now } = deps;
  const weekSessions = deps.sessions.filter((s) => s.date >= mondayOf(opts.weekEnd) && s.date <= opts.weekEnd);
  if (weekSessions.length === 0) throw new Error("WEEKLY_NO_SESSIONS");
  const first = weekSessions[0];
  const last = weekSessions[weekSessions.length - 1];
  const prev = [...deps.sessions].reverse().find((s) => s.date < first.date) ?? null;
  const windowStart = first.openUtc;
  const asOf = last.closeUtc.getTime() < now.getTime() ? last.closeUtc : now;
  const live = opts.includeTestRows ? undefined : gt(newsItems.alpacaNewsId, 0);
  const degraded: string[] = [];

  const { account, degraded: accountDegraded } = await readAccountFacts(deps.reader);
  degraded.push(...accountDegraded);

  const closedRows = await db
    .select({
      tradeId: trades.id,
      symbol: trades.symbol,
      headline: sql<string | null>`coalesce(${trades.headline}, ${newsItems.headline})`,
      url: sql<string | null>`coalesce(${trades.url}, ${newsItems.url})`,
      rationale: trades.rationale,
      pnl: trades.realizedPnl,
      pnlPct: trades.realizedPnlPct,
      breach: trades.breach,
    })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .where(and(eq(trades.status, "closed"), gte(trades.exitAt, windowStart), lte(trades.exitAt, asOf), live))
    .orderBy(asc(trades.exitAt));

  const enteredRows = await db
    .select({ avgEntry: trades.avgEntry, entryAt: trades.entryAt, qty: entryQty })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .where(and(inArray(trades.status, ["open", "pending_exit", "closed"]), gte(trades.entryAt, windowStart), lte(trades.entryAt, asOf), live));

  const [done] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .where(and(inArray(trades.status, ["open", "pending_exit", "closed"]), lte(trades.entryAt, asOf), live));
  const [before] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .where(and(inArray(trades.status, ["open", "pending_exit", "closed"]), sql`${trades.entryAt} < ${windowStart.toISOString()}::timestamptz`, live));

  const snaps = await db
    .select({ ts: equitySnapshots.ts, equity: equitySnapshots.equity, cash: equitySnapshots.cash })
    .from(equitySnapshots)
    .where(lte(equitySnapshots.ts, asOf))
    .orderBy(asc(equitySnapshots.ts));
  const startSnap = [...snaps].reverse().find((s) => s.ts.getTime() < windowStart.getTime());
  const startEquity = startSnap ? new D(startSnap.equity).toFixed(2) : (before?.n ?? 0) === 0 ? STARTING_NAV : null;
  const inWeek = snaps.filter((s) => s.ts.getTime() >= windowStart.getTime());
  const minCash = inWeek.length ? D.min(...inWeek.map((s) => new D(s.cash))).toFixed(2) : null;
  const equityBefore = (at: Date): string => {
    const s = [...snaps].reverse().find((x) => x.ts.getTime() <= at.getTime());
    return s ? new D(s.equity).toFixed(2) : STARTING_NAV;
  };
  const entries = enteredRows
    .filter((r) => r.avgEntry !== null && r.qty !== null && r.entryAt !== null)
    .map((r) => ({ notional: new D(r.avgEntry as string).times(r.qty as string).toFixed(2), equity: equityBefore(r.entryAt as Date) }));

  const trustRows = await db
    .select({ dimension: trustEvents.dimension, key: trustEvents.key, before: trustEvents.before, after: trustEvents.after })
    .from(trustEvents)
    .where(and(gte(trustEvents.createdAt, windowStart), lte(trustEvents.createdAt, asOf)))
    .orderBy(asc(trustEvents.createdAt));

  let spyReturn: string | null = null;
  if (prev) spyReturn = await deps.benchmark.getReturn(prev.date, last.date).catch(() => null);
  if (spyReturn === null) degraded.push("spy");

  return assembleWeeklyFacts({
    weekStart: first.date,
    weekEnd: last.date,
    sessionCount: weekSessions.length,
    now,
    account: account ? { equity: account.equity, cash: account.cash, startingNav: account.startingNav, pnlVsStart: account.pnlVsStart, returnPct: account.returnPct } : null,
    degraded,
    startEquity,
    spyReturn,
    closed: closedRows.map((r) => ({ ...r })),
    openedCount: enteredRows.length,
    doneToDate: done?.n ?? 0,
    minCash,
    entries,
    trust: biggestTrustChange(trustRows),
  });
}
