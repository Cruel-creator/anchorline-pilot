import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { FakeBroker } from "../../../tests/fakeBroker";
import {
  LIVE,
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

function newBroker(at: string): FakeBroker {
  const b = new FakeBroker({ isOpen: true, now: new Date(at) });
  b.setQuote("ZZTEST", "49.95", "50.00");
  b.setAsset("ZZTEST");
  b.enforceWashTrade = true;
  return b;
}

function at(b: FakeBroker, iso: string) {
  b.clock = { ...b.clock, timestamp: new Date(iso), isOpen: true };
}

const ctxOf = (db: TestDb, b: FakeBroker, sw: SwitchState, iso: string): OrderCtx => ({ db, broker: b, sw, clock: fixedClock(iso), sleep: noSleep });

async function entryArgs(db: TestDb, s: Awaited<ReturnType<typeof seedSignal>>, qty: number): Promise<PlaceEntryArgs> {
  const [rd] = await db
    .insert(riskDecisions)
    .values({ signalId: s.signalId, intent: { kind: "entry", mode: "live" }, approved: true, adjustedQty: qty, ruleVersionId: s.rulesId })
    .returning({ id: riskDecisions.id });
  return {
    signalId: s.signalId,
    newsItemId: s.newsItemId,
    alpacaNewsId: s.alpacaNewsId,
    symbol: "ZZTEST",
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
async function seedPendingEntry(db: TestDb, i: number, qty = 10, entryIso = D_ENTRY): Promise<Seeded> {
  const s = await seedSignal(db, { i });
  const b = newBroker(entryIso);
  b.fillPolicy = "none";
  const r = await placeEntry(ctxOf(db, b, LIVE, entryIso), await entryArgs(db, s, qty));
  expect(r.status).toBe("submitted");
  const [o] = await db.select().from(orders).where(eq(orders.tradeId, r.tradeId));
  return { s, b, tradeId: r.tradeId, buyAlpacaId: o.alpacaOrderId as string };
}

async function runSync(db: TestDb, x: Seeded, iso: string): Promise<SyncStats> {
  const rules = await activeRules(db);
  return syncBroker({ db, broker: x.b, sessions: SESSIONS, rules: rules.config, now: new Date(iso), tradeIds: [x.tradeId] });
}

/** Seeds a filled entry and syncs it to an open trade. */
async function seedOpenTrade(db: TestDb, i: number, opts: { qty?: number; entryIso?: string; px?: string } = {}): Promise<Seeded> {
  const entryIso = opts.entryIso ?? D_ENTRY;
  const x = await seedPendingEntry(db, i, opts.qty ?? 10, entryIso);
  x.b.fillOrder(x.buyAlpacaId, undefined, opts.px ?? "50.10");
  await runSync(db, x, entryIso);
  return x;
}

async function sweep(db: TestDb, x: Seeded, iso: string, over: Partial<SweepDeps> = {}): Promise<SweepStats> {
  at(x.b, iso);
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
