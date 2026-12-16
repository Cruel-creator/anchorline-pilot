import Decimal from "decimal.js";
import type { Session } from "@/lib/calendar/sessions";
import type { Check } from "./risk";

// Cooldowns and circuit breakers (spec 12.3). Pure: the caller loads history and prices, this decides.
// Every check has a stable reason code in `note`. Cooldowns and repeat-event blocks are final for the signal;
// breakers and the sector cap are `transient` (they can clear while the signal is still fresh).

export const SYMBOL_COOLDOWN_SESSIONS = { stop: 3, news_reversal: 2, win: 1 } as const;
export const SOURCE_PAUSE_SESSIONS = 2;
export const SECTOR_MAX_POSITIONS = 3;
export const SECTOR_MAX_EQUITY_PCT = "0.25";
export const MAX_ENTRIES_PER_TICK = 2;
export const DAILY_LOSS_HALT = -0.02;
export const ROLLING_LOSS_HALT = -0.04;
export const SPY_DROP_PAUSE = -0.015;
export const VIXY_RISE_PAUSE = 0.08;
export const STREAK_LENGTH = 3;
export const STREAK_MIN_SCORE_BUMP = 0.05;

export interface ClosedTradeLite {
  id: string;
  symbol: string;
  source: string | null;
  catalyst: string | null;
  exitReason: string | null;
  /** Realised P&L, Decimal string (null when unknown). */
  pnl: string | null;
  /** ET date of the exit (YYYY-MM-DD). */
  exitDate: string;
  exitAt: Date | null;
}

const pnlNum = (t: ClosedTradeLite) => (t.pnl === null ? NaN : Number(t.pnl));

/** A stop-out: the initial stop or a gap exit, or a trailing exit that still lost money. */
export function isStopOut(t: ClosedTradeLite): boolean {
  if (t.exitReason === "stop" || t.exitReason === "gap") return true;
  return t.exitReason === "trail" && pnlNum(t) < 0;
}
export const isWin = (t: ClosedTradeLite): boolean => pnlNum(t) > 0;

/** Sessions with exitDate < date <= today. A same-day exit has 0 sessions elapsed. */
export function sessionsSince(sessions: readonly Session[], exitDate: string, today: string): number {
  return sessions.filter((s) => s.date > exitDate && s.date <= today).length;
}

/** Cooldown length after this exit, or 0 when none applies (a loss that was not a stop-out, a time exit at a loss). */
export function symbolCooldownSessions(t: ClosedTradeLite): number {
  if (isStopOut(t)) return SYMBOL_COOLDOWN_SESSIONS.stop;
  if (t.exitReason === "news_reversal") return SYMBOL_COOLDOWN_SESSIONS.news_reversal;
  if (isWin(t)) return SYMBOL_COOLDOWN_SESSIONS.win;
  return 0;
}

export interface SectorExposure {
  symbol: string;
  sector: string;
  marketValue: string;
}

export interface GuardInput {
  symbol: string;
  source: string | null;
  catalyst: string | null;
  sector: string;
  newsItemId: string;
  /** ET date of the tick. */
  today: string;
  sessions: readonly Session[];
  /** Recently closed trades, newest first (a few dozen is enough). */
  closed: readonly ClosedTradeLite[];
  /** News item ids that already produced a trade for this symbol. */
  tradedNewsItemIds: readonly string[];
  exposures: readonly SectorExposure[];
  equity: string;
  /** Upper bound of the new order (the pre-risk-sizing notional; risk sizing only shrinks it). */
  newNotional: string;
  entriesThisTick: number;
  /** Equity at the previous session's close and three sessions before, or null when unknown. */
  prevCloseEquity: string | null;
  threeSessionsAgoEquity: string | null;
  spyChange: number | null;
  vixyChange: number | null;
}

