import { ALLOWED_HOSTS, PaperGuardError } from "@/lib/alpaca/guard";
import { getAlpacaEnv } from "@/lib/env";
import Decimal from "decimal.js";
import { etDateOf } from "@/lib/public/format";

// SPY weekly return for the weekly summary: a read-only GET of daily bars from the Alpaca market data host
// (allow-listed in the paper guard). Any failure gives null and the summary says the comparison is unavailable.

export interface BenchmarkReader {
  /** Fraction as a string ("0.008123"), close on toDate over close on fromDate; null when it cannot be read. */
  getReturn(fromDate: string, toDate: string): Promise<string | null>;
}

export function createAlpacaBenchmark(fetchApi: typeof fetch = fetch, symbol = "SPY"): BenchmarkReader {
  return {
    async getReturn(fromDate, toDate) {
      try {
        const env = getAlpacaEnv();
        const url = new URL(`https://data.alpaca.markets/v2/stocks/${symbol}/bars`);
        url.searchParams.set("timeframe", "1Day");
        url.searchParams.set("start", `${fromDate}T00:00:00Z`);
        url.searchParams.set("end", `${toDate}T23:59:59Z`);
        url.searchParams.set("adjustment", "all");
        url.searchParams.set("feed", "iex");
        url.searchParams.set("limit", "20");
        if (!ALLOWED_HOSTS.has(url.hostname)) throw new PaperGuardError("PAPER_GUARD: blocked host");
        const res = await fetchApi(url.toString(), {
          method: "GET",
          headers: { "APCA-API-KEY-ID": env.ALPACA_KEY_ID, "APCA-API-SECRET-KEY": env.ALPACA_SECRET_KEY },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return null;
        return spyReturnFromBars(((await res.json()) as { bars?: { t?: string; c?: number }[] }).bars ?? [], fromDate, toDate);
      } catch {
        return null;
      }
    },
  };
}

/** Pure: the return between the bar on fromDate and the bar on toDate (ET dates); null when either is missing. */
export function spyReturnFromBars(bars: readonly { t?: string; c?: number }[], fromDate: string, toDate: string): string | null {
  const at = (d: string) => bars.find((b) => typeof b.t === "string" && etDateOf(new Date(b.t)) === d && typeof b.c === "number" && b.c > 0);
  const a = at(fromDate);
  const b = at(toDate);
  if (!a || !b) return null;
  return new Decimal(b.c as number).div(a.c as number).minus(1).toFixed(6);
}
