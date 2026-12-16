import type { Session } from "@/lib/calendar/sessions";
import { HOLD_DAYS_TOTAL, STARTING_NAV, dayOfHold } from "@/lib/reports/facts";
import type { AccountSnapshot } from "@/lib/public/account";
import { etDateOf, safeHttpUrl } from "@/lib/public/format";
import { D, ZERO, dec, sumDec, type Dec } from "./num";
import type { DailyRec, EquityPoint, TradeRec } from "./book";
import type { ScoreboardInput } from "@/lib/public/scoreboard";

// Pure view-model maths for the dashboards. Inputs are plain records; money is Decimal on strings.

export const OPEN_STATUSES = ["open", "pending_exit"] as const;
export const isOpen = (t: Pick<TradeRec, "status">) => (OPEN_STATUSES as readonly string[]).includes(t.status);
export const isCompleted = (t: Pick<TradeRec, "status" | "realizedPnl">) => t.status === "closed" && dec(t.realizedPnl) !== null;

export function completedTrades(all: readonly TradeRec[]): TradeRec[] {
  return all.filter(isCompleted);
}

/** Counts that feed the compliance scoreboard, from the already-loaded trade list. */
export function scoreInputsFromTrades(all: readonly TradeRec[]): Pick<ScoreboardInput, "openTrades" | "closedBreachCount" | "tradesMissingLink" | "completedCount"> {
  return {
    openTrades: all.filter(isOpen).map((t) => ({ entryDate: t.entryAt ? etDateOf(t.entryAt) : etDateOf(t.createdAt), exitByDate: t.exitByDate, breach: t.breach })),
    closedBreachCount: all.filter((t) => t.status === "closed" && t.breach).length,
    tradesMissingLink: all.filter((t) => safeHttpUrl(t.url) === null).length,
    completedCount: completedTrades(all).length,
  };
}

// ---- Open positions -----------------------------------------------------------------------------------------

export interface PositionView {
  tradeId: string;
  symbol: string;
  sector: string;
  headline: string | null;
  url: string | null;
  qty: string | null;
  entry: string | null;
  last: string | null;
  marketValue: string | null;
  pctOfEquity: string | null;
  pnl: string | null;
  pnlPct: string | null;
  stop: string | null;
  target: string | null;
  trail: string | null;
  /** 0..1 position of last price between stop and target, null when either is unknown. */
  barPos: number | null;
  /** qty x (last - stop): the loss if the stop is hit, null without a stop or price. */
  riskToStop: string | null;
  dayK: number;
  dayN: number;
  plannedExitDate: string | null;
  exitByDate: string | null;
  entryAt: Date | null;
  overdue: boolean;
}

export function positionViews(open: readonly TradeRec[], account: AccountSnapshot | null, sessions: readonly Session[] | null, todayEt: string): PositionView[] {
  const equity = dec(account?.equity);
  return open.map((t) => {
    const qty = t.qtyOpen > 0 ? new D(t.qtyOpen) : dec(t.qty);
    const pos = account?.positions.find((p) => p.symbol === t.symbol) ?? null;
    const posQty = dec(pos?.qty);
    const posMv = dec(pos?.marketValue);
    let mv: Dec | null = null;
    if (qty && qty.gt(0) && posQty && posQty.gt(0) && posMv) mv = posQty.eq(qty) ? posMv : posMv.times(qty).div(posQty);
    const last = mv && qty && qty.gt(0) ? mv.div(qty) : null;
    const entry = dec(t.avgEntry);
    const cost = entry && qty ? entry.times(qty) : null;
    const pnl = mv && cost ? mv.minus(cost) : null;
    const stop = dec(t.stop);
    const target = dec(t.target);
    let barPos: number | null = null;
    if (last && stop && target && target.gt(stop)) barPos = Math.max(0, Math.min(1, last.minus(stop).div(target.minus(stop)).toNumber()));
    const risk = last && stop && qty ? qty.times(last.minus(stop)) : null;
    const entryDate = t.entryAt ? etDateOf(t.entryAt) : todayEt;
    const dayK = sessions ? dayOfHold(sessions, entryDate, todayEt) : 0;
    return {
      tradeId: t.id,
      symbol: t.symbol,
      sector: t.sector,
      headline: t.headline,
      url: safeHttpUrl(t.url),
      qty: qty ? qty.toFixed() : null,
      entry: entry ? entry.toFixed(2) : null,
      last: last ? last.toFixed(2) : null,
      marketValue: mv ? mv.toFixed(2) : null,
      pctOfEquity: mv && equity && equity.gt(0) ? mv.div(equity).toFixed(6) : null,
      pnl: pnl ? pnl.toFixed(2) : null,
      pnlPct: pnl && cost && cost.gt(0) ? pnl.div(cost).toFixed(6) : null,
      stop: stop ? stop.toFixed(2) : null,
      target: target ? target.toFixed(2) : null,
      trail: t.trail,
      barPos,
      riskToStop: risk ? (risk.lt(0) ? ZERO : risk).toFixed(2) : null,
      dayK,
      dayN: HOLD_DAYS_TOTAL,
      plannedExitDate: t.plannedExitDate,
      exitByDate: t.exitByDate,
      entryAt: t.entryAt,
      overdue: (t.exitByDate !== null && t.exitByDate < todayEt) || dayK > HOLD_DAYS_TOTAL,
    };
  });
}

export interface OpenRisk {
  usd: string | null;
  pctNav: string | null;
  covered: number;
  total: number;
}

