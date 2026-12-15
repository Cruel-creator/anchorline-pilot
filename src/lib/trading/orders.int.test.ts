import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { FakeBroker } from "../../../tests/fakeBroker";
import {
  FROZEN,
  LIVE,
  SESSIONS,
  SHADOW,
  activeRules,
  clock,
  inRollbackTx,
  seedSignal,
  type TestDb,
} from "../../../tests/tradingFixtures";
import { closeDb, createScriptDb } from "@/db/client";
import { orders, riskDecisions, signals, trades } from "@/db/tables";
import { drainSignals, type DrainDeps } from "./entries";
import {
  EntriesDisabledError,
  WritesFrozenError,
  cancelWorkingOrder,
  placeEntry,
  placeExit,
  recoverIntents,
  type OrderCtx,
  type PlaceEntryArgs,
} from "./orders";
import type { SwitchState } from "./switch";

// Neon (rolled back per test) plus FakeBroker plus fixture sessions and a fixed clock inside a session.
// Negative news ids, symbol ZZTEST (D-24). Nothing here can reach a real broker.
const script = createScriptDb();
afterAll(async () => {
  const left = await script.db.execute(
    sql`select count(*)::int as n from news_items where alpaca_news_id < 0 or alpaca_news_id between 900000000 and 900001000`,
  );
  expect(left.rows[0]).toEqual({ n: 0 });
  await script.close();
  await closeDb();
});

const noSleep = async () => {};

function broker() {
  const b = new FakeBroker({ isOpen: true });
  b.setQuote("ZZTEST", "49.95", "50.00");
  b.setAsset("ZZTEST");
  return b;
}

async function drainDeps(db: TestDb, b: FakeBroker, sw: SwitchState): Promise<DrainDeps> {
  return { db, broker: b, clock, sessions: SESSIONS, rules: await activeRules(db), sw, sleep: noSleep };
}

const ctxOf = (db: TestDb, b: FakeBroker, sw: SwitchState): OrderCtx => ({ db, broker: b, sw, clock, sleep: noSleep });

async function state(db: TestDb, newsItemId: string, signalId: string) {
  const o = await db.select().from(orders).where(eq(orders.newsItemId, newsItemId));
  const t = await db.select().from(trades).where(eq(trades.newsItemId, newsItemId));
  const [sig] = await db.select().from(signals).where(eq(signals.id, signalId));
  return { orders: o, trades: t, signal: sig };
}

async function entryArgs(db: TestDb, s: Awaited<ReturnType<typeof seedSignal>>, over: Partial<PlaceEntryArgs> = {}): Promise<PlaceEntryArgs> {
  const [rd] = await db
    .insert(riskDecisions)
    .values({ signalId: s.signalId, intent: { kind: "entry", mode: "live" }, approved: true, adjustedQty: 10, ruleVersionId: s.rulesId })
    .returning({ id: riskDecisions.id });
  return {
    signalId: s.signalId,
    newsItemId: s.newsItemId,
    alpacaNewsId: s.alpacaNewsId,
    symbol: "ZZTEST",
    qty: 10,
    limitPrice: "50.25",
    riskDecisionId: rd.id,
    ruleVersionId: s.rulesId,
    headline: "ZZTEST headline",
    url: "https://example.test/x",
    source: "benzinga",
    rationale: "Guidance was raised.",
    scoreComponents: { score: "0.9" },
    gateResults: { checks: [] },
    ...over,
  };
}

