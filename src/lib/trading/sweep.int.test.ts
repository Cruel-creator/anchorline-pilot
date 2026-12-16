import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { FakeBroker } from "../../../tests/fakeBroker";
import {
  FROZEN,
  LIVE,
  NOW_ISO,
  SESSIONS,
  SHADOW,
  activeRules,
  inRollbackTx,
  seedSignal,
  type TestDb,
} from "../../../tests/tradingFixtures";
import { closeDb, createScriptDb } from "@/db/client";
import { fills, orders, riskDecisions, trades } from "@/db/tables";
import { fixedClock } from "@/lib/clock";
import { executeReconcileClose, runReconcileClose } from "./reconcileClose";
import { executeTradeTick } from "./tradeTick";
import { placeEntry, type OrderCtx, type PlaceEntryArgs } from "./orders";
import { runExitSweep, type SweepDeps, type SweepStats } from "./sweep";
import type { SwitchState } from "./switch";
import { syncBroker, type SyncStats } from "./sync";

// Neon (rolled back per test) plus FakeBroker plus fixture sessions plus a fixed clock plus a no-op sleep.
// Negative news ids, symbol ZZTEST (D-24). Sync and sweep are restricted to the trade under test with the
// tradeIds option, so a real trade in the shared database is never touched. Nothing here can reach a real broker.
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
const D_ENTRY = "2026-12-22T15:00:00Z"; // Tuesday 10:00 ET
const D_PLANNED_1505 = "2026-12-23T20:05:00Z"; // Wednesday 15:05 ET, planned day for an entry on the 22nd
const D_PLANNED_1520 = "2026-12-23T20:20:00Z"; // 15:20 ET: 40 minutes to the close, extra attempts
const D_DEADLINE_0950 = "2026-12-24T14:50:00Z"; // Thursday 09:50 ET, deadline day (early close 13:00)
const D_OVERDUE_1000 = "2026-12-28T15:00:00Z"; // Monday 10:00 ET, first session after the deadline

function newBroker(at: string): FakeBroker {
  const b = new FakeBroker({ isOpen: true, now: new Date(at) });
  b.setQuote("ZZTEST", "49.95", "50.00");
  b.setAsset("ZZTEST");
  b.enforceWashTrade = true;
  return b;
}

function at(b: FakeBroker, iso: string, isOpen = true) {
  b.clock = { ...b.clock, timestamp: new Date(iso), isOpen };
}

const ctxOf = (db: TestDb, b: FakeBroker, sw: SwitchState, iso: string): OrderCtx => ({ db, broker: b, sw, clock: fixedClock(iso), sleep: noSleep });

async function entryArgs(db: TestDb, s: Awaited<ReturnType<typeof seedSignal>>, qty: number, symbol = "ZZTEST"): Promise<PlaceEntryArgs> {
  const [rd] = await db
    .insert(riskDecisions)
    .values({ signalId: s.signalId, intent: { kind: "entry", mode: "live" }, approved: true, adjustedQty: qty, ruleVersionId: s.rulesId })
    .returning({ id: riskDecisions.id });
  return {
    signalId: s.signalId,
    newsItemId: s.newsItemId,
    alpacaNewsId: s.alpacaNewsId,
    symbol,
    qty,
    limitPrice: "50.25",
    riskDecisionId: rd.id,
    ruleVersionId: s.rulesId,
    headline: "ZZTEST headline",
    url: "https://example.test/x",
    source: "benzinga",
    rationale: "Guidance was raised.",
    scoreComponents: { score: "0.9" },
    gateResults: { checks: [] },
  };
}

interface Seeded {
  s: Awaited<ReturnType<typeof seedSignal>>;
  b: FakeBroker;
  tradeId: string;
  buyAlpacaId: string;
}

/** A pending_entry trade with a submitted buy of `qty` shares at the fake (not yet filled). */
async function seedPendingEntry(db: TestDb, i: number, qty = 10, entryIso = D_ENTRY, symbol = "ZZTEST", broker?: FakeBroker): Promise<Seeded> {
  const s = await seedSignal(db, { i, symbol });
  const b = broker ?? newBroker(entryIso);
  b.fillPolicy = "none";
  const r = await placeEntry(ctxOf(db, b, LIVE, entryIso), await entryArgs(db, s, qty, symbol));
  expect(r.status).toBe("submitted");
  // The order row is created on the wall clock; the sync window keys off it, so pin it to the scenario time.
  await db.update(orders).set({ createdAt: new Date(entryIso) }).where(eq(orders.tradeId, r.tradeId));
  const [o] = await db.select().from(orders).where(eq(orders.tradeId, r.tradeId));
  return { s, b, tradeId: r.tradeId, buyAlpacaId: o.alpacaOrderId as string };
}

