import { tz } from "@date-fns/tz";
import { format } from "date-fns";
import { exitBySession, MAX_HOLD_SESSIONS } from "@/lib/calendar/exitBy";
import { EXCHANGE_TZ, sessionOn, type Session } from "@/lib/calendar/sessions";
import type { ExitReason } from "./risk";

// Pure exit maths (EXIT-01, EXIT-02, D-20, D-21). Sessions come from Alpaca's cached calendar only: no weekday
// arithmetic, no process-time-zone dependence. Every date here is an Eastern (exchange) date.

const DEADLINE_DELAY_MINUTES = 15;

/** The Eastern (exchange) calendar date of an instant, YYYY-MM-DD. */
export const easternDate = (at: Date): string => format(at, "yyyy-MM-dd", { in: tz(EXCHANGE_TZ) });

export interface ExitDates {
  entryDate: string;
  /** Close of this session is the hard deadline (day 3, entry session counted as day 1). */
  exitByDate: string;
  /** The session the rule version plans to exit on (hold_sessions). */
  plannedExitDate: string;
}

/**
 * The entry session is the Eastern date of the first fill: a fill at 20:00 ET on the 23rd that arrives as the
 * 24th in UTC is still the 23rd. Throws CALENDAR_WINDOW_TOO_SHORT when the cached window cannot answer.
 */
export function computeExitDates(
  sessions: readonly Session[],
  entryAtUtc: Date,
  rules: { hold_sessions: number },
): ExitDates {
  const entryDate = easternDate(entryAtUtc);
  const hold = Math.min(Math.max(Math.trunc(rules.hold_sessions), 1), MAX_HOLD_SESSIONS);
  return {
    entryDate,
    exitByDate: exitBySession(sessions, entryDate, MAX_HOLD_SESSIONS).date,
    plannedExitDate: exitBySession(sessions, entryDate, hold).date,
  };
}

export interface DueTrade {
  exitByDate: string | null;
  plannedExitDate: string | null;
}

export interface DueResult {
  due: boolean;
  reason: ExitReason | null;
  maxAttempts: number;
  overdue: boolean;
  minutesToClose: number | null;
}

const NOT_DUE: DueResult = { due: false, reason: null, maxAttempts: 0, overdue: false, minutesToClose: null };

/**
 * D-21. Not due outside a session's open and close. Overdue (today after exit_by): due from the open.
 * Deadline day: due from 15 minutes after the open. Planned day (and later days before the deadline): due from
 * exit_window_minutes before the close. Up to 3 attempts in the last exit_extra_attempts_minutes or on
 * deadline and overdue days, otherwise 1. A trade with no exit_by_date is treated as overdue.
 */
export function dueExit(args: {
  trade: DueTrade;
  now: Date;
  sessions: readonly Session[];
  rules: { exit_window_minutes: number; exit_extra_attempts_minutes: number };
}): DueResult {
  const { trade, now, sessions, rules } = args;
  const today = easternDate(now);
  const session = sessionOn(sessions, today);
  if (!session) return NOT_DUE;
  const t = now.getTime();
  const open = session.openUtc.getTime();
  const close = session.closeUtc.getTime();
  if (t < open || t >= close) return NOT_DUE;
  const minutesToClose = Math.ceil((close - t) / 60_000);

  const exitBy = trade.exitByDate;
  if (exitBy === null || today > exitBy) {
    return { due: true, reason: "overdue", maxAttempts: 3, overdue: true, minutesToClose };
  }
  if (today === exitBy) {
    if (t < open + DEADLINE_DELAY_MINUTES * 60_000) return { ...NOT_DUE, minutesToClose };
    return { due: true, reason: "deadline", maxAttempts: 3, overdue: false, minutesToClose };
  }
  const planned = trade.plannedExitDate ?? exitBy;
  if (today < planned) return { ...NOT_DUE, minutesToClose };
  if (t < close - rules.exit_window_minutes * 60_000) return { ...NOT_DUE, minutesToClose };
  const extra = minutesToClose <= rules.exit_extra_attempts_minutes;
  return { due: true, reason: "time", maxAttempts: extra ? 3 : 1, overdue: false, minutesToClose };
}
