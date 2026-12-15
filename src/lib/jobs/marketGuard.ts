import { format } from "date-fns";
import { tz } from "@date-fns/tz";
import type { getDb } from "@/db/client";
import type { CalendarCapableClient } from "@/lib/alpaca/calendarSource";
import { AlpacaMarketClock, type ClockCapableClient } from "@/lib/calendar/marketClock";
import { ensureCalendarYears, loadSessions } from "@/lib/calendar/repository";
import { EXCHANGE_TZ, sessionOn } from "@/lib/calendar/sessions";

// Market guard for the job runner (FND-03). Both answers come from Alpaca (live clock) or the
// whole-year calendar cache; any failure throws, and the runner treats a throw as "unavailable"
// and does not run the handler (fail closed).
export interface MarketGuard {
  /** True when `now` falls on an Alpaca trading session date (ET), per the cached calendar. */
  isSessionDay(now: Date): Promise<boolean>;
  /** True when Alpaca's clock says the market is open right now. */
  isMarketOpen(): Promise<boolean>;
}

type GuardDb = Pick<ReturnType<typeof getDb>, "select" | "transaction">;

export function createMarketGuard(deps: {
  db: GuardDb;
  alpaca: ClockCapableClient & CalendarCapableClient;
}): MarketGuard {
  const clock = new AlpacaMarketClock(deps.alpaca);
  return {
    async isSessionDay(now) {
      const etDate = format(now, "yyyy-MM-dd", { in: tz(EXCHANGE_TZ) });
      await ensureCalendarYears(deps.db, deps.alpaca, [Number(etDate.slice(0, 4))]);
      const sessions = await loadSessions(deps.db, etDate, etDate);
      return sessionOn(sessions, etDate) !== undefined;
    },
    isMarketOpen: () => clock.isOpen(),
  };
}
