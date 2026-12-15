import Decimal from "decimal.js";
import type { SafetyState } from "@/lib/alpaca/account";
import {
  isWorkingStatus,
  type BrokerAccount,
  type BrokerAsset,
  type BrokerClock,
  type BrokerOrder,
  type BrokerPort,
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
export type FailureMode = "timeout-after-accept" | "timeout-before-accept" | "reject-422";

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
    return [...this.book.values()].find((o) => o.id === id) ?? null;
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
    if (this.fillPolicy === "none") return;
    const qty = Number(order.qty);
    const fillQty = this.fillPolicy === "partial" ? Math.max(1, Math.floor(qty / 2)) : qty;
    const price = order.limitPrice ?? this.quotes.get(order.symbol)?.ask ?? "0";
    order.filledQty = String(fillQty);
    order.filledAvgPrice = price;
    order.status = fillQty >= qty ? "filled" : "partially_filled";
    const sign = order.side === "buy" ? 1 : -1;
    this.account = {
      ...this.account,
      cash: new Decimal(this.account.cash).minus(new Decimal(price).mul(fillQty).mul(sign)).toFixed(2),
    };
    const held = this.positions.find((p) => p.symbol === order.symbol);
    const newQty = new Decimal(held?.qty ?? "0").plus(fillQty * sign);
    if (newQty.lte(0)) this.positions = this.positions.filter((p) => p.symbol !== order.symbol);
    else this.setPosition(order.symbol, newQty.toFixed(0), newQty.mul(price).toFixed(2));
    this.fills.push({
      activityId: `fake-fill-${order.id}-${this.fills.length}`,
      orderId: order.id,
      symbol: order.symbol,
      side: order.side,
      qty: String(fillQty),
      price,
      transactionTime: this.clock.timestamp,
    });
  }

  async cancelOrder(alpacaOrderId: string): Promise<void> {
    this.rec("cancelOrder", alpacaOrderId);
    const o = [...this.book.values()].find((x) => x.id === alpacaOrderId);
    if (!o) throw new FakeApiError("order not found", 404);
    if (!isWorkingStatus(o.status)) throw new FakeApiError("order is not cancelable", 422);
    o.status = "canceled";
  }
}
