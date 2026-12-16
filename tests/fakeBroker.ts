import Decimal from "decimal.js";
import type { SafetyState } from "@/lib/alpaca/account";
import {
  isWorkingStatus,
  type BrokerAccount,
  type BrokerAsset,
  type BrokerClock,
  type BrokerBar,
  type BrokerOrder,
  type BrokerPort,
  type BrokerPrice,
  type BrokerPosition,
  type BrokerQuote,
  type FillActivity,
  type SubmitOrderRequest,
} from "@/lib/trading/broker";

// In-memory BrokerPort double. Records every call in order; no network, no SDK.

export class FakeApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = status === undefined ? "FetchError" : "ApiError";
    if (status !== undefined) this.status = status;
  }
}

export type FillPolicy = "immediate" | "none" | "partial";
export type FailureMode = "timeout-after-accept" | "timeout-before-accept" | "reject-422" | "reject-403";

export interface FakeCall {
  method: string;
  args: unknown[];
}

export class FakeBroker implements BrokerPort {
  calls: FakeCall[] = [];
  clock: BrokerClock;
  account: BrokerAccount = { equity: "100000", cash: "100000", status: "ACTIVE", tradingBlocked: false };
  safety: SafetyState;
  positions: BrokerPosition[] = [];
  quotes = new Map<string, BrokerQuote | null>();
  assets = new Map<string, BrokerAsset | null>();
  book = new Map<string, BrokerOrder>();
  fills: FillActivity[] = [];
  fillPolicy: FillPolicy = "none";
  /** Consumed one per sell submit before falling back to fillPolicy (lets a test fill only the third attempt). */
  sellPolicies: FillPolicy[] = [];
  /** Fixed quantity for a "partial" fill; null means half the order. */
  partialFillQty: number | null = null;
  /** Market-order fill price per symbol (a limit order fills at its limit). */
  fillPrices = new Map<string, string>();
  /** Latest trade price per symbol (market data). A symbol with none returns null. */
  prices = new Map<string, BrokerPrice | null>();
  /** Daily bars per symbol, oldest first. */
  bars = new Map<string, BrokerBar[]>();
  /** A cancel stays pending_cancel for this many getOrder calls before the order becomes canceled. */
  cancelPendingPolls = 0;
  /** Reject (403) a sell while a buy is working on the symbol, like Alpaca's wash-trade protection. */
  enforceWashTrade = false;
  private pendingCancel = new Map<string, number>();
  /** One-shot: applies to the next submitOrder, then clears. */
  failNext: FailureMode | null = null;
  /** Make a read throw (infrastructure failure). */
  readFailure: Set<string> = new Set();
  private seq = 0;

  constructor(opts: { isOpen?: boolean; now?: Date } = {}) {
    const now = opts.now ?? new Date("2026-12-16T15:30:00Z");
    this.clock = {
      isOpen: opts.isOpen ?? true,
      timestamp: now,
      nextOpen: new Date(now.getTime() + 86_400_000),
      nextClose: new Date(now.getTime() + 3_600_000),
    };
    this.safety = {
      multiplier: "1",
      maxMarginMultiplier: "1",
      noShorting: true,
      shortingEnabled: false,
      cash: "100000",
      equity: "100000",
      buyingPower: "100000",
      status: "ACTIVE",
      tradingBlocked: false,
    };
  }

  private rec(method: string, ...args: unknown[]) {
    this.calls.push({ method, args });
    if (this.readFailure.has(method)) throw new FakeApiError(`fake read failure: ${method}`, 503);
  }

  count(method: string): number {
    return this.calls.filter((c) => c.method === method).length;
  }

  get writeCalls(): number {
    return this.count("submitOrder") + this.count("cancelOrder");
  }

  setQuote(symbol: string, bid: string, ask: string) {
    this.quotes.set(symbol, { bid, ask });
  }

  setAsset(symbol: string, tradable = true, status = "active") {
    this.assets.set(symbol, { symbol, tradable, status });
  }

  setPrice(symbol: string, price: string, extra: Partial<BrokerPrice> = {}) {
    this.prices.set(symbol, { price, dayOpen: null, dayDate: null, prevClose: null, ...extra });
  }

  async getPrice(symbol: string) {
    this.rec("getPrice", symbol);
    return this.prices.get(symbol) ?? null;
  }
  async getDailyBars(symbol: string, calendarDays: number) {
    this.rec("getDailyBars", symbol, calendarDays);
    return this.bars.get(symbol) ?? [];
  }

  setPosition(symbol: string, qty: string, marketValue: string) {
    this.positions = this.positions.filter((p) => p.symbol !== symbol);
    this.positions.push({ symbol, qty, marketValue, avgEntryPrice: "0", side: "long" });
  }

