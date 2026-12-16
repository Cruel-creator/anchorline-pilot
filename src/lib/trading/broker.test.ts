import { describe, expect, it, vi } from "vitest";
import { FakeBroker } from "../../../tests/fakeBroker";
import { createAlpaca, type AlpacaClient } from "@/lib/alpaca/client";
import { OrdersDisabledError, createAlpacaBroker, isWorkingStatus, mapOrder, type BrokerPort } from "./broker";

// Contract tests for the Alpaca adapter. No network: a stub SDK object, and the real SDK on a stub fetch.
// The adapter is live-verified later with a valid paper key (deferred to the user).

const sdkOrder = {
  id: "ord-1",
  clientOrderId: "anc-1-AAPL-buy",
  symbol: "AAPL",
  side: "buy",
  orderType: "limit",
  status: "accepted",
  qty: "10",
  filledQty: "0",
  filledAvgPrice: null,
  limitPrice: "50.25",
  createdAt: new Date("2026-12-16T15:30:00Z"),
};

function stubAlpaca() {
  const orders = {
    limit: vi.fn(async () => sdkOrder),
    market: vi.fn(async () => ({ ...sdkOrder, side: "sell", orderType: "market", limitPrice: null })),
    getAllOrders: vi.fn(async () => [sdkOrder]),
    getOrderByOrderID: vi.fn(async () => sdkOrder),
    getOrderByClientOrderId: vi.fn(async () => sdkOrder),
    deleteOrderByOrderID: vi.fn(async () => undefined),
  };
  const alpaca = {
    trading: {
      orders,
      positions: { getAllOpenPositions: vi.fn(async () => [{ symbol: "aapl", qty: "5", marketValue: "250", avgEntryPrice: "50", side: "long" }]) },
      assets: { getV2AssetsSymbolOrAssetId: vi.fn(async () => ({ symbol: "AAPL", tradable: true, status: "active" })) },
      account: { getAccount: vi.fn(async () => ({ equity: "100000", cash: "99000", status: "ACTIVE", tradingBlocked: false, buyingPower: "400000" })) },
      clock: { legacyClock: vi.fn(async () => ({ isOpen: true, timestamp: new Date(), nextOpen: new Date(), nextClose: new Date() })) },
      accountActivities: {
        getAccountActivitiesByActivityType: vi.fn(async () => [
          { id: "a1", orderId: "ord-1", symbol: "AAPL", side: "buy", qty: "10", price: "50.1", transactionTime: new Date("2026-12-16T15:31:00Z") },
          { id: "a2" },
        ]),
      },
    },
    marketData: { stocks: { stockLatestQuoteSingle: vi.fn(async () => ({ quote: { bp: 49.95, ap: 50 } })) } },
  };
  return { alpaca, orders, client: alpaca as unknown as AlpacaClient };
}