const ratio = (now: string, ref: string | null): number | null => {
  if (ref === null) return null;
  try {
    const r = new Decimal(ref);
    const n = new Decimal(now);
    if (!r.isFinite() || r.lte(0) || !n.isFinite()) return null;
    return n.div(r).minus(1).toNumber();
  } catch {
    return null;
  }
};
const fmtPct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(2)}%`);

export function evaluateGuards(i: GuardInput): Check[] {
  const out: Check[] = [];
  const sym = i.symbol.toUpperCase();

  // Symbol cooldown: the most recent exit on the symbol decides.
  const lastOnSymbol = i.closed.find((t) => t.symbol.toUpperCase() === sym);
  let cdBlocked = false;
  let cdValue = "none";
  let cdNote: string | undefined;
  if (lastOnSymbol) {
    const need = symbolCooldownSessions(lastOnSymbol);
    const done = sessionsSince(i.sessions, lastOnSymbol.exitDate, i.today);
    cdValue = `${lastOnSymbol.exitReason ?? "exit"} ${done}/${need} sessions`;
    if (need > 0 && done < need) {
      cdBlocked = true;
      cdNote = isStopOut(lastOnSymbol) ? "cooldown_after_stop" : lastOnSymbol.exitReason === "news_reversal" ? "cooldown_after_reversal" : "cooldown_after_win";
    }
  }
  out.push({ name: "symbol_cooldown", pass: !cdBlocked, value: cdValue, limit: "3 sessions after a stop-out, 2 after a news reversal, 1 after a win", ...(cdNote ? { note: cdNote } : {}) });

  out.push({
    name: "same_event",
    pass: !i.tradedNewsItemIds.includes(i.newsItemId),
    value: i.tradedNewsItemIds.includes(i.newsItemId) ? "already traded" : "new",
    limit: "never re-enter the same news event",
    ...(i.tradedNewsItemIds.includes(i.newsItemId) ? { note: "same_news_event" } : {}),
  });

  // Source x catalyst pause: the two latest trades of this pair were both stop-outs.
  const pair = i.closed.filter((t) => t.source === i.source && t.catalyst === i.catalyst).slice(0, 2);
  let paused = false;
  let pairValue = "ok";
  if (i.source !== null && i.catalyst !== null && pair.length === 2 && pair.every(isStopOut)) {
    const done = sessionsSince(i.sessions, pair[0].exitDate, i.today);
    pairValue = `2 stop-outs in a row, ${done}/${SOURCE_PAUSE_SESSIONS} sessions`;
    paused = done < SOURCE_PAUSE_SESSIONS;
  }
  out.push({ name: "source_cooldown", pass: !paused, value: pairValue, limit: "2 consecutive stop-outs pause the source x catalyst for 2 sessions", ...(paused ? { note: "source_paused" } : {}) });

  // Sector cap: at most 3 positions and 25% of equity in one sector, including this order.
  const sameSector = i.exposures.filter((e) => e.sector === i.sector);
  const equity = new Decimal(i.equity);
  const sectorValue = sameSector.reduce((a, e) => a.plus(new Decimal(e.marketValue || "0")), new Decimal(0)).plus(new Decimal(i.newNotional || "0"));
  const sectorPct = equity.gt(0) ? sectorValue.div(equity) : new Decimal(Infinity);
  const sectorOk = sameSector.length < SECTOR_MAX_POSITIONS && sectorPct.lte(SECTOR_MAX_EQUITY_PCT);
  out.push({
    name: "sector_cap",
    pass: sectorOk,
    value: `${i.sector}: ${sameSector.length} positions, ${sectorPct.isFinite() ? sectorPct.mul(100).toFixed(1) : "inf"}% with this order`,
    limit: `<${SECTOR_MAX_POSITIONS} positions and <=${Number(SECTOR_MAX_EQUITY_PCT) * 100}% of equity`,
    transient: true,
    ...(sectorOk ? {} : { note: sameSector.length >= SECTOR_MAX_POSITIONS ? "sector_position_cap" : "sector_equity_cap" }),
  });

  out.push({
    name: "entries_per_tick",
    pass: i.entriesThisTick < MAX_ENTRIES_PER_TICK,
    value: String(i.entriesThisTick),
    limit: `<${MAX_ENTRIES_PER_TICK} new entries per tick`,
    transient: true,
    ...(i.entriesThisTick < MAX_ENTRIES_PER_TICK ? {} : { note: "tick_entry_limit" }),
  });

  const day = ratio(i.equity, i.prevCloseEquity);
  out.push({
    name: "daily_loss_halt",
    pass: day === null || day > DAILY_LOSS_HALT,
    value: fmtPct(day),
    limit: `> ${DAILY_LOSS_HALT * 100}% on the day`,
    transient: true,
    ...(day !== null && day <= DAILY_LOSS_HALT ? { note: "daily_loss_halt" } : day === null ? { note: "no_history" } : {}),
  });
  const roll = ratio(i.equity, i.threeSessionsAgoEquity);
  out.push({
    name: "rolling_loss_halt",
    pass: roll === null || roll > ROLLING_LOSS_HALT,
    value: fmtPct(roll),
    limit: `> ${ROLLING_LOSS_HALT * 100}% over 3 sessions`,
    transient: true,
    ...(roll !== null && roll <= ROLLING_LOSS_HALT ? { note: "rolling_loss_halt" } : roll === null ? { note: "no_history" } : {}),
  });

  const spyBad = i.spyChange !== null && i.spyChange < SPY_DROP_PAUSE;
  const vixBad = i.vixyChange !== null && i.vixyChange > VIXY_RISE_PAUSE;
  out.push({
    name: "market_regime",
    pass: !spyBad && !vixBad,
    value: `SPY ${fmtPct(i.spyChange)} VIXY ${fmtPct(i.vixyChange)}`,
    limit: `SPY >= ${SPY_DROP_PAUSE * 100}% and VIXY <= +${VIXY_RISE_PAUSE * 100}% intraday`,
    transient: true,
    ...(spyBad ? { note: "regime_spy_drop" } : vixBad ? { note: "regime_vixy_spike" } : i.spyChange === null || i.vixyChange === null ? { note: "regime_data_unavailable" } : {}),
  });
  return out;
}

/** Consecutive stop-outs from the most recent closed trade backwards; a win or any other exit ends the run. */
export function losingStreak(closedNewestFirst: readonly ClosedTradeLite[]): number {
  let n = 0;
  for (const t of closedNewestFirst) {
    if (!isStopOut(t)) break;
    n += 1;
  }
  return n;
}

export type StreakAction = "bump" | "reset" | null;

/**
 * 3 stop-outs in a row raise min_score by 0.05 (one automatic rule version, not stacked). The bump is undone by an
 * automatic version once a trade that closed after the bump is a win.
 */
export function decideStreakAction(args: { closedNewestFirst: readonly ClosedTradeLite[]; bumpActive: boolean; bumpAt: Date | null }): StreakAction {
  const latest = args.closedNewestFirst[0];
  if (args.bumpActive) {
    if (latest && isWin(latest) && latest.exitAt && args.bumpAt && latest.exitAt.getTime() > args.bumpAt.getTime()) return "reset";
    return null;
  }
  return losingStreak(args.closedNewestFirst) >= STREAK_LENGTH ? "bump" : null;
}