/** Sum of the loss if every known stop is hit; says how many positions have a stop so a gap is never hidden. */
export function openRisk(positions: readonly PositionView[], equity: string | null | undefined): OpenRisk {
  const withRisk = positions.filter((p) => p.riskToStop !== null);
  if (withRisk.length === 0) return { usd: null, pctNav: null, covered: 0, total: positions.length };
  const usd = sumDec(withRisk.map((p) => p.riskToStop));
  const eq = dec(equity);
  return { usd: usd.toFixed(2), pctNav: eq && eq.gt(0) ? usd.div(eq).toFixed(6) : null, covered: withRisk.length, total: positions.length };
}

// ---- Equity, returns, P&L -----------------------------------------------------------------------------------

export interface SeriesPoint {
  date: string;
  value: number;
}

/** Equity line: the $100k start, close history, then today's live equity (replacing a same-day close). */
export function equitySeries(history: readonly EquityPoint[], liveEquity: string | null | undefined, todayEt: string): SeriesPoint[] {
  const pts = new Map<string, number>();
  for (const h of history) {
    const d = dec(h.equity);
    if (d) pts.set(h.date, d.toNumber());
  }
  const live = dec(liveEquity);
  if (live) pts.set(todayEt, live.toNumber());
  const sorted = [...pts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
  const first = sorted[0];
  const startDate = first ? first.date : todayEt;
  return [{ date: `${startDate}~start`, value: Number(STARTING_NAV) }, ...sorted];
}

export interface Returns {
  nav: string | null;
  pnlVsStart: string | null;
  returnFraction: string | null;
}

export function returnsVsStart(equity: string | null | undefined): Returns {
  const eq = dec(equity);
  if (!eq) return { nav: null, pnlVsStart: null, returnFraction: null };
  const pnl = eq.minus(STARTING_NAV);
  return { nav: eq.toFixed(2), pnlVsStart: pnl.toFixed(2), returnFraction: pnl.div(STARTING_NAV).toFixed(6) };
}

/** Change in equity since the last close strictly before `sinceDate` (or the start when none). */
export function pnlSince(history: readonly EquityPoint[], liveEquity: string | null | undefined, sinceDate: string): string | null {
  const live = dec(liveEquity);
  if (!live) return null;
  let base: Dec = new D(STARTING_NAV);
  for (const h of history) {
    const d = dec(h.equity);
    if (d && h.date < sinceDate) base = d;
  }
  return live.minus(base).toFixed(2);
}

/** Monday of the ET week containing the YYYY-MM-DD date. */
export function weekStart(dateEt: string): string {
  const [y, m, d] = dateEt.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  const dow = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - dow);
  return t.toISOString().slice(0, 10);
}

export function winStats(closed: readonly TradeRec[]) {
  const done = closed.filter(isCompleted);
  const wins = done.filter((t) => dec(t.realizedPnl)!.gt(0));
  const sorted = [...done].sort((a, b) => dec(a.realizedPnl)!.comparedTo(dec(b.realizedPnl)!));
  return {
    n: done.length,
    wins: wins.length,
    winRate: done.length ? wins.length / done.length : null,
    best: sorted.length ? sorted[sorted.length - 1] : null,
    worst: sorted.length ? sorted[0] : null,
    totalPnl: sumDec(done.map((t) => t.realizedPnl)).toFixed(2),
  };
}

export interface CatalystStat {
  catalyst: string;
  n: number;
  winRate: number;
  avgPnlPct: string;
}

export function catalystStats(closed: readonly TradeRec[]): CatalystStat[] {
  const g = new Map<string, TradeRec[]>();
  for (const t of closed.filter(isCompleted)) {
    const k = t.catalyst ?? "unlabelled";
    g.set(k, [...(g.get(k) ?? []), t]);
  }
  return [...g.entries()]
    .map(([catalyst, ts]) => {
      const pcts = ts.map((t) => dec(t.realizedPnlPct)).filter((x): x is Dec => x !== null);
      const avg = pcts.length ? pcts.reduce((a, b) => a.plus(b), ZERO).div(pcts.length) : ZERO;
      return { catalyst, n: ts.length, winRate: ts.filter((t) => dec(t.realizedPnl)!.gt(0)).length / ts.length, avgPnlPct: avg.toFixed(6) };
    })
    .sort((a, b) => b.n - a.n || a.catalyst.localeCompare(b.catalyst));
}

export function sectorExposure(positions: readonly PositionView[], equity: string | null | undefined): Array<{ sector: string; pct: number; usd: string }> {
  const g = new Map<string, Dec>();
  for (const p of positions) {
    const mv = dec(p.marketValue);
    if (mv) g.set(p.sector, (g.get(p.sector) ?? ZERO).plus(mv));
  }
  const eq = dec(equity);
  return [...g.entries()]
    .map(([sector, usd]) => ({ sector, usd: usd.toFixed(2), pct: eq && eq.gt(0) ? usd.div(eq).toNumber() : 0 }))
    .sort((a, b) => b.pct - a.pct);
}

/** Realised P&L per exit day (ET), newest 20 days, from closed trades. */
export function dailyPnlBars(closed: readonly TradeRec[], daily: readonly DailyRec[]): Array<{ label: string; value: number }> {
  const fromDaily = daily.filter((d) => dec(d.dayPnl) !== null).map((d) => ({ label: d.date, value: dec(d.dayPnl)!.toNumber() }));
  if (fromDaily.length > 0) return fromDaily.slice(-20);
  const g = new Map<string, Dec>();
  for (const t of closed.filter(isCompleted)) {
    if (!t.exitAt) continue;
    const day = etDateOf(t.exitAt);
    g.set(day, (g.get(day) ?? ZERO).plus(dec(t.realizedPnl)!));
  }
  return [...g.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-20).map(([label, v]) => ({ label, value: v.toNumber() }));
}