describe("createAlpacaBroker (stub SDK)", () => {
  it("is assignable to BrokerPort, as is the fake", () => {
    const a: BrokerPort = createAlpacaBroker({ writesAllowed: false, alpaca: stubAlpaca().client });
    const b: BrokerPort = new FakeBroker();
    expect(a && b).toBeTruthy();
  });

  it("maps reads to string-valued view types", async () => {
    const s = stubAlpaca();
    const b = createAlpacaBroker({ writesAllowed: false, alpaca: s.client });
    expect(await b.getAccount()).toEqual({ equity: "100000", cash: "99000", status: "ACTIVE", tradingBlocked: false });
    expect(Object.keys(await b.getAccount())).not.toContain("buyingPower");
    expect((await b.getPositions())[0]).toMatchObject({ symbol: "AAPL", qty: "5", marketValue: "250" });
    expect(await b.getQuote("AAPL")).toEqual({ bid: "49.95", ask: "50" });
    expect(s.alpaca.marketData.stocks.stockLatestQuoteSingle).toHaveBeenCalledWith({ symbol: "AAPL", feed: "iex" });
    expect(await b.getAsset("AAPL")).toEqual({ symbol: "AAPL", tradable: true, status: "active" });
    const [o] = await b.getOpenOrders();
    expect(o).toMatchObject({ id: "ord-1", clientOrderId: "anc-1-AAPL-buy", side: "buy", status: "accepted", limitPrice: "50.25" });
    expect(s.orders.getAllOrders).toHaveBeenCalledWith({ status: "open", limit: 500 });
    const fills = await b.getFillActivities("2026-12-16T00:00:00Z");
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({ activityId: "a1", qty: "10", price: "50.1" });
  });

  it("a 404 on lookups is null, any other error propagates", async () => {
    const s = stubAlpaca();
    const b = createAlpacaBroker({ writesAllowed: false, alpaca: s.client });
    s.orders.getOrderByClientOrderId.mockRejectedValueOnce(Object.assign(new Error("not found"), { status: 404 }));
    expect(await b.getOrderByClientId("x")).toBeNull();
    s.orders.getOrderByClientOrderId.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
    await expect(b.getOrderByClientId("x")).rejects.toThrow("boom");
  });

  it("submits a whole-share limit order with the client order id and day tif", async () => {
    const s = stubAlpaca();
    const b = createAlpacaBroker({ writesAllowed: true, alpaca: s.client });
    await b.submitOrder({ clientOrderId: "anc-1-AAPL-buy", symbol: "AAPL", side: "buy", type: "limit", qty: 10, limitPrice: "50.25", timeInForce: "day" });
    expect(s.orders.limit).toHaveBeenCalledWith({ symbol: "AAPL", side: "buy", qty: 10, limitPrice: "50.25", timeInForce: "day", clientOrderId: "anc-1-AAPL-buy" });
    await b.submitOrder({ clientOrderId: "anc-1-AAPL-sell-time-1", symbol: "AAPL", side: "sell", type: "market", qty: 10, timeInForce: "day" });
    expect(s.orders.market).toHaveBeenCalledWith({ symbol: "AAPL", side: "sell", qty: 10, timeInForce: "day", clientOrderId: "anc-1-AAPL-sell-time-1" });
  });

  it("refuses fractional quantities and limit orders without a price", async () => {
    const b = createAlpacaBroker({ writesAllowed: true, alpaca: stubAlpaca().client });
    await expect(b.submitOrder({ clientOrderId: "a", symbol: "AAPL", side: "buy", type: "limit", qty: 1.5, limitPrice: "1", timeInForce: "day" })).rejects.toThrow("whole number");
    await expect(b.submitOrder({ clientOrderId: "a", symbol: "AAPL", side: "buy", type: "limit", qty: 1, timeInForce: "day" })).rejects.toThrow("limit price");
  });

  it("read-only adapters throw OrdersDisabledError on submit and cancel without touching the SDK", async () => {
    const s = stubAlpaca();
    const b = createAlpacaBroker({ writesAllowed: false, alpaca: s.client });
    await expect(b.submitOrder({ clientOrderId: "a", symbol: "AAPL", side: "buy", type: "limit", qty: 1, limitPrice: "1.00", timeInForce: "day" })).rejects.toBeInstanceOf(OrdersDisabledError);
    await expect(b.cancelOrder("ord-1")).rejects.toBeInstanceOf(OrdersDisabledError);
    expect(s.orders.limit).not.toHaveBeenCalled();
    expect(s.orders.deleteOrderByOrderID).not.toHaveBeenCalled();
  });

  it("classifies working order statuses", () => {
    for (const s of ["new", "accepted", "partially_filled", "pending_new"]) expect(isWorkingStatus(s)).toBe(true);
    for (const s of ["filled", "canceled", "expired", "rejected", ""]) expect(isWorkingStatus(s)).toBe(false);
    expect(mapOrder({ id: "1", symbol: "aapl" }).symbol).toBe("AAPL");
  });
});

