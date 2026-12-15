import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { FakeBroker } from "../../../tests/fakeBroker";
import { clock, inRollbackTx, LIVE, activeRules, SESSIONS, SHADOW, seedSignal, type TestDb } from "../../../tests/tradingFixtures";
import { closeDb, createScriptDb } from "@/db/client";
import { orders, riskDecisions, signals, trades } from "@/db/tables";
import { createAlpacaBroker } from "./broker";
import { drainSignals, type DrainDeps } from "./entries";
import { ENTRY_CHECK_NAMES } from "./risk";

// Real Neon (rolled back), FakeBroker. Shadow mode: the drain stores a decision and nothing else.
const script = createScriptDb();
afterAll(async () => {
  const left = await script.db.execute(sql`select count(*)::int as n from news_items where alpaca_news_id < 0`);
  expect(left.rows[0]).toEqual({ n: 0 });
  await script.close();
  await closeDb();
});

function broker(opts: { isOpen?: boolean } = {}) {
  const b = new FakeBroker({ isOpen: opts.isOpen ?? true });
  b.setQuote("ZZTEST", "49.95", "50.00");
  b.setAsset("ZZTEST");
  return b;
}

async function deps(db: TestDb, b: FakeBroker, sw = SHADOW): Promise<DrainDeps> {
  return { db, broker: b, clock, sessions: SESSIONS, rules: await activeRules(db), sw };
}

async function rowsFor(db: TestDb, newsItemId: string, signalId: string) {
  const decisions = await db.select().from(riskDecisions).where(eq(riskDecisions.signalId, signalId));
  const o = await db.select().from(orders).where(eq(orders.newsItemId, newsItemId));
  const t = await db.select().from(trades).where(eq(trades.newsItemId, newsItemId));
  const [sig] = await db.select().from(signals).where(eq(signals.id, signalId));
  return { decisions, orders: o, trades: t, signal: sig };
}

