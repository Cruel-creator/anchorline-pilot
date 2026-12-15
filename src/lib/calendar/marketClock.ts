import type { Clock } from "@/lib/clock";
import { currentSession, isOpenAt, type Session } from "./sessions";

// Market clock port (FND-06): live Alpaca implementation and a cache-backed one for tests and replay.
export interface MarketClockPort {
  isOpen(): Promise<boolean>;
  nextClose(): Promise<Date | null>;
}

/** The slice of the guarded SDK client this class needs. */
export interface ClockCapableClient {
  trading: {
    clock: {
      legacyClock(): Promise<{ isOpen: boolean; nextClose: Date }>;
    };
  };
}

export class AlpacaMarketClock implements MarketClockPort {
  constructor(private readonly alpaca: ClockCapableClient) {}

  async isOpen(): Promise<boolean> {
    return (await this.alpaca.trading.clock.legacyClock()).isOpen;
  }

  async nextClose(): Promise<Date | null> {
    return (await this.alpaca.trading.clock.legacyClock()).nextClose ?? null;
  }
}

/** Answers from cached sessions and an injected clock: no network. */
export class CalendarMarketClock implements MarketClockPort {
  constructor(
    private readonly sessions: readonly Session[],
    private readonly clock: Clock,
  ) {}

  async isOpen(): Promise<boolean> {
    return isOpenAt(this.sessions, this.clock.now());
  }

  /** Close of the session that is open now, else the close of the next session that has not closed yet. */
  async nextClose(): Promise<Date | null> {
    const now = this.clock.now();
    const today = currentSession(this.sessions, now);
    if (today && now.getTime() < today.closeUtc.getTime()) return today.closeUtc;
    const next = this.sessions.find((s) => s.closeUtc.getTime() > now.getTime());
    return next ? next.closeUtc : null;
  }
}
