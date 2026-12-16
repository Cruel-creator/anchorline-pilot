import {
  ensureSafetyConfig,
  readSafetyState,
  type SafetyState,
} from "@/lib/alpaca/account";
import { OrdersDisabledError, type AlpacaClient } from "@/lib/alpaca/client";
import { createTradingRuntime } from "@/lib/calendar/runtime";
import { easternDate } from "./exits";

// Broker port (D-25). Every Alpaca read and write the trading code needs sits behind this interface; this
// file is the only user of the SDK's trading and market-data surfaces. Money stays a string. Writes go through
// the SDK order builders (never raw fetch), so the Phase 1 write gate and host allow-list always apply.
// SDK 6.3.0 method names, confirmed from the installed declarations:
//   trading.clock.legacyClock, trading.account.getAccount (via readSafetyState), trading.positions.getAllOpenPositions,
//   trading.orders.getAllOrders / getOrderByOrderID / getOrderByClientOrderId / limit / market / deleteOrderByOrderID,
//   trading.assets.getV2AssetsSymbolOrAssetId, trading.accountActivities.getAccountActivitiesByActivityType,
//   marketData.stocks.stockLatestQuoteSingle.

export { OrdersDisabledError };

export interface BrokerClock {
  isOpen: boolean;
  timestamp: Date;
  nextOpen: Date;
  nextClose: Date;
}

export interface BrokerAccount {
  equity: string;
  cash: string;
  status: string;
  tradingBlocked: boolean;
}

export interface BrokerPosition {
  symbol: string;
  qty: string;
  marketValue: string;
  avgEntryPrice: string;
  side: string;
}

export interface BrokerOrder {
  id: string;
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  type: string;
  status: string;
  qty: string;
  filledQty: string;
  filledAvgPrice: string | null;
  limitPrice: string | null;
  submittedAt: Date | null;
  /** The order as JSON (dates as ISO strings). Nothing but the order is ever put here. */
  raw: unknown;
}

export interface FillActivity {
  activityId: string;
  orderId: string;
  symbol: string;
  side: string;
  qty: string;
  price: string;
  transactionTime: Date;
}

export interface BrokerQuote {
  bid: string;
  ask: string;
}

export interface BrokerAsset {
  symbol: string;
  tradable: boolean;
  status: string;
}

/** Latest trade plus the day's open and the previous close (read-only market data). */
export interface BrokerPrice {
  price: string;
  /** Today's session open, when the daily bar exists. */
  dayOpen: string | null;
  /** ET date of that daily bar. */
  dayDate: string | null;
  prevClose: string | null;
}

export interface BrokerBar {
  /** ET trading date. */
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SubmitOrderRequest {
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  type: "limit" | "market";
  /** Whole shares. */
  qty: number;
  /** Required for limit orders. */
  limitPrice?: string;
  timeInForce: "day";
}

export interface BrokerPort {
  getClock(): Promise<BrokerClock>;
  getSafetyState(): Promise<SafetyState>;
  ensureSafety(): Promise<{ changed: boolean; state: SafetyState }>;
  getAccount(): Promise<BrokerAccount>;
  getPositions(): Promise<BrokerPosition[]>;
  getOpenOrders(): Promise<BrokerOrder[]>;
  getOrder(alpacaOrderId: string): Promise<BrokerOrder | null>;
  getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null>;
  getQuote(symbol: string): Promise<BrokerQuote | null>;
  getAsset(symbol: string): Promise<BrokerAsset | null>;
  getFillActivities(afterIso: string): Promise<FillActivity[]>;
  /** Read-only. Null when the symbol has no trade data. */
  getPrice(symbol: string): Promise<BrokerPrice | null>;
  /** Read-only daily bars, oldest first, covering about `calendarDays` days back from now. */
  getDailyBars(symbol: string, calendarDays: number): Promise<BrokerBar[]>;
  submitOrder(request: SubmitOrderRequest): Promise<BrokerOrder>;
  cancelOrder(alpacaOrderId: string): Promise<void>;
}

const OPEN_ORDER_STATUSES = new Set(["new", "accepted", "pending_new", "partially_filled", "pending_cancel", "pending_replace", "held", "accepted_for_bidding", "calculated", "stopped", "suspended"]);
export const isWorkingStatus = (status: string): boolean => OPEN_ORDER_STATUSES.has(status);

function httpStatus(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err) {
    const s = (err as { status?: unknown }).status;
    if (typeof s === "number") return s;
  }
  return undefined;
}