async function runSync(db: TestDb, x: Seeded, iso: string): Promise<SyncStats> {
  const rules = await activeRules(db);
  return syncBroker({ db, broker: x.b, sessions: SESSIONS, rules: rules.config, now: new Date(iso), tradeIds: [x.tradeId] });
}

/** Seeds a filled entry and syncs it to an open trade. */
async function seedOpenTrade(
  db: TestDb,
  i: number,
  opts: { qty?: number; entryIso?: string; px?: string; symbol?: string; broker?: FakeBroker } = {},
): Promise<Seeded> {
  const entryIso = opts.entryIso ?? D_ENTRY;
  const x = await seedPendingEntry(db, i, opts.qty ?? 10, entryIso, opts.symbol ?? "ZZTEST", opts.broker);
  x.b.fillOrder(x.buyAlpacaId, undefined, opts.px ?? "50.10");
  await runSync(db, x, entryIso);
  return x;
}

async function sweep(db: TestDb, x: Seeded, iso: string, over: Partial<SweepDeps> = {}, brokerOpen = true): Promise<SweepStats> {
  at(x.b, iso, brokerOpen);
  const rules = await activeRules(db);
  return runExitSweep({
    db,
    broker: x.b,
    sessions: SESSIONS,
    rules,
    sw: SHADOW, // entries off, writes allowed: an exit must still happen (D-12)
    clock: fixedClock(iso),
    sleep: noSleep,
    tradeIds: [x.tradeId],
    ...over,
  });
}

const tradeOf = async (db: TestDb, id: string) => (await db.select().from(trades).where(eq(trades.id, id)))[0];
const sellsOf = async (db: TestDb, id: string) =>
  (await db.select().from(orders).where(and(eq(orders.tradeId, id), eq(orders.side, "sell")))).sort((a, b) => a.clientOrderId.localeCompare(b.clientOrderId));
const fillCount = async (db: TestDb, id: string) =>
  (await db.select({ id: fills.id }).from(fills).innerJoin(orders, eq(fills.orderId, orders.id)).where(eq(orders.tradeId, id))).length;

describe("exit sweep on Neon with a fake broker (rolled back)", () => {
  it("tracer: a filled entry opens with calendar exit dates, the sweep cancels, confirms and sells, P&L comes from the fills", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedPendingEntry(db, 201);
      const { b } = x;
      expect((await tradeOf(db, x.tradeId)).status).toBe("pending_entry");

      // The fake fills the 10-share buy at 50.10 (a better price than the 50.25 limit).
      b.fillOrder(x.buyAlpacaId, undefined, "50.10");
      const first = await runSync(db, x, D_ENTRY);
      expect(first).toMatchObject({ opened: 1, fills_inserted: 1, synthetic_fills: 0 });
      let t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("open");
      expect(t.qtyOpen).toBe(10);
      expect(Number(t.avgEntry)).toBe(50.1);
      expect(t.entryAt?.toISOString()).toBe("2026-12-22T15:00:00.000Z");
      expect(t.exitByDate).toBe("2026-12-24");
      expect(t.plannedExitDate).toBe("2026-12-23");
      expect(await fillCount(db, x.tradeId)).toBe(1);

      // Re-running adds no fill rows.
      const again = await runSync(db, x, D_ENTRY);
      expect(again).toMatchObject({ fills_inserted: 0, synthetic_fills: 0, opened: 0 });
      expect(await fillCount(db, x.tradeId)).toBe(1);

      // A leftover working order on the symbol must be cancelled and confirmed before the sell (the fake
      // rejects a sell with a 403 while a buy is working).
      await b.submitOrder({ clientOrderId: "anc-zz-leftover-buy", symbol: "ZZTEST", side: "buy", type: "limit", qty: 1, limitPrice: "40.00", timeInForce: "day" });
      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZTEST", "51.00");
      const callsBefore = b.calls.length;
      const stats = await sweep(db, x, D_PLANNED_1505);
      expect(stats).toMatchObject({ due: 1, attempted: 1, closed: 1 });
      expect(stats.alerts).toEqual([]);

      const names = b.calls.slice(callsBefore).map((c) => c.method);
      const iCancel = names.indexOf("cancelOrder");
      const iConfirm = names.indexOf("getOrder", iCancel);
      const iSubmit = names.indexOf("submitOrder");
      expect(iCancel).toBeGreaterThanOrEqual(0);
      expect(iConfirm).toBeGreaterThan(iCancel);
      expect(iSubmit).toBeGreaterThan(iConfirm);
      expect(names.filter((n) => n === "submitOrder")).toHaveLength(1);

      t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("closed");
      expect(t.qtyOpen).toBe(0);
      expect(t.exitReason).toBe("time");
      expect(Number(t.avgExit)).toBe(51);
      expect(t.realizedPnl).toBe("9.000000");
      expect(t.realizedPnlPct).toBe("0.017964");
      expect(t.breach).toBe(false);
      const sells = await sellsOf(db, x.tradeId);
      expect(sells.map((o) => o.clientOrderId)).toEqual([`anc-${x.s.alpacaNewsId}-ZZTEST-sell-time-1`]);
      expect(sells[0].riskDecisionId).not.toBeNull();
      const decisions = await db.select().from(riskDecisions).where(eq(riskDecisions.exitTradeId, x.tradeId));
      expect(decisions).toHaveLength(1);
      expect(decisions[0].approved).toBe(true);
      expect(decisions[0].checks).toHaveLength(5);

      // A second sweep places nothing.
      const submitsBefore = b.count("submitOrder");
      const second = await sweep(db, x, D_PLANNED_1505);
      expect(second).toMatchObject({ candidates: 0, due: 0, attempted: 0 });
      expect(b.count("submitOrder")).toBe(submitsBefore);
    });
  });
});