describe("entry drain in shadow mode on Neon (rolled back)", () => {
  it("stores exactly one shadow decision with all fifteen checks and writes nothing to the broker or order tables", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 1 });
      const b = broker();
      const stats = await drainSignals(await deps(db, b), { includeTestSignals: true, signalIds: [s.signalId] });
      expect(stats.alerts).toEqual([]);
      const r = await rowsFor(db, s.newsItemId, s.signalId);
      expect(r.decisions).toHaveLength(1);
      const d = r.decisions[0];
      expect((d.intent as { mode: string }).mode).toBe("shadow");
      const names = (d.checks as { name: string }[]).map((c) => c.name);
      expect(names).toEqual([...ENTRY_CHECK_NAMES]);
      const digest = d.snapshotDigest as { equity: string; cash: string };
      expect(digest.equity).toBe("100000");
      expect(digest.cash).toBe("100000");
      expect(d.approved).toBe(true);
      expect(d.adjustedQty).toBeGreaterThanOrEqual(1);
      expect(r.orders).toHaveLength(0);
      expect(r.trades).toHaveLength(0);
      expect(b.writeCalls).toBe(0);
      expect(r.signal.status).toBe("queued");
      expect(r.signal.refPrice).toBe("50.000000");
      expect(r.signal.targetNotional).not.toBeNull();
    });
  });

  it("a second drain adds no second shadow decision for the same signal", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 2 });
      const b = broker();
      const d = await deps(db, b);
      await drainSignals(d, { includeTestSignals: true, signalIds: [s.signalId] });
      const second = await drainSignals(d, { includeTestSignals: true, signalIds: [s.signalId] });
      expect(second.candidates).toBe(0);
      const r = await rowsFor(db, s.newsItemId, s.signalId);
      expect(r.decisions).toHaveLength(1);
    });
  });

  it("a closed market is retryable: no decision row, the signal stays queued", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 3 });
      const b = broker({ isOpen: false });
      const stats = await drainSignals(await deps(db, b), { includeTestSignals: true, signalIds: [s.signalId] });
      expect(stats.retryable_skipped).toBe(1);
      const r = await rowsFor(db, s.newsItemId, s.signalId);
      expect(r.decisions).toHaveLength(0);
      expect(r.signal.status).toBe("queued");
    });
  });

  it("a terminal failure (spread too wide) stores the decision and rejects the signal", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 4 });
      const b = broker();
      b.setQuote("ZZTEST", "45.00", "50.00");
      const stats = await drainSignals(await deps(db, b), { includeTestSignals: true, signalIds: [s.signalId] });
      expect(stats.rejected).toBe(1);
      const r = await rowsFor(db, s.newsItemId, s.signalId);
      expect(r.decisions).toHaveLength(1);
      expect(r.decisions[0].approved).toBe(false);
      expect(r.decisions[0].adjustedQty).toBe(0);
      expect(r.signal.status).toBe("rejected");
    });
  });

  it("a stale signal expires", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 5, ageMinutes: 5000 });
      const stats = await drainSignals(await deps(db, broker()), { includeTestSignals: true, signalIds: [s.signalId] });
      expect(stats.expired).toBe(1);
      const r = await rowsFor(db, s.newsItemId, s.signalId);
      expect(r.signal.status).toBe("expired");
    });
  });

  it("the production drain never touches non-positive news ids (D-24)", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 6 });
      const b = broker();
      const stats = await drainSignals(await deps(db, b), { signalIds: [s.signalId] });
      expect(stats.candidates).toBe(0);
      expect(b.calls).toHaveLength(0);
      const r = await rowsFor(db, s.newsItemId, s.signalId);
      expect(r.decisions).toHaveLength(0);
    });
  });

  it("test signals can only be drained in shadow mode", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 7 });
      await expect(
        drainSignals(await deps(db, broker(), LIVE), { includeTestSignals: true, signalIds: [s.signalId] }),
      ).rejects.toThrow("DRAIN_TEST_SIGNALS_REQUIRE_SHADOW");
    });
  });

  it("a broker read failure leaves the signal queued and is counted", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 8 });
      const b = broker();
      b.readFailure.add("getQuote");
      const stats = await drainSignals(await deps(db, b), { includeTestSignals: true, signalIds: [s.signalId] });
      expect(stats.infra_errors).toBe(1);
      const r = await rowsFor(db, s.newsItemId, s.signalId);
      expect(r.decisions).toHaveLength(0);
      expect(r.signal.status).toBe("queued");
    });
  });
});

// Opt-in against the real paper account, read-only broker and shadow switch. Needs a valid paper key:
//   RUN_LIVE_ALPACA_TESTS=1 npm run test:int -- entries
describe.skipIf(process.env.RUN_LIVE_ALPACA_TESTS !== "1")("shadow drain against the real paper account", () => {
  it("evaluates a SPY signal with the real snapshot and writes nothing to the broker or order tables", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 90, symbol: "SPY", score: "0.9" });
      const real = createAlpacaBroker({ writesAllowed: false });
      const live = await drainSignals(
        { db, broker: real, clock: { now: () => new Date() }, sessions: SESSIONS, rules: await activeRules(db), sw: SHADOW },
        { includeTestSignals: true, signalIds: [s.signalId] },
      );
      const r = await rowsFor(db, s.newsItemId, s.signalId);
      expect(r.orders).toHaveLength(0);
      expect(r.trades).toHaveLength(0);
      if (r.decisions.length === 1) {
        const names = (r.decisions[0].checks as { name: string }[]).map((c) => c.name);
        expect(names).toEqual([...ENTRY_CHECK_NAMES]);
        const digest = r.decisions[0].snapshotDigest as { equity: string; cash: string };
        expect(digest.equity.length).toBeGreaterThan(0);
        expect(digest.cash.length).toBeGreaterThan(0);
      } else {
        expect(live.retryable_skipped + live.infra_errors).toBe(1);
      }
    });
  });
});