describe("order module on Neon with a fake broker (rolled back)", () => {
  it("(a) shadow: one decision per signal, a second drain adds none, no submit, no trade or order rows", async () => {
    await inRollbackTx(script, async (db) => {
      const s1 = await seedSignal(db, { i: 101 });
      const s2 = await seedSignal(db, { i: 102 });
      const b = broker();
      const d = await drainDeps(db, b, SHADOW);
      const opts = { includeTestSignals: true, signalIds: [s1.signalId, s2.signalId] };
      const first = await drainSignals(d, opts);
      expect(first.decisions).toBe(2);
      const second = await drainSignals(d, opts);
      expect(second.decisions).toBe(0);
      expect(b.count("submitOrder")).toBe(0);
      for (const s of [s1, s2]) {
        const st = await state(db, s.newsItemId, s.signalId);
        expect(st.orders).toHaveLength(0);
        expect(st.trades).toHaveLength(0);
        expect(st.signal.status).toBe("queued");
      }
    });
  });

  it("(b) live happy path: one trade and one order with the full trace, signal consumed", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 103, positive: true });
      const b = broker();
      const stats = await placeViaDrain(db, b, s);
      expect(stats.placed).toBe(1);
      const st = await state(db, s.newsItemId, s.signalId);
      expect(st.orders).toHaveLength(1);
      expect(st.trades).toHaveLength(1);
      const o = st.orders[0];
      const t = st.trades[0];
      expect(o.clientOrderId).toBe(`anc-${s.alpacaNewsId}-ZZTEST-buy`);
      expect(o.alpacaOrderId).toMatch(/^fake-order-/);
      expect(o.status).toBe("submitted");
      expect(o.side).toBe("buy");
      expect(o.type).toBe("limit");
      expect(o.tif).toBe("day");
      expect(o.riskDecisionId).not.toBeNull();
      expect(o.ruleVersionId).toBe(s.rulesId);
      expect(st.signal.status).toBe("consumed");
      expect(t.status).toBe("pending_entry");
      expect(t.qtyOpen).toBe(0);
      expect(t.source).toBe("benzinga");
      expect(t.headline).toBe("ZZTEST headline 103");
      expect(t.url).toBe("https://example.test/trading-103");
      expect(t.ruleVersionId).toBe(s.rulesId);
      expect(t.rationale.length).toBeGreaterThan(10);
      expect((t.scoreComponents as { catalyst_type: string; model: string }).catalyst_type).toBe("guidance");
      expect((t.scoreComponents as { model: string }).model).toBe("test-model-zz");
      const gates = t.gateResults as { checks: unknown[]; sizing: { equity: string; cash: string; qty: number } };
      expect(gates.checks).toHaveLength(15);
      expect(gates.sizing.equity).toBe("100000");
      const req = b.calls.find((c) => c.method === "submitOrder")!.args[0] as { type: string; limitPrice: string; qty: number; timeInForce: string };
      expect(req).toMatchObject({ type: "limit", limitPrice: "50.25", timeInForce: "day" });
      expect(Number.isInteger(req.qty)).toBe(true);
    });
  });

  it("(c) draining again, or calling placeEntry again, never creates a second order", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 104, positive: true });
      const b = broker();
      await placeViaDrain(db, b, s);
      const again = await drainSignals(await drainDeps(db, b, LIVE), { signalIds: [s.signalId], includeTestSignals: false });
      expect(again.candidates).toBe(0);
      const direct = await placeEntry(ctxOf(db, b, LIVE), await entryArgs(db, s));
      expect(direct.status).toBe("already_placed");
      expect(b.count("submitOrder")).toBe(1);
      expect((await state(db, s.newsItemId, s.signalId)).orders).toHaveLength(1);
    });
  });

  it("(d) timeout after the broker accepted: the lookup adopts the order, still one broker order", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 105 });
      const b = broker();
      b.failNext = "timeout-after-accept";
      const r = await placeEntry(ctxOf(db, b, LIVE), await entryArgs(db, s));
      expect(r.status).toBe("adopted");
      expect(b.book.size).toBe(1);
      expect(b.count("getOrderByClientId")).toBe(1);
      const st = await state(db, s.newsItemId, s.signalId);
      expect(st.orders[0].alpacaOrderId).toMatch(/^fake-order-/);
      expect(st.orders[0].status).toBe("submitted");
      expect(st.signal.status).toBe("consumed");
    });
  });

  it("(e) duplicate client id from the broker: adopted, no second order", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 106 });
      const b = broker();
      // The order already exists at the broker (an earlier attempt we never recorded).
      await b.submitOrder({ clientOrderId: `anc-${s.alpacaNewsId}-ZZTEST-buy`, symbol: "ZZTEST", side: "buy", type: "limit", qty: 10, limitPrice: "50.25", timeInForce: "day" });
      const r = await placeEntry(ctxOf(db, b, LIVE), await entryArgs(db, s));
      expect(r.status).toBe("adopted");
      expect(b.book.size).toBe(1);
      const st = await state(db, s.newsItemId, s.signalId);
      expect(st.orders).toHaveLength(1);
      expect(st.orders[0].alpacaOrderId).toBe("fake-order-1");
    });
  });

  it("(f) a definite 422: order rejected, trade failed_entry, signal consumed", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 107 });
      const b = broker();
      b.failNext = "reject-422";
      const r = await placeEntry(ctxOf(db, b, LIVE), await entryArgs(db, s));
      expect(r.status).toBe("rejected");
      const st = await state(db, s.newsItemId, s.signalId);
      expect(st.orders[0].status).toBe("rejected");
      expect(st.trades[0].status).toBe("failed_entry");
      expect(st.signal.status).toBe("consumed");
      expect((st.trades[0].gateResults as { broker_error?: string }).broker_error).toContain("insufficient qty");
      expect(b.book.size).toBe(0);
    });
  });

  it("(g) frozen: placeEntry, placeExit and cancel all throw and the fake records zero writes", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 108, positive: true });
      const b = broker();
      await placeViaDrain(db, b, s);
      const before = b.writeCalls;
      const frozen = ctxOf(db, b, FROZEN);
      const t = (await state(db, s.newsItemId, s.signalId)).trades[0];
      await db.update(trades).set({ qtyOpen: 10, status: "open" }).where(eq(trades.id, t.id));
      await expect(placeEntry(frozen, await entryArgs(db, await seedSignal(db, { i: 109 })))).rejects.toBeInstanceOf(WritesFrozenError);
      await expect(placeExit(frozen, { tradeId: t.id, reason: "time", qty: 10 })).rejects.toBeInstanceOf(WritesFrozenError);
      await expect(cancelWorkingOrder(frozen, { alpacaOrderId: "x" })).rejects.toBeInstanceOf(WritesFrozenError);
      await expect(recoverIntents(frozen)).rejects.toBeInstanceOf(WritesFrozenError);
      expect(b.writeCalls).toBe(before);
    });
  });

  it("(h) entries off but writes allowed: placeExit succeeds, placeEntry throws", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 110, positive: true });
      const b = broker();
      await placeViaDrain(db, b, s);
      const t = (await state(db, s.newsItemId, s.signalId)).trades[0];
      await db.update(trades).set({ qtyOpen: 10, status: "open" }).where(eq(trades.id, t.id));
      const ctx = ctxOf(db, b, SHADOW);
      await expect(placeEntry(ctx, await entryArgs(db, await seedSignal(db, { i: 111 })))).rejects.toBeInstanceOf(EntriesDisabledError);
      const r = await placeExit(ctx, { tradeId: t.id, reason: "deadline", qty: 10 });
      expect(r.status).toBe("submitted");
      const st = await state(db, s.newsItemId, s.signalId);
      const sell = st.orders.find((o) => o.side === "sell")!;
      expect(sell.clientOrderId).toBe(`anc-${s.alpacaNewsId}-ZZTEST-sell-deadline-1`);
      expect(sell.type).toBe("market");
      expect(st.trades[0].status).toBe("pending_exit");
      expect(st.trades[0].exitReason).toBe("deadline");
      const req = b.calls.filter((c) => c.method === "submitOrder")[1].args[0] as { side: string; type: string };
      expect(req).toMatchObject({ side: "sell", type: "market" });
    });
  });

  it("an exit above the open quantity throws and a definite exit rejection returns the trade to open", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 112, positive: true });
      const b = broker();
      await placeViaDrain(db, b, s);
      const t = (await state(db, s.newsItemId, s.signalId)).trades[0];
      await db.update(trades).set({ qtyOpen: 10, status: "open" }).where(eq(trades.id, t.id));
      const ctx = ctxOf(db, b, SHADOW);
      await expect(placeExit(ctx, { tradeId: t.id, reason: "time", qty: 11 })).rejects.toThrow("PLACE_EXIT");
      await expect(placeExit(ctx, { tradeId: t.id, reason: "time", qty: 0 })).rejects.toThrow("PLACE_EXIT");
      b.failNext = "reject-422";
      const r = await placeExit(ctx, { tradeId: t.id, reason: "time", qty: 10 });
      expect(r.status).toBe("rejected");
      const st = await state(db, s.newsItemId, s.signalId);
      expect(st.trades[0].status).toBe("open");
      // The retry is the next attempt and gets its own client order id.
      const r2 = await placeExit(ctx, { tradeId: t.id, reason: "time", qty: 10 });
      expect(r2.status).toBe("submitted");
      const sells = (await state(db, s.newsItemId, s.signalId)).orders.filter((o) => o.side === "sell").map((o) => o.clientOrderId).sort();
      expect(sells).toEqual([`anc-${s.alpacaNewsId}-ZZTEST-sell-time-1`, `anc-${s.alpacaNewsId}-ZZTEST-sell-time-2`]);
    });
  });

  it("(i) a position at 9.5% of equity and a nearly empty cash balance each end in a terminal rejection and no order", async () => {
    await inRollbackTx(script, async (db) => {
      const a = await seedSignal(db, { i: 114, positive: true });
      const b1 = broker();
      b1.setPosition("ZZTEST", "190", "9500"); // 9.5% of 100,000
      const r1 = await placeViaDrain(db, b1, a);
      expect(r1.rejected).toBe(1);
      expect(r1.placed).toBe(0);
      expect((await state(db, a.newsItemId, a.signalId)).signal.status).toBe("rejected");
      const c = await seedSignal(db, { i: 115, positive: true });
      const b2 = broker();
      b2.account = { ...b2.account, cash: "100.00" };
      const r2 = await placeViaDrain(db, b2, c);
      expect(r2.rejected).toBe(1);
      for (const x of [a, c]) {
        const st = await state(db, x.newsItemId, x.signalId);
        expect(st.orders).toHaveLength(0);
        expect(st.trades).toHaveLength(0);
      }
      expect(b1.writeCalls + b2.writeCalls).toBe(0);
    });
  });

  it("(j) an intent older than 60 seconds is recovered exactly once", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 116 });
      const b = broker();
      b.failNext = "timeout-before-accept";
      const ctx = ctxOf(db, b, LIVE);
      const placed = await placeEntry(ctx, await entryArgs(db, s));
      expect(placed.status).toBe("intent_pending");
      let st = await state(db, s.newsItemId, s.signalId);
      expect(st.orders[0].status).toBe("intent");
      // Too young (10 seconds on the fixed clock): not touched.
      await db.update(orders).set({ createdAt: new Date(clock.now().getTime() - 10_000) }).where(eq(orders.id, st.orders[0].id));
      const young = await recoverIntents(ctx);
      expect(young.examined).toBe(0);
      await db.update(orders).set({ createdAt: new Date(clock.now().getTime() - 120_000) }).where(eq(orders.id, st.orders[0].id));
      const first = await recoverIntents(ctx);
      expect(first).toMatchObject({ examined: 1, resubmitted: 1 });
      const second = await recoverIntents(ctx);
      expect(second.examined).toBe(0);
      expect(b.book.size).toBe(1);
      st = await state(db, s.newsItemId, s.signalId);
      expect(st.orders[0].status).toBe("submitted");
      expect(st.orders[0].alpacaOrderId).toMatch(/^fake-order-/);
    });
  });

  it("recovery adopts an order the broker already has instead of sending it again", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 117 });
      const b = broker();
      b.failNext = "timeout-before-accept";
      const ctx = ctxOf(db, b, LIVE);
      await placeEntry(ctx, await entryArgs(db, s));
      const st = await state(db, s.newsItemId, s.signalId);
      // The broker did get it after all.
      await b.submitOrder({ clientOrderId: st.orders[0].clientOrderId, symbol: "ZZTEST", side: "buy", type: "limit", qty: 10, limitPrice: "50.25", timeInForce: "day" });
      const submitsBefore = b.count("submitOrder");
      await db.update(orders).set({ createdAt: new Date(clock.now().getTime() - 120_000) }).where(eq(orders.id, st.orders[0].id));
      const r = await recoverIntents(ctx);
      expect(r).toMatchObject({ examined: 1, adopted: 1, resubmitted: 0 });
      expect(b.count("submitOrder")).toBe(submitsBefore);
    });
  });

  it("recovery abandons an intent when the market is closed and marks the trade failed_entry", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 118 });
      const b = broker();
      b.failNext = "timeout-before-accept";
      const ctx = ctxOf(db, b, LIVE);
      await placeEntry(ctx, await entryArgs(db, s));
      const st = await state(db, s.newsItemId, s.signalId);
      await db.update(orders).set({ createdAt: new Date(clock.now().getTime() - 120_000) }).where(eq(orders.id, st.orders[0].id));
      b.clock = { ...b.clock, isOpen: false };
      const r = await recoverIntents(ctx);
      expect(r).toMatchObject({ examined: 1, abandoned: 1 });
      const after = await state(db, s.newsItemId, s.signalId);
      expect(after.orders[0].status).toBe("rejected");
      expect(after.trades[0].status).toBe("failed_entry");
      expect(b.book.size).toBe(0);
    });
  });

  it("cancelWorkingOrder swallows an already-terminal order and rethrows anything else", async () => {
    await inRollbackTx(script, async (db) => {
      const b = broker();
      const ctx = ctxOf(db, b, SHADOW);
      const placedOrder = await b.submitOrder({ clientOrderId: "anc-1-ZZTEST-buy", symbol: "ZZTEST", side: "buy", type: "limit", qty: 1, limitPrice: "50.00", timeInForce: "day" });
      expect(await cancelWorkingOrder(ctx, { alpacaOrderId: placedOrder.id })).toEqual({ canceled: true });
      expect(await cancelWorkingOrder(ctx, { alpacaOrderId: placedOrder.id })).toEqual({ canceled: false }); // already canceled: 422
      expect(await cancelWorkingOrder(ctx, { alpacaOrderId: "missing" })).toEqual({ canceled: false }); // 404
    });
  });

  it("an order without a written rationale is refused before anything is written", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 119 });
      const b = broker();
      await expect(placeEntry(ctxOf(db, b, LIVE), await entryArgs(db, s, { rationale: "  " }))).rejects.toThrow("rationale");
      const st = await state(db, s.newsItemId, s.signalId);
      expect(st.orders).toHaveLength(0);
      expect(st.trades).toHaveLength(0);
      expect(b.writeCalls).toBe(0);
    });
  });
});

/** The live drain path end to end. Positive test ids live only inside the rolled-back transaction. */
async function placeViaDrain(db: TestDb, b: FakeBroker, s: Awaited<ReturnType<typeof seedSignal>>) {
  return drainSignals(await drainDeps(db, b, LIVE), { signalIds: [s.signalId] });
}