/** Order of broker calls after `from`, as a compact string for ordering assertions. */
const trail = (b: FakeBroker, from: number) =>
  b.calls
    .slice(from)
    .map((c) => c.method)
    .filter((m) => m === "cancelOrder" || m === "submitOrder" || m === "getOrder")
    .join(",");

describe("sync", () => {
  it("a partial entry fill opens the trade with the filled quantity, the rest adds on the next sync", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedPendingEntry(db, 211);
      x.b.fillOrder(x.buyAlpacaId, 4, "50.10");
      await runSync(db, x, D_ENTRY);
      let t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("open");
      expect(t.qtyOpen).toBe(4);
      expect(t.exitByDate).toBe("2026-12-24");
      const [o] = await db.select().from(orders).where(and(eq(orders.tradeId, x.tradeId), eq(orders.side, "buy")));
      expect(o.status).toBe("partially_filled");
      x.b.fillOrder(x.buyAlpacaId, 6, "50.20");
      await runSync(db, x, D_ENTRY);
      t = await tradeOf(db, x.tradeId);
      expect(t.qtyOpen).toBe(10);
      expect(Number(t.avgEntry)).toBeCloseTo(50.16, 6);
      expect(t.exitByDate).toBe("2026-12-24"); // set once at the first fill
    });
  });

  it("a filled order with no fill activity gets exactly one flagged synthetic fill, replaced when the real one appears", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedPendingEntry(db, 212);
      x.b.fillOrder(x.buyAlpacaId, undefined, "50.10");
      const real = [...x.b.fills];
      x.b.fills = []; // the activity feed is behind
      const first = await runSync(db, x, D_ENTRY);
      expect(first.synthetic_fills).toBe(1);
      const again = await runSync(db, x, D_ENTRY);
      expect(again.synthetic_fills).toBe(0);
      const rows = await db.select().from(fills).innerJoin(orders, eq(fills.orderId, orders.id)).where(eq(orders.tradeId, x.tradeId));
      expect(rows).toHaveLength(1);
      expect(rows[0].fills.alpacaActivityId).toMatch(/^synthetic:/);
      expect((rows[0].fills.raw as { synthetic?: boolean }).synthetic).toBe(true);
      expect((await tradeOf(db, x.tradeId)).status).toBe("open");
      x.b.fills = real; // the real activity shows up
      const third = await runSync(db, x, D_ENTRY);
      expect(third.fills_inserted).toBe(1);
      const after = await db.select().from(fills).innerJoin(orders, eq(fills.orderId, orders.id)).where(eq(orders.tradeId, x.tradeId));
      expect(after).toHaveLength(1);
      expect(after[0].fills.alpacaActivityId).not.toMatch(/^synthetic:/);
    });
  });

  it("an entry order that ends canceled with no fill gives failed_entry", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedPendingEntry(db, 213);
      await x.b.cancelOrder(x.buyAlpacaId);
      const r = await runSync(db, x, D_ENTRY);
      expect(r.failed_entry).toBe(1);
      expect((await tradeOf(db, x.tradeId)).status).toBe("failed_entry");
    });
  });

  it("activities for unknown orders are counted as unattributed and ignored", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedPendingEntry(db, 214);
      x.b.fills.push({ activityId: "act-other", orderId: "someone-else", symbol: "AAPL", side: "buy", qty: "1", price: "100", transactionTime: new Date(D_ENTRY) });
      const r = await runSync(db, x, D_ENTRY);
      expect(r.unattributed).toBe(1);
      expect(r.fills_inserted).toBe(0);
      expect((await tradeOf(db, x.tradeId)).status).toBe("pending_entry");
    });
  });

  it("when the calendar window cannot answer the trade stays pending_entry with an alert, never a guessed deadline", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedPendingEntry(db, 215);
      x.b.fillOrder(x.buyAlpacaId, undefined, "50.10");
      const rules = await activeRules(db);
      const r = await syncBroker({ db, broker: x.b, sessions: SESSIONS.slice(0, 3), rules: rules.config, now: new Date(D_ENTRY), tradeIds: [x.tradeId] });
      expect(r.alerts).toContain("exit_dates_unavailable:ZZTEST");
      const t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("pending_entry");
      expect(t.exitByDate).toBeNull();
    });
  });
});