type SdkOrder = {
  id?: string;
  clientOrderId?: string;
  symbol?: string;
  side?: string;
  orderType?: string;
  type?: string;
  status?: unknown;
  qty?: string | null;
  filledQty?: string;
  filledAvgPrice?: string | null;
  limitPrice?: string | null;
  submittedAt?: Date | null;
  createdAt?: Date;
};

export function mapOrder(o: SdkOrder): BrokerOrder {
  return {
    id: String(o.id ?? ""),
    clientOrderId: String(o.clientOrderId ?? ""),
    symbol: String(o.symbol ?? "").toUpperCase(),
    side: o.side === "sell" ? "sell" : "buy",
    type: String(o.orderType ?? o.type ?? ""),
    status: String(o.status ?? ""),
    qty: o.qty ?? "0",
    filledQty: o.filledQty ?? "0",
    filledAvgPrice: o.filledAvgPrice ?? null,
    limitPrice: o.limitPrice ?? null,
    submittedAt: o.submittedAt ?? o.createdAt ?? null,
    raw: JSON.parse(JSON.stringify(o)) as unknown,
  };
}

/**
 * The Alpaca adapter. `writesAllowed` decides whether the underlying SDK client may send non-GET requests at
 * all (the Phase 1 middleware enforces it again). `alpaca` is a test seam for contract tests; production
 * always goes through createTradingRuntime, which asserts paper-only.
 */
