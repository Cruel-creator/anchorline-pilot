import { getFinnhubEnv } from "@/lib/env";
import { safeErrorText } from "@/lib/redact";
import { newsHeuristicEarnings, type EarningsCheck, type EarningsSource } from "./earnings";

// Finnhub free earnings calendar: GET /api/v1/calendar/earnings?from&to&symbol, auth via the X-Finnhub-Token header
// (never the token query param, so the key cannot land in URLs or logs). Response: earningsCalendar[] with
// date (YYYY-MM-DD), symbol, hour (bmo | amc | dmh). Any failure degrades to the news headline heuristic; a Finnhub
// outage never blocks or unblocks an entry on its own.

const ENDPOINT = "https://finnhub.io/api/v1/calendar/earnings";
/** Spec 12.1 is "next 3 sessions"; 5 calendar days covers 3 sessions across a weekend. Holidays only widen it. */
export const WINDOW_DAYS = 5;
export const FINNHUB_TIMEOUT_MS = 10_000;
const MARKET_OPEN_MINUTES = 9 * 60 + 30;

interface FinnhubRow {
  date?: unknown;
  symbol?: unknown;
  hour?: unknown;
}

function etParts(d: Date): { date: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function createFinnhubEarningsSource(opts: { apiKey: string; fetch?: typeof fetch; timeoutMs?: number }): EarningsSource {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? FINNHUB_TIMEOUT_MS;
  const cache = new Map<string, EarningsCheck>();

  return {
    async check({ symbol, now, news }) {
      const { date: today, minutes } = etParts(now);
      const key = `${symbol}|${today}|${minutes >= MARKET_OPEN_MINUTES ? "open" : "pre"}`;
      const hit = cache.get(key);
      if (hit) return hit;
      try {
        const to = addDays(today, WINDOW_DAYS);
        const url = `${ENDPOINT}?${new URLSearchParams({ from: today, to, symbol }).toString()}`;
        const res = await doFetch(url, { headers: { "X-Finnhub-Token": opts.apiKey }, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) throw new Error(`finnhub_http_${res.status}`);
        const body = (await res.json()) as { earningsCalendar?: unknown };
        if (!Array.isArray(body.earningsCalendar)) throw new Error("finnhub_bad_shape");
        let result: EarningsCheck = { status: "ok", soon: false, source: "finnhub", evidence: null };
        for (const row of body.earningsCalendar as FinnhubRow[]) {
          if (typeof row.date !== "string" || row.symbol !== symbol || row.date < today || row.date > to) continue;
          // Before-open report today is already out once the session has opened: that is a result, not a preview.
          if (row.date === today && row.hour === "bmo" && minutes >= MARKET_OPEN_MINUTES) continue;
          result = { status: "ok", soon: true, source: "finnhub", evidence: `${symbol} earnings ${row.date}${typeof row.hour === "string" && row.hour ? ` ${row.hour}` : ""}` };
          break;
        }
        cache.set(key, result);
        return result;
      } catch (err) {
        const fallback = await newsHeuristicEarnings.check({ symbol, now, news });
        return { ...fallback, source: `news_heuristic_fallback(finnhub_unavailable: ${safeErrorText(err).slice(0, 60)})` };
      }
    },
  };
}

/** Finnhub when FINNHUB_API_KEY is set, else the news headline heuristic. */
export function createEarningsSource(opts: { fetch?: typeof fetch } = {}): EarningsSource {
  let key: string | undefined;
  try {
    key = getFinnhubEnv().FINNHUB_API_KEY;
  } catch {
    key = undefined;
  }
  return key ? createFinnhubEarningsSource({ apiKey: key, ...(opts.fetch ? { fetch: opts.fetch } : {}) }) : newsHeuristicEarnings;
}