describe("exit sweep failure scenarios", () => {
  it("(a) a cancel that stays pending past the poll limit places no sell; the next tick sells as attempt 1", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 221);
      const { b } = x;
      await b.submitOrder({ clientOrderId: "anc-zz-leftover-a", symbol: "ZZTEST", side: "buy", type: "limit", qty: 1, limitPrice: "40.00", timeInForce: "day" });
      b.cancelPendingPolls = 6;
      const submitsBefore = b.count("submitOrder");
      const first = await sweep(db, x, D_PLANNED_1505);
      expect(first.alerts).toContain("exit_blocked:ZZTEST:cancel_unconfirmed");
      expect(first.attempted).toBe(0);
      expect(b.count("submitOrder")).toBe(submitsBefore);
      expect((await sellsOf(db, x.tradeId))).toHaveLength(0);
      expect((await tradeOf(db, x.tradeId)).status).toBe("open");

      b.cancelPendingPolls = 0;
      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZTEST", "51.00");
      const second = await sweep(db, x, D_PLANNED_1520);
      expect(second.alerts).toEqual([]);
      expect(second.closed).toBe(1);
      expect((await sellsOf(db, x.tradeId)).map((o) => o.clientOrderId)).toEqual([`anc-${x.s.alpacaNewsId}-ZZTEST-sell-time-1`]);
    });
  });

  it("(b) a 403 wash-trade rejection returns the trade to open with an exit_failed alert; the next tick is attempt 2", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 222);
      const { b } = x;
      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZTEST", "51.00");
      b.failNext = "reject-403";
      const first = await sweep(db, x, D_PLANNED_1505);
      expect(first.alerts).toContain("exit_failed:ZZTEST:rejected");
      expect(first.closed).toBe(0);
      let t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("open");
      let sells = await sellsOf(db, x.tradeId);
      expect(sells).toHaveLength(1);
      expect(sells[0].status).toBe("rejected");
      expect(sells[0].clientOrderId.endsWith("sell-time-1")).toBe(true);

      const second = await sweep(db, x, D_PLANNED_1520); // later the same day: three attempts allowed, one is enough
      expect(second.closed).toBe(1);
      sells = await sellsOf(db, x.tradeId);
      expect(sells.map((o) => o.clientOrderId.slice(-6))).toEqual(["time-1", "time-2"]);
      t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("closed");
    });
  });

  it("(c) last 45 minutes, no fill twice then a fill: exactly three sells numbered 1, 2, 3, each after a confirmed cancel", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 223);
      const { b } = x;
      b.sellPolicies = ["none", "none", "immediate"];
      b.fillPrices.set("ZZTEST", "51.00");
      const from = b.calls.length;
      const stats = await sweep(db, x, D_PLANNED_1520);
      expect(stats).toMatchObject({ attempted: 3, closed: 1 });
      expect(stats.alerts).toEqual([]);
      const sells = await sellsOf(db, x.tradeId);
      expect(sells.map((o) => o.clientOrderId.slice(-6))).toEqual(["time-1", "time-2", "time-3"]);
      // Every retry is preceded by a cancel of the previous sell and a status read before the next submit.
      const t = trail(b, from);
      const seq = t.split(",");
      const submits = seq.map((m, i) => (m === "submitOrder" ? i : -1)).filter((i) => i >= 0);
      expect(submits).toHaveLength(3);
      for (const si of submits.slice(1)) {
        const before = seq.slice(0, si);
        const lastCancel = before.lastIndexOf("cancelOrder");
        expect(lastCancel).toBeGreaterThan(before.lastIndexOf("submitOrder"));
        expect(before.slice(lastCancel).includes("getOrder")).toBe(true);
      }
      expect(b.count("cancelOrder")).toBe(2);
      expect((await tradeOf(db, x.tradeId)).status).toBe("closed");
    });
  });

  it("(d) deadline day behaves the same from 09:45: three attempts, reason deadline, no breach", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 224);
      const { b } = x;
      b.sellPolicies = ["none", "none", "immediate"];
      b.fillPrices.set("ZZTEST", "51.00");
      const early = await sweep(db, x, "2026-12-24T14:44:00Z"); // 09:44 ET
      expect(early.due).toBe(0);
      const stats = await sweep(db, x, D_DEADLINE_0950);
      expect(stats).toMatchObject({ due: 1, attempted: 3, closed: 1 });
      const sells = await sellsOf(db, x.tradeId);
      expect(sells.map((o) => o.clientOrderId.slice(-10))).toEqual(["deadline-1", "deadline-2", "deadline-3"]);
      const t = await tradeOf(db, x.tradeId);
      expect(t.exitReason).toBe("deadline");
      expect(t.breach).toBe(false);
    });
  });

  it("(e) overdue: sold at the first tick of the next session, flagged breach with reason overdue", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 225);
      const { b } = x;
      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZTEST", "49.00");
      const stats = await sweep(db, x, D_OVERDUE_1000);
      expect(stats).toMatchObject({ due: 1, closed: 1, breach_flagged: 1 });
      expect(stats.alerts).toContain("exit_overdue:ZZTEST"); // the tick will throw: a breach is never silent
      const t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("closed");
      expect(t.breach).toBe(true);
      expect(t.exitReason).toBe("overdue");
      expect(t.realizedPnl).toBe("-11.000000");
      expect((await sellsOf(db, x.tradeId))[0].clientOrderId).toBe(`anc-${x.s.alpacaNewsId}-ZZTEST-sell-overdue-1`);
    });
  });

  it("(f) a sell that fills 3 of 10 leaves pending_exit with 7 open; the next tick sells 7 and P&L covers both fills", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 226);
      const { b } = x;
      b.sellPolicies = ["partial"];
      b.partialFillQty = 3;
      b.fillPrices.set("ZZTEST", "51.00");
      const first = await sweep(db, x, D_PLANNED_1505);
      expect(first.alerts).toContain("exit_incomplete:ZZTEST");
      let t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("pending_exit");
      expect(t.qtyOpen).toBe(7);

      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZTEST", "52.00");
      const second = await sweep(db, x, D_PLANNED_1520);
      expect(second).toMatchObject({ closed: 1 });
      expect(second.alerts).toEqual([]);
      const sells = await sellsOf(db, x.tradeId);
      expect(sells.map((o) => [o.clientOrderId.slice(-6), o.qty])).toEqual([
        ["time-1", 10],
        ["time-2", 7],
      ]);
      t = await tradeOf(db, x.tradeId);
      expect(t.status).toBe("closed");
      expect(Number(t.avgExit)).toBeCloseTo(51.7, 6); // (3x51 + 7x52) / 10
      expect(t.realizedPnl).toBe("16.000000");
      expect(t.realizedPnlPct).toBe("0.031936");
    });
  });

  it("(g) a closed trade is never swept again", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 227);
      x.b.fillPolicy = "immediate";
      await sweep(db, x, D_DEADLINE_0950);
      const submits = x.b.count("submitOrder");
      const again = await sweep(db, x, "2026-12-24T15:30:00Z");
      expect(again).toMatchObject({ candidates: 0, due: 0, attempted: 0 });
      const later = await sweep(db, x, D_OVERDUE_1000);
      expect(later.candidates).toBe(0);
      expect(x.b.count("submitOrder")).toBe(submits);
    });
  });

  it("(h) the sell never exceeds the held quantity when the position is smaller than qty_open", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 228);
      const { b } = x;
      b.setPosition("ZZTEST", "6", "300");
      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZTEST", "51.00");
      const stats = await sweep(db, x, D_PLANNED_1505);
      expect(stats.alerts).toContain("position_short:ZZTEST");
      const sells = await sellsOf(db, x.tradeId);
      expect(sells).toHaveLength(1);
      expect(sells[0].qty).toBe(6);
      const req = b.calls.filter((c) => c.method === "submitOrder").pop()!.args[0] as { qty: number };
      expect(req.qty).toBe(6);
    });
  });

  it("(i) frozen: no broker write and an exit_frozen alert; entries disabled with writes allowed still exits", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 229);
      const { b } = x;
      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZTEST", "51.00");
      const writes = b.writeCalls;
      const frozen = await sweep(db, x, D_PLANNED_1505, { sw: FROZEN });
      expect(frozen.alerts).toContain("exit_frozen:ZZTEST");
      expect(frozen.attempted).toBe(0);
      expect(b.writeCalls).toBe(writes);
      expect((await tradeOf(db, x.tradeId)).status).toBe("open");

      expect(SHADOW.entriesEnabled).toBe(false);
      expect(SHADOW.writesAllowed).toBe(true);
      const shadow = await sweep(db, x, D_PLANNED_1505, { sw: SHADOW });
      expect(shadow.closed).toBe(1);
      expect(b.writeCalls).toBeGreaterThan(writes);
    });
  });

  it("(j) a missing broker position raises position_missing and places nothing", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 230);
      const { b } = x;
      b.positions = [];
      b.fillPolicy = "immediate";
      const submits = b.count("submitOrder");
      const stats = await sweep(db, x, D_PLANNED_1505);
      expect(stats.alerts).toContain("position_missing:ZZTEST");
      expect(b.count("submitOrder")).toBe(submits);
      expect((await sellsOf(db, x.tradeId))).toHaveLength(0);
    });
  });

  it("(k) a closed market blocks the sell through the gate, with a stored decision and no order", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 231);
      x.b.fillPolicy = "immediate";
      const submits = x.b.count("submitOrder");
      const stats = await sweep(db, x, D_PLANNED_1505, {}, false);
      expect(stats.alerts).toContain("exit_blocked:ZZTEST:market_open");
      expect(x.b.count("submitOrder")).toBe(submits);
      const decisions = await db.select().from(riskDecisions).where(eq(riskDecisions.exitTradeId, x.tradeId));
      expect(decisions).toHaveLength(1);
      expect(decisions[0].approved).toBe(false);
    });
  });

  it("(l) a trade is only swept inside its window: not due on the day before the planned day", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 232);
      x.b.fillPolicy = "immediate";
      const stats = await sweep(db, x, "2026-12-22T20:30:00Z"); // entry day, 15:30 ET
      expect(stats.due).toBe(0);
      expect(x.b.count("submitOrder")).toBe(1);
    });
  });
});