  async getClock() {
    this.rec("getClock");
    return this.clock;
  }
  async getSafetyState() {
    this.rec("getSafetyState");
    return this.safety;
  }
  async ensureSafety() {
    this.rec("ensureSafety");
    return { changed: false, state: this.safety };
  }
  async getAccount() {
    this.rec("getAccount");
    return this.account;
  }
  async getPositions() {
    this.rec("getPositions");
    return this.positions;
  }
  async getOpenOrders() {
    this.rec("getOpenOrders");
    return [...this.book.values()].filter((o) => isWorkingStatus(o.status));
  }
  async getOrder(id: string) {
    this.rec("getOrder", id);
    const o = [...this.book.values()].find((x) => x.id === id) ?? null;
    if (o && o.status === "pending_cancel") {
      const left = (this.pendingCancel.get(o.id) ?? 0) - 1;
      this.pendingCancel.set(o.id, left);
      if (left <= 0) {
        o.status = "canceled";
        this.pendingCancel.delete(o.id);
      }
    }
    return o;
  }
  async getOrderByClientId(clientOrderId: string) {
    this.rec("getOrderByClientId", clientOrderId);
    return this.book.get(clientOrderId) ?? null;
  }
  async getQuote(symbol: string) {
    this.rec("getQuote", symbol);
    return this.quotes.get(symbol) ?? null;
  }
  async getAsset(symbol: string) {
    this.rec("getAsset", symbol);
    return this.assets.get(symbol) ?? null;
  }
  async getFillActivities(afterIso: string) {
    this.rec("getFillActivities", afterIso);
    return this.fills.filter((f) => f.transactionTime.getTime() > Date.parse(afterIso));
  }

  async submitOrder(req: SubmitOrderRequest): Promise<BrokerOrder> {
    this.rec("submitOrder", req);
    const mode = this.failNext;
    this.failNext = null;
    if (mode === "timeout-before-accept") throw new FakeApiError("request timed out");
    if (mode === "reject-422") throw new FakeApiError("insufficient qty available for order", 422);
    if (mode === "reject-403") throw new FakeApiError("potential wash trade detected", 403);
    if (
      this.enforceWashTrade &&
      req.side === "sell" &&
      [...this.book.values()].some((o) => o.symbol === req.symbol && o.side === "buy" && isWorkingStatus(o.status))
    ) {
      throw new FakeApiError("potential wash trade detected", 403);
    }
    if (this.book.has(req.clientOrderId)) throw new FakeApiError("client_order_id must be unique", 422);

    this.seq += 1;
    const order: BrokerOrder = {
      id: `fake-order-${this.seq}`,
      clientOrderId: req.clientOrderId,
      symbol: req.symbol,
      side: req.side,
      type: req.type,
      status: "new",
      qty: String(req.qty),
      filledQty: "0",
      filledAvgPrice: null,
      limitPrice: req.limitPrice ?? null,
      submittedAt: this.clock.timestamp,
      raw: { fake: true },
    };
    this.book.set(req.clientOrderId, order);
    this.applyFillPolicy(order);
    if (mode === "timeout-after-accept") throw new FakeApiError("request timed out");
    return order;
  }

  private applyFillPolicy(order: BrokerOrder) {
    const policy = order.side === "sell" && this.sellPolicies.length > 0 ? (this.sellPolicies.shift() as FillPolicy) : this.fillPolicy;
    if (policy === "none") return;
    const qty = Number(order.qty);
    const fillQty = policy === "partial" ? Math.min(qty, this.partialFillQty ?? Math.max(1, Math.floor(qty / 2))) : qty;
    this.fillOrder(order.id, fillQty);
  }

  /** Fills `qty` more shares of a working order (all of the remainder by default) and records a FILL activity. */
  fillOrder(orderId: string, qty?: number, price?: string): void {
    const order = [...this.book.values()].find((o) => o.id === orderId);
    if (!order) throw new Error(`fake: no order ${orderId}`);
    const remaining = Number(order.qty) - Number(order.filledQty);
    const fillQty = Math.min(qty ?? remaining, remaining);
    if (fillQty <= 0) return;
    const px =
      price ??
      order.limitPrice ??
      this.fillPrices.get(order.symbol) ??
      (order.side === "sell" ? this.quotes.get(order.symbol)?.bid : this.quotes.get(order.symbol)?.ask) ??
      "0";
    const prevQty = Number(order.filledQty);
    const prevAvg = new Decimal(order.filledAvgPrice ?? "0");
    const totalQty = prevQty + fillQty;
    order.filledAvgPrice = prevAvg.mul(prevQty).plus(new Decimal(px).mul(fillQty)).div(totalQty).toFixed(6);
    order.filledQty = String(totalQty);
    order.status = totalQty >= Number(order.qty) ? "filled" : "partially_filled";
    const sign = order.side === "buy" ? 1 : -1;
    this.account = {
      ...this.account,
      cash: new Decimal(this.account.cash).minus(new Decimal(px).mul(fillQty).mul(sign)).toFixed(2),
    };
    const held = this.positions.find((p) => p.symbol === order.symbol);
    const newQty = new Decimal(held?.qty ?? "0").plus(fillQty * sign);
    if (newQty.lte(0)) this.positions = this.positions.filter((p) => p.symbol !== order.symbol);
    else this.setPosition(order.symbol, newQty.toFixed(0), newQty.mul(px).toFixed(2));
    this.fills.push({
      activityId: `fake-fill-${order.id}-${this.fills.length}`,
      orderId: order.id,
      symbol: order.symbol,
      side: order.side,
      qty: String(fillQty),
      price: px,
      transactionTime: this.clock.timestamp,
    });
  }

  async cancelOrder(alpacaOrderId: string): Promise<void> {
    this.rec("cancelOrder", alpacaOrderId);
    const o = [...this.book.values()].find((x) => x.id === alpacaOrderId);
    if (!o) throw new FakeApiError("order not found", 404);
    if (!isWorkingStatus(o.status) || o.status === "pending_cancel") throw new FakeApiError("order is not cancelable", 422);
    if (this.cancelPendingPolls > 0) {
      o.status = "pending_cancel";
      this.pendingCancel.set(o.id, this.cancelPendingPolls);
    } else {
      o.status = "canceled";
    }
  }
}