export function createAlpacaBroker(opts: { writesAllowed: boolean; alpaca?: AlpacaClient }): BrokerPort {
  const alpaca = opts.alpaca ?? createTradingRuntime({ ordersEnabled: opts.writesAllowed }).alpaca;

  return {
    async getClock() {
      const c = await alpaca.trading.clock.legacyClock();
      return { isOpen: c.isOpen, timestamp: c.timestamp, nextOpen: c.nextOpen, nextClose: c.nextClose };
    },
    getSafetyState: () => readSafetyState(alpaca),
    ensureSafety: () => ensureSafetyConfig(alpaca),
    async getAccount() {
      const a = await alpaca.trading.account.getAccount();
      return {
        equity: a.equity ?? "",
        cash: a.cash ?? "",
        status: String(a.status),
        tradingBlocked: a.tradingBlocked === true,
      };
    },
    async getPositions() {
      const ps = await alpaca.trading.positions.getAllOpenPositions();
      return ps.map((p) => ({
        symbol: p.symbol.toUpperCase(),
        qty: p.qty,
        marketValue: p.marketValue,
        avgEntryPrice: p.avgEntryPrice,
        side: String(p.side),
      }));
    },
    async getOpenOrders() {
      const os = await alpaca.trading.orders.getAllOrders({ status: "open", limit: 500 });
      return os.map((o) => mapOrder(o as SdkOrder));
    },
    async getOrder(alpacaOrderId) {
      try {
        return mapOrder((await alpaca.trading.orders.getOrderByOrderID({ orderId: alpacaOrderId })) as SdkOrder);
      } catch (err) {
        if (httpStatus(err) === 404) return null;
        throw err;
      }
    },
    async getOrderByClientId(clientOrderId) {
      try {
        return mapOrder((await alpaca.trading.orders.getOrderByClientOrderId({ clientOrderId })) as SdkOrder);
      } catch (err) {
        if (httpStatus(err) === 404) return null;
        throw err;
      }
    },
    async getQuote(symbol) {
      try {
        // Free plans only serve the IEX feed, so it is requested explicitly.
        const r = await alpaca.marketData.stocks.stockLatestQuoteSingle({ symbol, feed: "iex" });
        const q = r.quote;
        if (!q) return null;
        return { bid: String(q.bp), ask: String(q.ap) };
      } catch (err) {
        if (httpStatus(err) === 404) return null;
        throw err;
      }
    },
    async getAsset(symbol) {
      try {
        const a = await alpaca.trading.assets.getV2AssetsSymbolOrAssetId({ symbolOrAssetId: symbol });
        return { symbol: a.symbol, tradable: a.tradable === true, status: String(a.status) };
      } catch (err) {
        if (httpStatus(err) === 404) return null;
        throw err;
      }
    },
    async getPrice(symbol) {
      try {
        const r = await alpaca.marketData.stocks.stockSnapshotSingle({ symbol, feed: "iex" });
        const p = r.latestTrade?.p ?? r.minuteBar?.c ?? r.dailyBar?.c;
        if (typeof p !== "number" || !Number.isFinite(p) || p <= 0) return null;
        return {
          price: String(p),
          dayOpen: r.dailyBar ? String(r.dailyBar.o) : null,
          dayDate: r.dailyBar ? easternDate(r.dailyBar.t) : null,
          prevClose: r.prevDailyBar ? String(r.prevDailyBar.c) : null,
        };
      } catch (err) {
        if (httpStatus(err) === 404) return null;
        throw err;
      }
    },
    async getDailyBars(symbol, calendarDays) {
      const end = new Date();
      const start = new Date(end.getTime() - calendarDays * 86_400_000);
      const out: BrokerBar[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 5; page += 1) {
        const r = await alpaca.marketData.stocks.stockBars({
          symbols: symbol,
          timeframe: "1Day",
          start,
          limit: 1000,
          adjustment: ["split"],
          feed: "iex",
          sort: "asc",
          ...(pageToken ? { pageToken } : {}),
        });
        for (const b of r.bars?.[symbol] ?? []) {
          out.push({ date: easternDate(b.t), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });
        }
        pageToken = (r as { nextPageToken?: string | null }).nextPageToken ?? undefined;
        if (!pageToken) break;
      }
      return out;
    },
    async getFillActivities(afterIso) {
      const out: FillActivity[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const rows = (await alpaca.trading.accountActivities.getAccountActivitiesByActivityType({
          activityType: "FILL",
          after: new Date(afterIso),
          direction: "asc",
          pageSize: 100,
          ...(pageToken ? { pageToken } : {}),
        })) as unknown as Array<{
          id?: string;
          orderId?: string;
          symbol?: string;
          side?: string;
          qty?: string;
          price?: string;
          transactionTime?: Date;
        }>;
        for (const r of rows) {
          if (!r.id || !r.orderId || !r.qty || !r.price || !r.transactionTime) continue;
          out.push({
            activityId: r.id,
            orderId: r.orderId,
            symbol: String(r.symbol ?? "").toUpperCase(),
            side: String(r.side ?? ""),
            qty: r.qty,
            price: r.price,
            transactionTime: r.transactionTime,
          });
        }
        if (rows.length < 100) break;
        pageToken = rows[rows.length - 1]?.id;
        if (!pageToken) break;
      }
      return out;
    },
    async submitOrder(req) {
      if (!opts.writesAllowed) throw new OrdersDisabledError("ORDERS_DISABLED: broker write blocked");
      if (!Number.isInteger(req.qty) || req.qty < 1) throw new Error("SUBMIT_ORDER: qty must be a whole number of shares");
      if (req.type === "limit") {
        if (!req.limitPrice) throw new Error("SUBMIT_ORDER: limit order needs a limit price");
        return mapOrder(
          (await alpaca.trading.orders.limit({
            symbol: req.symbol,
            side: req.side,
            qty: req.qty,
            limitPrice: req.limitPrice,
            timeInForce: req.timeInForce,
            clientOrderId: req.clientOrderId,
          })) as SdkOrder,
        );
      }
      return mapOrder(
        (await alpaca.trading.orders.market({
          symbol: req.symbol,
          side: req.side,
          qty: req.qty,
          timeInForce: req.timeInForce,
          clientOrderId: req.clientOrderId,
        })) as SdkOrder,
      );
    },
    async cancelOrder(alpacaOrderId) {
      if (!opts.writesAllowed) throw new OrdersDisabledError("ORDERS_DISABLED: broker write blocked");
      await alpaca.trading.orders.deleteOrderByOrderID({ orderId: alpacaOrderId });
    },
  };
}
