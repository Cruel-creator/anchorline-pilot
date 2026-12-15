// Alpaca trading calendar fetch for one whole year (FND-06). Sessions are never derived
// from weekday arithmetic. SDK call first; if it throws or returns nothing (open assumption
// A2: timestamp-form start/end), a guarded raw GET on the paper host. The raw path bypasses the
// SDK middleware, so it re-asserts paper-only and the host allow-list itself (T-01-26).
import { getAlpacaEnv } from "@/lib/env";
import { ALLOWED_HOSTS, PAPER_HOST, PaperGuardError, assertPaperOnly } from "./guard";

/** One session as Alpaca reports it: ET trading date and ET local open and close. */
export type RawDay = { date: string; open: string; close: string };

type SdkDay = { date: Date; open: string; close: string };
/** The slice of the guarded SDK client this module needs. */
export interface CalendarCapableClient {
  trading: {
    calendar: {
      legacyCalendar(req?: { start?: Date; end?: Date }): Promise<SdkDay[]>;
    };
  };
}

export type CalendarPath = "sdk" | "raw";

export interface CalendarSourceDeps {
  fetchApi?: typeof fetch;
  env?: Readonly<Record<string, string | undefined>>;
  /** Called with the path that produced the result (recorded for assumption A2). */
  onPath?: (path: CalendarPath) => void;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

function checkYear(year: number, days: RawDay[]): RawDay[] {
  if (days.length === 0) throw new Error(`CALENDAR_EMPTY: no sessions returned for ${year}`);
  for (const d of days) {
    if (!DATE_RE.test(d.date) || !TIME_RE.test(d.open) || !TIME_RE.test(d.close) || !d.date.startsWith(`${year}-`)) {
      throw new Error(`CALENDAR_BAD_ROW: unexpected calendar row for ${year}`);
    }
  }
  return days;
}

async function viaSdk(alpaca: CalendarCapableClient, year: number): Promise<RawDay[]> {
  const rows = await alpaca.trading.calendar.legacyCalendar({
    start: new Date(Date.UTC(year, 0, 1)),
    end: new Date(Date.UTC(year, 11, 31)),
  });
  // The SDK returns UTC midnight: slice the ISO string, never use getDate (T-01-27).
  return rows.map((r) => ({ date: r.date.toISOString().slice(0, 10), open: r.open, close: r.close }));
}

async function viaRaw(year: number, deps: CalendarSourceDeps): Promise<RawDay[]> {
  const env = deps.env ?? getAlpacaEnv();
  assertPaperOnly(env);
  const creds = getAlpacaEnv(env);
  const url = new URL(`https://${PAPER_HOST}/v2/calendar`);
  url.searchParams.set("start", `${year}-01-01`);
  url.searchParams.set("end", `${year}-12-31`);
  if (url.protocol !== "https:" || !ALLOWED_HOSTS.has(url.hostname)) {
    throw new PaperGuardError("PAPER_GUARD: blocked host");
  }
  const res = await (deps.fetchApi ?? fetch)(url.toString(), {
    method: "GET",
    headers: { "APCA-API-KEY-ID": creds.ALPACA_KEY_ID, "APCA-API-SECRET-KEY": creds.ALPACA_SECRET_KEY },
  });
  if (!res.ok) throw new Error(`CALENDAR_HTTP_${res.status}`);
  const json: unknown = await res.json();
  if (!Array.isArray(json)) throw new Error("CALENDAR_BAD_ROW: response is not a list");
  return json.map((r: { date?: unknown; open?: unknown; close?: unknown }) => ({
    date: String(r.date),
    open: String(r.open),
    close: String(r.close),
  }));
}

/** Raw sessions for Jan 1 to Dec 31 of `year`. */
export async function fetchCalendarYear(
  alpaca: CalendarCapableClient,
  year: number,
  deps: CalendarSourceDeps = {},
): Promise<RawDay[]> {
  let days: RawDay[] = [];
  try {
    days = await viaSdk(alpaca, year);
  } catch {
    days = [];
  }
  if (days.length > 0) {
    deps.onPath?.("sdk");
    return checkYear(year, days);
  }
  const raw = await viaRaw(year, deps);
  deps.onPath?.("raw");
  return checkYear(year, raw);
}