describe("createAlpacaBroker on the real SDK with a stub fetch", () => {
  const orderJson = {
    id: "ord-9",
    client_order_id: "anc-5-AAPL-buy",
    symbol: "AAPL",
    side: "buy",
    type: "limit",
    order_type: "limit",
    status: "accepted",
    qty: "10",
    filled_qty: "0",
    limit_price: "50.25",
    created_at: "2026-12-16T15:30:00Z",
    submitted_at: "2026-12-16T15:30:00Z",
    asset_class: "us_equity",
    time_in_force: "day",
    notional: null,
  };

  it("posts a limit order to the paper host with a client order id, whole qty and limit price", async () => {
    const fetchApi = vi.fn(async () => new Response(JSON.stringify(orderJson), { status: 200, headers: { "content-type": "application/json" } }));
    const alpaca = createAlpaca({ keyId: "PKTEST0000000000", secret: "x", writesEnabled: true, fetchApi: fetchApi as unknown as typeof fetch });
    const b = createAlpacaBroker({ writesAllowed: true, alpaca });
    const o = await b.submitOrder({ clientOrderId: "anc-5-AAPL-buy", symbol: "AAPL", side: "buy", type: "limit", qty: 10, limitPrice: "50.25", timeInForce: "day" });
    expect(o).toMatchObject({ id: "ord-9", clientOrderId: "anc-5-AAPL-buy", status: "accepted", limitPrice: "50.25", qty: "10" });
    expect(fetchApi).toHaveBeenCalledTimes(1);
    const [url, init] = fetchApi.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).hostname).toBe("paper-api.alpaca.markets");
    expect(new URL(url).pathname).toBe("/v2/orders");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ symbol: "AAPL", side: "buy", type: "limit", time_in_force: "day", client_order_id: "anc-5-AAPL-buy", limit_price: "50.25" });
    expect(String(body.qty)).toBe("10");
  });

  it("the Phase 1 write gate blocks the same POST before any network call when the SDK client is read-only", async () => {
    const fetchApi = vi.fn(async () => new Response("{}", { status: 200 }));
    const alpaca = createAlpaca({ keyId: "PKTEST0000000000", secret: "x", writesEnabled: false, fetchApi: fetchApi as unknown as typeof fetch });
    const b = createAlpacaBroker({ writesAllowed: true, alpaca });
    await expect(b.submitOrder({ clientOrderId: "anc-5-AAPL-buy", symbol: "AAPL", side: "buy", type: "limit", qty: 10, limitPrice: "50.25", timeInForce: "day" })).rejects.toThrow();
    expect(fetchApi).not.toHaveBeenCalled();
  });
});

describe("market data reads for stops and the company profile (stub SDK)", () => {
  it("maps the snapshot to price, day open and previous close and bars to ET-dated rows", async () => {
    const stockSnapshotSingle = vi.fn(async () => ({
      latestTrade: { p: 51.25 },
      dailyBar: { o: 50, c: 51, t: new Date("2026-12-16T05:00:00Z") },
      prevDailyBar: { c: 49.5 },
    }));
    const stockBars = vi.fn(async () => ({
      bars: { AAPL: [{ o: 1, h: 2, l: 0.5, c: 1.5, v: 1000, t: new Date("2026-12-15T05:00:00Z") }] },
      nextPageToken: null,
    }));
    const alpaca = { marketData: { stocks: { stockSnapshotSingle, stockBars } } } as unknown as AlpacaClient;
    const b = createAlpacaBroker({ writesAllowed: false, alpaca });
    expect(await b.getPrice("AAPL")).toEqual({ price: "51.25", dayOpen: "50", dayDate: "2026-12-16", prevClose: "49.5" });
    expect(stockSnapshotSingle).toHaveBeenCalledWith({ symbol: "AAPL", feed: "iex" });
    expect(await b.getDailyBars("AAPL", 400)).toEqual([{ date: "2026-12-15", open: 1, high: 2, low: 0.5, close: 1.5, volume: 1000 }]);
    expect((stockBars.mock.calls as unknown as unknown[][])[0][0]).toMatchObject({ symbols: "AAPL", timeframe: "1Day", feed: "iex" });
  });
  it("returns null without a usable trade price", async () => {
    const alpaca = { marketData: { stocks: { stockSnapshotSingle: vi.fn(async () => ({})) } } } as unknown as AlpacaClient;
    expect(await createAlpacaBroker({ writesAllowed: false, alpaca }).getPrice("AAPL")).toBeNull();
  });
});
