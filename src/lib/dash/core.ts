import { STARTING_NAV } from "@/lib/reports/facts";
import { inPilot, periodChange } from "./pilot";
import { getDb } from "@/db/client";
import type { Session } from "@/lib/calendar/sessions";
import { readAccountSafely } from "@/lib/public/accountCache";
import type { AccountSnapshot } from "@/lib/public/account";
import { etDateOf } from "@/lib/public/format";
import { computeScoreboard, type Scoreboard } from "@/lib/public/scoreboard";
import { loadDaily, loadEquityHistory, loadSessionsSafely, loadTrades, type DailyRec, type EquityPoint, type TradeRec } from "./book";
import { exitsTimeline, type ExitsTimeline } from "./exits";
import {
  equitySeries,
  isOpen,
  openRisk,
  positionViews,
  returnsVsStart,
  scoreInputsFromTrades,
  weekStart,
  winStats,
  type OpenRisk,
  type PositionView,
  type Returns,
  type SeriesPoint,
} from "./metrics";

// Shared page data. assembleCore is pure (tested); loadCore does the reads. A database failure gives null so a page
// can say "temporarily unavailable"; a broker failure only nulls the account (figures show dashes).

export interface RawCore {
  now: Date;
  account: AccountSnapshot | null;
  trades: TradeRec[];
  sessions: Session[] | null;
  daily: DailyRec[];
  history: EquityPoint[];
}

export interface Core extends RawCore {
  todayEt: string;
  open: TradeRec[];
  positions: PositionView[];
  board: Scoreboard;
  returns: Returns;
  risk: OpenRisk;
  series: SeriesPoint[];
  dayPnl: string | null;
  weekPnl: string | null;
  exits: ExitsTimeline;
  stats: ReturnType<typeof winStats>;
  asOf: Date;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function assembleCore(raw: RawCore): Core {
  const todayEt = etDateOf(raw.now);
  const open = raw.trades.filter(isOpen);
  const positions = positionViews(open, raw.account, raw.sessions, todayEt);
  const stats = winStats(raw.trades.filter(t => inPilot(
    t.entryAt && etDateOf(t.entryAt), t.exitAt && etDateOf(t.exitAt),
  )));
  const board = computeScoreboard({ account: raw.account, ...scoreInputsFromTrades(raw.trades), completedCount: stats.n, sessions: raw.sessions, todayEt });
  const equity = raw.account?.equity ?? null;
  return {
    ...raw,
    todayEt,
    open,
    positions,
    board,
    returns: returnsVsStart(equity),
    risk: openRisk(positions, equity),
    series: equitySeries(raw.history, equity, todayEt).filter(p => !p.date.endsWith("~start")),
    dayPnl: periodChange(raw.history, raw.sessions, equity, todayEt, STARTING_NAV),
    weekPnl: periodChange(raw.history, raw.sessions, equity, weekStart(todayEt), STARTING_NAV),
    exits: exitsTimeline(positions, raw.sessions, todayEt),
    stats,
    asOf: raw.account?.asOf ?? raw.now,
  };
}

/** Reads everything the views share. Returns null only when Postgres itself is unreachable. */
export async function loadCore(now: Date = new Date()): Promise<Core | null> {
  try {
    const db = getDb();
    const todayEt = etDateOf(now);
    const [account, trades, sessions, daily] = await Promise.all([
      readAccountSafely(),
      loadTrades(db),
      loadSessionsSafely(db, addDays(todayEt, -14), addDays(todayEt, 21)),
      loadDaily(db).catch(() => [] as DailyRec[]),
    ]);
    const history = await loadEquityHistory(db, daily);
    return assembleCore({ now, account, trades, sessions, daily, history });
  } catch {
    // No error detail leaves the server.
    return null;
  }
}
