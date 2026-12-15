import { TZDate, tz } from "@date-fns/tz";
import { format } from "date-fns";
import type { RawDay } from "@/lib/alpaca/calendarSource";

// Pure session helpers (FND-06): no I/O, no process-time-zone dependence.

export const EXCHANGE_TZ = "America/New_York";

export interface Session {
  /** ET trading date, YYYY-MM-DD. */
  date: string;
  openUtc: Date;
  closeUtc: Date;
  earlyClose: boolean;
}

/** Builds open and close instants from ET wall-clock strings; correct across DST in any process zone. */
export function toSession(raw: RawDay): Session {
  const [y, m, d] = raw.date.split("-").map(Number);
  const [oh, om] = raw.open.split(":").map(Number);
  const [ch, cm] = raw.close.split(":").map(Number);
  const open = new TZDate(y, m - 1, d, oh, om, 0, EXCHANGE_TZ);
  const close = new TZDate(y, m - 1, d, ch, cm, 0, EXCHANGE_TZ);
  return { date: raw.date, openUtc: new Date(open.getTime()), closeUtc: new Date(close.getTime()), earlyClose: raw.close !== "16:00" };
}

export function sessionOn(sessions: readonly Session[], date: string): Session | undefined {
  return sessions.find((s) => s.date === date);
}

/** Index of the first session whose date is on or after `date`, or -1. */
export function nextSessionOnOrAfter(sessions: readonly Session[], date: string): number {
  return sessions.findIndex((s) => s.date >= date);
}

/** The session on the ET calendar date of `now` (open or not), if that date is a session. */
export function currentSession(sessions: readonly Session[], now: Date): Session | undefined {
  return sessionOn(sessions, format(now, "yyyy-MM-dd", { in: tz(EXCHANGE_TZ) }));
}

/** openUtc <= now < closeUtc (open inclusive, close exclusive). */
export function isOpenAt(sessions: readonly Session[], now: Date): boolean {
  const t = now.getTime();
  return sessions.some((s) => s.openUtc.getTime() <= t && t < s.closeUtc.getTime());
}

/** Whole minutes (rounded up) until the close of the open session; null when the market is closed. */
export function minutesToClose(sessions: readonly Session[], now: Date): number | null {
  const t = now.getTime();
  const open = sessions.find((s) => s.openUtc.getTime() <= t && t < s.closeUtc.getTime());
  return open ? Math.ceil((open.closeUtc.getTime() - t) / 60000) : null;
}
