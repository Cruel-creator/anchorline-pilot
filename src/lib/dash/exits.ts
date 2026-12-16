import type { Session } from "@/lib/calendar/sessions";
import { D, dec } from "./num";
import type { PositionView } from "./metrics";

// Upcoming-exits timeline (12.6): next three sessions, one chip per open position with its planned exit, hard
// deadline, stop and target and the distance to each. Overdue chips are listed first and flagged.

export interface ExitChip {
  tradeId: string;
  symbol: string;
  plannedExitDate: string | null;
  exitByDate: string | null;
  last: string | null;
  stop: string | null;
  target: string | null;
  /** Fraction of the last price down to the stop (positive number), null when unknown. */
  distStop: string | null;
  /** Fraction of the last price up to the target. */
  distTarget: string | null;
  dayK: number;
  dayN: number;
  overdue: boolean;
  /** Open gain or loss so far: signed dollars and a fraction, null when the last price is unknown. */
  pnl: string | null;
  pnlPct: string | null;
}

export interface ExitColumn {
  date: string;
  chips: ExitChip[];
}

export interface ExitsTimeline {
  overdue: ExitChip[];
  columns: ExitColumn[];
  /** Open positions whose planned exit falls after the third session shown. */
  later: ExitChip[];
}

function chipOf(p: PositionView): ExitChip {
  const last = dec(p.last);
  const stop = dec(p.stop);
  const target = dec(p.target);
  return {
    tradeId: p.tradeId,
    symbol: p.symbol,
    plannedExitDate: p.plannedExitDate,
    exitByDate: p.exitByDate,
    last: p.last,
    stop: p.stop,
    target: p.target,
    distStop: last && stop && last.gt(0) ? last.minus(stop).div(last).toFixed(6) : null,
    distTarget: last && target && last.gt(0) ? target.minus(last).div(last).toFixed(6) : null,
    dayK: p.dayK,
    dayN: p.dayN,
    overdue: p.overdue,
    pnl: p.pnl,
    pnlPct: p.pnlPct,
  };
}

export function exitsTimeline(positions: readonly PositionView[], sessions: readonly Session[] | null, todayEt: string, horizon = 3): ExitsTimeline {
  const upcoming = (sessions ?? []).filter((s) => s.date >= todayEt).slice(0, horizon);
  const columns: ExitColumn[] = upcoming.map((s) => ({ date: s.date, chips: [] }));
  const overdue: ExitChip[] = [];
  const later: ExitChip[] = [];
  const sorted = [...positions].sort((a, b) => (a.plannedExitDate ?? a.exitByDate ?? "9999").localeCompare(b.plannedExitDate ?? b.exitByDate ?? "9999") || a.symbol.localeCompare(b.symbol));
  for (const p of sorted) {
    const chip = chipOf(p);
    if (p.overdue) {
      overdue.push(chip);
      continue;
    }
    const planned = p.plannedExitDate ?? p.exitByDate;
    if (columns.length === 0 || planned === null) {
      later.push(chip);
      continue;
    }
    // The first shown session on or after the planned date; none means it falls beyond the horizon.
    const col = columns.find((c) => c.date >= planned);
    if (col) col.chips.push(chip);
    else later.push(chip);
  }
  return { overdue, columns, later };
}

/** "-2.4%" style distance, with the sign shown by the caller's wording. */
export function distPct(fraction: string | null): string {
  const d = dec(fraction);
  if (!d) return "—";
  return `${d.times(100).toDecimalPlaces(1, D.ROUND_HALF_UP).toFixed(1)}%`;
}
