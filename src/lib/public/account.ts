import { systemClock, type Clock } from "@/lib/clock";
import type { BrokerPort } from "@/lib/trading/broker";

// The only place that maps the broker account and position views into what reports and public pages read
// (Phase 3). Read calls only: this module never submits or cancels an order.

export interface AccountSnapshot {
  equity: string;
  cash: string;
  positions: { symbol: string; qty: string; marketValue: string }[];
  asOf: Date;
}

export interface AccountReader {
  getAccountSnapshot(): Promise<AccountSnapshot>;
}

export function createBrokerAccountReader(broker: Pick<BrokerPort, "getAccount" | "getPositions">, clock: Clock = systemClock): AccountReader {
  return {
    async getAccountSnapshot() {
      const [account, positions] = await Promise.all([broker.getAccount(), broker.getPositions()]);
      if (!account.equity || !account.cash) throw new Error("ACCOUNT_UNAVAILABLE: equity or cash missing");
      return {
        equity: account.equity,
        cash: account.cash,
        positions: positions.map((p) => ({ symbol: p.symbol, qty: p.qty, marketValue: p.marketValue })),
        asOf: clock.now(),
      };
    },
  };
}