describe("reconcile-close and the trade tick order", () => {
  it("reconcile at 16:20 ET on the deadline day flags breach and throws EXIT_ALERTS; on the planned day it flags nothing", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 241);
      const { b } = x;
      const writes = b.writeCalls;
      const over = (iso: string) => ({ db, broker: b, sessions: SESSIONS, clock: fixedClock(iso), tradeIds: [x.tradeId] });
      const ctx = { now: new Date(), deadline: AbortSignal.timeout(60_000) };

      // Planned day, after the close: the position is late for its plan but not past its deadline.
      const planned = await executeReconcileClose(ctx, over("2026-12-23T21:20:00Z"));
      expect(planned.alerts).toEqual([]);
      expect((await tradeOf(db, x.tradeId)).breach).toBe(false);
      expect(planned.stats).toMatchObject({ still_open: 1, breach_flagged: 0, position_missing: 0 });
      await expect(runReconcileClose(ctx, over("2026-12-23T21:20:00Z"))).resolves.toBeTruthy();

      // Deadline day (early close 13:00 ET), 16:20 ET: still open after the deadline-day close.
      await expect(runReconcileClose(ctx, over("2026-12-24T21:20:00Z"))).rejects.toThrow(/^EXIT_ALERTS: exit_overdue:ZZTEST/);
      const t = await tradeOf(db, x.tradeId);
      expect(t.breach).toBe(true);
      expect(t.status).toBe("open");

      // The flag is never cleared, even if a later run finds nothing to flag.
      await db.update(trades).set({ status: "closed", qtyOpen: 0 }).where(eq(trades.id, x.tradeId));
      expect((await tradeOf(db, x.tradeId)).breach).toBe(true);
      expect(b.writeCalls).toBe(writes); // reconcile never writes to the broker
    });
  });

  it("reconcile reports the day's closed trades with the P&L summed in Decimal, and the position and unattributed counts", async () => {
    await inRollbackTx(script, async (db) => {
      const x = await seedOpenTrade(db, 242);
      const { b } = x;
      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZTEST", "51.00");
      await sweep(db, x, D_PLANNED_1505);
      b.setPosition("STRAY", "5", "100"); // a broker position no trade explains
      const run = await executeReconcileClose(
        { now: new Date(), deadline: AbortSignal.timeout(60_000) },
        { db, broker: b, sessions: SESSIONS, clock: fixedClock("2026-12-23T21:20:00Z"), tradeIds: [x.tradeId] },
      );
      expect(run.alerts).toEqual([]);
      expect(Number(run.stats.closed_today)).toBeGreaterThanOrEqual(1);
      expect(run.stats.unattributed_positions).toBe(1);
      expect(String(run.stats.realized_pnl_today)).toMatch(/^-?\d+\.\d{6}$/);
    });
  });

  it("a full trade tick runs sync, then the exit sweep, then the entry drain: the sell and cancel calls precede the buy submit", async () => {
    await inRollbackTx(script, async (db) => {
      const b = newBroker("2026-12-14T15:00:00Z");
      b.setQuote("ZZEXIT", "50.00", "50.10");
      b.setAsset("ZZEXIT");
      // An open ZZEXIT position entered Monday the 14th: Wednesday the 16th is its deadline day (day 3).
      const x = await seedOpenTrade(db, 243, { symbol: "ZZEXIT", entryIso: "2026-12-14T15:00:00Z", broker: b });
      expect((await tradeOf(db, x.tradeId)).exitByDate).toBe("2026-12-16");
      await b.submitOrder({ clientOrderId: "anc-zz-leftover-tick", symbol: "ZZEXIT", side: "buy", type: "limit", qty: 1, limitPrice: "40.00", timeInForce: "day" });
      // A queued signal for another symbol is the entry to drain (positive id: only inside this rolled-back transaction).
      const sig = await seedSignal(db, { i: 244, positive: true });
      b.setQuote("ZZTEST", "49.95", "50.00");
      b.setAsset("ZZTEST");
      b.fillPolicy = "immediate";
      b.fillPrices.set("ZZEXIT", "51.00");
      at(b, NOW_ISO);
      const from = b.calls.length;
      const run = await executeTradeTick(
        { now: new Date(NOW_ISO), deadline: AbortSignal.timeout(120_000) },
        {
          db: db as never,
          broker: b,
          sessions: SESSIONS,
          clock: fixedClock(NOW_ISO),
          sw: LIVE,
          sleep: noSleep,
          tradeIds: [x.tradeId],
          risk: null,
          drain: { signalIds: [sig.signalId] },
        },
      );
      expect(run.alerts).toEqual([]);
      expect(run.stats).toHaveProperty("sync");
      expect(run.stats).toHaveProperty("exitSweep");
      expect((run.stats.exitSweep as { closed: number }).closed).toBe(1);
      expect((run.stats.drain as { placed: number }).placed).toBe(1);

      const writes = b.calls
        .slice(from)
        .filter((c) => c.method === "cancelOrder" || c.method === "submitOrder")
        .map((c) => (c.method === "cancelOrder" ? "cancel" : `${(c.args[0] as { side: string }).side}:${(c.args[0] as { symbol: string }).symbol}`));
      expect(writes).toEqual(["cancel", "sell:ZZEXIT", "buy:ZZTEST"]);
      expect((await tradeOf(db, x.tradeId)).status).toBe("closed");
    });
  });
});
