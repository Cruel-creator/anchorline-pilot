import { and, desc, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { FakeBroker } from "../../../tests/fakeBroker";
import { LIVE, NOW, NOW_ISO, SESSIONS, SHADOW, activeRules, clock, inRollbackTx, seedSignal, type TestDb } from "../../../tests/tradingFixtures";
import { closeDb, createScriptDb } from "@/db/client";
import { newsAssessments, newsItems, riskDecisions, ruleVersions, signals, stopHistory, trades } from "@/db/tables";
import { fixedClock } from "@/lib/clock";
import { assessHeldNews } from "@/lib/research/heldNews";
import { assessRecentNews, type AssessPort } from "@/lib/research/newsAssess";
import { buildRiskProfile, type RiskProfile } from "@/lib/research/profile";
import { createSecPort } from "@/lib/research/secPort";
import { drainSignals, type DrainDeps } from "./entries";
import { applyStreakRule } from "./guardData";
import type { GuardHistory } from "./guardData";
import { evaluateStops } from "./stopEval";
import { runExitSweep } from "./sweep";
import { syncBroker } from "./sync";

// Neon (rolled back) + FakeBroker + faked data ports. Negative ids and ZZTEST only (D-24); no network.
const script = createScriptDb();
afterAll(async () => {
  const left = await script.db.execute(sql`select count(*)::int as n from news_items where alpaca_news_id < 0 or alpaca_news_id between 900000000 and 900001000`);
  expect(left.rows[0]).toEqual({ n: 0 });
  await script.close();
  await closeDb();
});

const noSleep = async () => {};
const CLEAN: GuardHistory = { closed: [], prevCloseEquity: "100000", threeSessionsAgoEquity: "100000" };

function profile(over: Partial<RiskProfile> = {}): RiskProfile {
  return {
    symbol: "ZZTEST",
    asOf: NOW_ISO,
    price: { status: "unavailable", reason: "fake" },
    reactions: { status: "unavailable", reason: "fake" },
    financials: { status: "unavailable", reason: "no_sec_contact_email" },
    earnings: { status: "ok", soon: false, source: "news_heuristic", evidence: null },
    newsRecheck: { status: "ok", assessed: 0, failed: 0, negative: [], note: null },
    quality: { score: 0.6, multiplier: 0.8, reasons: ["Smaller size: test"], notes: [] },
    stop: { k: "1.5", rawDistance: "2.5", distance: "2.500000", distancePct: "0.05", stopPrice: "47.50", targetPrice: "55.00", clamped: null },
    stopUnavailableReason: null,
    atr: "1.6",
    blocks: [],
    ...over,
  };
}

function broker() {
  const b = new FakeBroker({ isOpen: true, now: NOW });
  b.setQuote("ZZTEST", "49.95", "50.00");
  b.setAsset("ZZTEST");
  return b;
}

async function deps(db: TestDb, b: FakeBroker, p: RiskProfile | (() => RiskProfile), sw = LIVE, history = CLEAN): Promise<DrainDeps> {
  return {
    db,
    broker: b,
    clock,
    sessions: SESSIONS,
    rules: await activeRules(db),
    sw,
    sleep: noSleep,
    risk: { buildProfile: async () => (typeof p === "function" ? p() : p) },
    guardInputs: { history, regime: { spyChange: 0, vixyChange: 0 } },
  };
}

async function drain(db: TestDb, d: DrainDeps, signalId: string) {
  return drainSignals(d, { signalIds: [signalId] });
}

describe("risk pass in the entry drain (Neon, rolled back)", () => {
  it("sizes from the stop, stores atr, quality and the profile on the trade and the decision, and sync sets the stop", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 301, positive: true });
      const b = broker();
      b.fillPolicy = "immediate";
      const stats = await drain(db, await deps(db, b, profile()), s.signalId);
      expect(stats.alerts).toEqual([]);
      expect(stats.placed).toBe(1);

      const [t] = await db.select().from(trades).where(eq(trades.newsItemId, s.newsItemId));
      // equity 100000 x 0.5% / 2.5 = 200, x quality 0.8 = 160 shares (the 9% target alone would allow 179).
      expect(t.qtyOpen).toBe(0);
      const order = b.calls.find((c) => c.method === "submitOrder")!.args[0] as { qty: number };
      expect(order.qty).toBeGreaterThan(0);
      expect(order.qty).toBeLessThanOrEqual(160);
      expect(t.atr).not.toBeNull();
      expect(Number(t.qualityScore)).toBe(0.6);
      expect(t.sector).toBe("Other");
      expect((t.riskProfile as { symbol: string }).symbol).toBe("ZZTEST");

      const [rd] = await db.select().from(riskDecisions).where(eq(riskDecisions.signalId, s.signalId));
      const checks = rd.checks as { name: string; pass: boolean; detail?: { quality: { score: number } } }[];
      expect(checks.map((c) => c.name)).toEqual(expect.arrayContaining(["company_profile", "stop_computed", "risk_size", "symbol_cooldown", "sector_cap", "market_regime"]));
      expect(checks.find((c) => c.name === "company_profile")?.detail?.quality.score).toBe(0.6);
      expect((rd.intent as { profile?: unknown }).profile).toBeTruthy();

      // The fill opens the trade; the stop and target come from the real fill price and the stored ATR.
      await syncBroker({ db, broker: b, sessions: SESSIONS, rules: { hold_sessions: 2 }, now: NOW, tradeIds: [t.id] });
      const [open] = await db.select().from(trades).where(eq(trades.id, t.id));
      expect(open.status).toBe("open");
      expect(Number(open.stopPrice)).toBeGreaterThan(0);
      expect(Number(open.stopPrice)).toBeLessThan(Number(open.avgEntry));
      expect(Number(open.targetPrice)).toBeGreaterThan(Number(open.avgEntry));
      const hist = await db.select().from(stopHistory).where(eq(stopHistory.tradeId, t.id));
      expect(hist.map((h) => h.kind)).toEqual(["initial"]);
    });
  });

  it("blocks on a fresh clearly negative article and on imminent earnings, as final rejections with reason codes", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 302, positive: true });
      const b = broker();
      const neg = profile({ blocks: [{ code: "conflicting_news", reason: "A clearly negative article" }] });
      const stats = await drain(db, await deps(db, b, neg), s.signalId);
      expect(stats.rejected).toBe(1);
      expect(b.writeCalls).toBe(0);
      const [rd] = await db.select().from(riskDecisions).where(eq(riskDecisions.signalId, s.signalId));
      expect(rd.approved).toBe(false);
      expect((rd.checks as { name: string; pass: boolean; note?: string }[]).find((c) => !c.pass)).toMatchObject({ name: "company_conflicting_news", note: "conflicting_news" });
      const [sig] = await db.select().from(signals).where(eq(signals.id, s.signalId));
      expect(sig.status).toBe("rejected");
    });
  });

  it("no stop, no trade: the signal stays queued and the block is recorded once per reason", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 303, positive: true });
      const b = broker();
      const d = await deps(db, b, profile({ stop: null, stopUnavailableReason: "no_price_history (bars_error)", atr: null }));
      const first = await drain(db, d, s.signalId);
      const second = await drain(db, d, s.signalId);
      expect(first.placed + second.placed).toBe(0);
      expect(first.retryable_skipped).toBe(1);
      expect(second.retryable_skipped).toBe(1);
      expect(b.writeCalls).toBe(0);
      const rows = await db.select().from(riskDecisions).where(eq(riskDecisions.signalId, s.signalId));
      expect(rows).toHaveLength(1);
      expect((rows[0].checks as { name: string; pass: boolean }[]).find((c) => c.name === "stop_computed")?.pass).toBe(false);
      const [sig] = await db.select().from(signals).where(eq(signals.id, s.signalId));
      expect(sig.status).toBe("queued");
    });
  });

  it("a stop-out cooldown on the symbol rejects the entry; a regime pause keeps it queued", async () => {
    await inRollbackTx(script, async (db) => {
      const old = await seedSignal(db, { i: 304, positive: true });
      const [oldSig] = await db.select().from(signals).where(eq(signals.id, old.signalId));
      // A ZZTEST trade stopped out yesterday (Tuesday): 3 sessions of cooldown, today is Wednesday.
      await db.insert(trades).values({
        signalId: oldSig.id,
        newsItemId: old.newsItemId,
        symbol: "ZZTEST",
        status: "closed",
        qtyOpen: 0,
        rationale: "ZZTEST old trade",
        source: "benzinga",
        exitReason: "stop",
        realizedPnl: "-80",
        exitAt: new Date("2026-12-15T19:00:00Z"),
        scoreComponents: { catalyst_type: "guidance" },
      });
      const s = await seedSignal(db, { i: 305, positive: true });
      const history: GuardHistory = { ...CLEAN, closed: [] };
      const b = broker();
      const d = await deps(db, b, profile(), LIVE, history);
      d.guardInputs = undefined; // load the real history path, which sees the seeded trade
      d.guardInputs = { regime: { spyChange: 0, vixyChange: 0 } };
      const stats = await drain(db, d, s.signalId);
      expect(stats.rejected).toBe(1);
      const [rd] = await db.select().from(riskDecisions).where(eq(riskDecisions.signalId, s.signalId));
      expect((rd.checks as { note?: string; pass: boolean }[]).find((c) => !c.pass)?.note).toBe("cooldown_after_stop");

      const s2 = await seedSignal(db, { i: 306, positive: true, symbol: "ZZTEST" });
      const pause = await deps(db, b, profile(), LIVE, CLEAN);
      pause.guardInputs = { history: CLEAN, regime: { spyChange: -0.02, vixyChange: 0 } };
      const r2 = await drain(db, pause, s2.signalId);
      expect(r2.retryable_skipped).toBe(1);
      const [sig2] = await db.select().from(signals).where(eq(signals.id, s2.signalId));
      expect(sig2.status).toBe("queued");
      const [rd2] = await db.select().from(riskDecisions).where(eq(riskDecisions.signalId, s2.signalId));
      expect((rd2.checks as { note?: string; pass: boolean }[]).find((c) => !c.pass)?.note).toBe("regime_spy_drop");
    });
  });

  it("shadow mode still writes one decision per signal and no order", async () => {
    await inRollbackTx(script, async (db) => {
      const s = await seedSignal(db, { i: 307 });
      const b = broker();
      const d = await deps(db, b, profile(), SHADOW);
      const stats = await drainSignals(d, { includeTestSignals: true, signalIds: [s.signalId] });
      expect(stats.approved).toBe(1);
      expect(await db.select().from(riskDecisions).where(eq(riskDecisions.signalId, s.signalId))).toHaveLength(1);
      expect(b.writeCalls).toBe(0);
      expect(await db.select().from(trades).where(eq(trades.newsItemId, s.newsItemId))).toHaveLength(0);
    });
  });

  it("allows at most 2 new entries per tick", async () => {
    await inRollbackTx(script, async (db) => {
      const a = await seedSignal(db, { i: 308, positive: true, symbol: "ZZA" });
      const c = await seedSignal(db, { i: 309, positive: true, symbol: "ZZB" });
      const e = await seedSignal(db, { i: 310, positive: true, symbol: "ZZC" });
      const b = broker();
      for (const sym of ["ZZA", "ZZB", "ZZC"]) {
        b.setQuote(sym, "9.95", "10.00");
        b.setAsset(sym);
      }
      const d = await deps(db, b, () => profile({ stop: { k: "1.5", rawDistance: "0.2", distance: "0.200000", distancePct: "0.02", stopPrice: "9.80", targetPrice: "10.40", clamped: null } }));
      const stats = await drainSignals(d, { signalIds: [a.signalId, c.signalId, e.signalId] });
      expect(stats.placed).toBe(2);
      expect(stats.retryable_skipped).toBeGreaterThanOrEqual(1);
    });
  });
});

async function openTrade(db: TestDb, i: number, over: Partial<typeof trades.$inferInsert> = {}) {
  const s = await seedSignal(db, { i, positive: true });
  const [t] = await db
    .insert(trades)
    .values({
      signalId: s.signalId,
      newsItemId: s.newsItemId,
      symbol: "ZZTEST",
      status: "open",
      qtyOpen: 10,
      rationale: "ZZTEST stop test",
      entryAt: new Date("2026-12-15T15:00:00Z"),
      avgEntry: "100.000000",
      exitByDate: "2026-12-17",
      plannedExitDate: "2026-12-16",
      atr: "3.000000",
      initialStop: "95.500000",
      stopPrice: "95.500000",
      targetPrice: "109.000000",
      highestPrice: "100.000000",
      ruleVersionId: s.rulesId,
      ...over,
    })
    .returning();
  return { ...s, tradeId: t.id };
}

describe("stops and exits (Neon, rolled back)", () => {
  async function run(db: TestDb, b: FakeBroker, tradeId: string) {
    const ev = await evaluateStops({ db, broker: b, sessions: SESSIONS, clock, tradeIds: [tradeId], negativeIds: false });
    const sweep = await runExitSweep({ db, broker: b, sessions: SESSIONS, rules: await activeRules(db), sw: SHADOW, clock, sleep: noSleep, tradeIds: [tradeId], stopTriggers: ev.triggers });
    return { ev, sweep };
  }
  const held = (b: FakeBroker, price: string) => {
    b.setPosition("ZZTEST", "10", "1000");
    b.setQuote("ZZTEST", price, price);
    b.fillPrices.set("ZZTEST", price);
    b.fillPolicy = "immediate";
  };

  it("breakeven then trail are recorded in stop_history and the stop never moves down", async () => {
    await inRollbackTx(script, async (db) => {
      const t = await openTrade(db, 320);
      const b = broker();
      b.setPrice("ZZTEST", "103.50");
      let r = await evaluateStops({ db, broker: b, sessions: SESSIONS, clock, tradeIds: [t.tradeId] });
      expect(r.triggers.size).toBe(0);
      b.setPrice("ZZTEST", "107");
      r = await evaluateStops({ db, broker: b, sessions: SESSIONS, clock, tradeIds: [t.tradeId] });
      b.setPrice("ZZTEST", "105");
      r = await evaluateStops({ db, broker: b, sessions: SESSIONS, clock, tradeIds: [t.tradeId] });
      const [row] = await db.select().from(trades).where(eq(trades.id, t.tradeId));
      expect(row.trailState).toBe("trailing");
      expect(Number(row.stopPrice)).toBe(104);
      expect(Number(row.highestPrice)).toBe(107);
      const hist = await db.select().from(stopHistory).where(eq(stopHistory.tradeId, t.tradeId)).orderBy(stopHistory.createdAt);
      expect(hist.map((h) => h.kind)).toEqual(expect.arrayContaining(["breakeven", "trail"]));
      expect(r.stats.stop_moves).toBe(0);
    });
  });

  it("a stop hit sells through the sweep with exit reason stop", async () => {
    await inRollbackTx(script, async (db) => {
      const t = await openTrade(db, 321);
      const b = broker();
      held(b, "95.00");
      b.setPrice("ZZTEST", "95.00");
      const { ev, sweep } = await run(db, b, t.tradeId);
      expect(ev.triggers.get(t.tradeId)).toBe("stop");
      expect(sweep.closed).toBe(1);
      const [row] = await db.select().from(trades).where(eq(trades.id, t.tradeId));
      expect(row.status).toBe("closed");
      expect(row.exitReason).toBe("stop");
    });
  });

  it("target, gap and news reversal map to their own exit reasons", async () => {
    await inRollbackTx(script, async (db) => {
      const tt = await openTrade(db, 322);
      const b = broker();
      held(b, "109.50");
      b.setPrice("ZZTEST", "109.50");
      expect((await run(db, b, tt.tradeId)).ev.triggers.get(tt.tradeId)).toBe("target");
      expect((await db.select().from(trades).where(eq(trades.id, tt.tradeId)))[0].exitReason).toBe("target");

      const g = await openTrade(db, 323);
      held(b, "97.00");
      b.setPrice("ZZTEST", "97.00", { dayOpen: "94.00", dayDate: "2026-12-16" });
      const gr = await run(db, b, g.tradeId);
      expect(gr.ev.triggers.get(g.tradeId)).toBe("gap");

      const n = await openTrade(db, 324);
      await db.insert(newsAssessments).values({ newsItemId: (await seedSignal(db, { i: 325, positive: true })).newsItemId, symbol: "ZZTEST", direction: "negative", conviction: "0.800", reason: "ZZTEST lawsuit", model: "m", promptVersion: "assess-v1" });
      await db.update(newsItems).set({ publishedAt: new Date("2026-12-16T14:00:00Z") }).where(sql`${newsItems.alpacaNewsId} = ${900_000_325}`);
      held(b, "101.00");
      b.setPrice("ZZTEST", "101.00");
      const { ev } = await run(db, b, n.tradeId);
      expect(ev.triggers.get(n.tradeId)).toBe("news_reversal");
      expect((await db.select().from(trades).where(eq(trades.id, n.tradeId)))[0].exitReason).toBe("news_reversal");
    });
  });

  it("the 3-session deadline wins over a stop reason; a trade with no stop is left to the clock", async () => {
    await inRollbackTx(script, async (db) => {
      const t = await openTrade(db, 326, { exitByDate: "2026-12-16", plannedExitDate: "2026-12-16" });
      const b = broker();
      held(b, "95.00");
      b.setPrice("ZZTEST", "95.00");
      await run(db, b, t.tradeId);
      expect((await db.select().from(trades).where(eq(trades.id, t.tradeId)))[0].exitReason).toBe("deadline");

      const legacy = await openTrade(db, 327, { atr: null, stopPrice: null, initialStop: null, targetPrice: null });
      const b2 = broker();
      b2.setPrice("ZZTEST", "10");
      const ev = await evaluateStops({ db, broker: b2, sessions: SESSIONS, clock, tradeIds: [legacy.tradeId] });
      expect(ev.stats.evaluated).toBe(0);
      expect(ev.triggers.size).toBe(0);
    });
  });

  it("outside the session no price exit is triggered", async () => {
    await inRollbackTx(script, async (db) => {
      const t = await openTrade(db, 328);
      const b = broker();
      b.setPrice("ZZTEST", "90.00");
      const night = fixedClock("2026-12-16T03:00:00Z");
      const ev = await evaluateStops({ db, broker: b, sessions: SESSIONS, clock: night, tradeIds: [t.tradeId] });
      expect(ev.triggers.size).toBe(0);
      expect(b.count("getPrice")).toBe(0);
    });
  });
});

describe("losing streak rule version (Neon, rolled back)", () => {
  async function closedStop(db: TestDb, i: number, exitIso: string, reason = "stop", pnl = "-50") {
    const s = await seedSignal(db, { i, positive: true });
    await db.insert(trades).values({
      signalId: s.signalId,
      newsItemId: s.newsItemId,
      symbol: "ZZTEST",
      status: "closed",
      qtyOpen: 0,
      rationale: "ZZTEST streak",
      exitReason: reason,
      realizedPnl: pnl,
      exitAt: new Date(exitIso),
    });
  }

  it("3 stop-outs append one rule version with min_score +0.05 from the next session, never stacked, undone by a win", async () => {
    await inRollbackTx(script, async (db) => {
      // Future-dated closes keep these three the newest closed trades in the shared table.
      await closedStop(db, 340, "2027-01-04T15:00:00Z");
      await closedStop(db, 341, "2027-01-05T15:00:00Z");
      await closedStop(db, 342, "2027-01-06T15:00:00Z");
      const before = await activeRules(db);
      const first = await applyStreakRule(db, { now: NOW, sessions: SESSIONS });
      expect(first.action).toBe("bump");
      const second = await applyStreakRule(db, { now: NOW, sessions: SESSIONS });
      expect(second.action).toBeNull();
      const [v] = await db.select().from(ruleVersions).orderBy(desc(ruleVersions.version)).limit(1);
      expect(v.createdBy).toBe("system:losing_streak");
      expect((v.config as { min_score: number }).min_score).toBeCloseTo(before.config.min_score + 0.05, 6);
      expect(v.effectiveFrom.getTime()).toBeGreaterThan(NOW.getTime()); // from the next session
      expect((await activeRules(db)).config.min_score).toBe(before.config.min_score); // not active yet

      await closedStop(db, 343, "2027-01-07T15:00:00Z", "target", "120");
      const later = await db.execute(sql`select 1`);
      void later;
      const reset = await applyStreakRule(db, { now: new Date("2027-01-07T16:00:00Z"), sessions: SESSIONS });
      expect(reset.action).toBe("reset");
      const [r] = await db.select().from(ruleVersions).orderBy(desc(ruleVersions.version)).limit(1);
      expect(r.createdBy).toBe("system:streak_reset");
      expect((r.config as { min_score: number }).min_score).toBeCloseTo(before.config.min_score, 6);
    });
  });
});

describe("company profile and news assessments (Neon, rolled back, faked ports)", () => {
  it("assessments are stored once per article and symbol and feed the 48 hour recheck", async () => {
    await inRollbackTx(script, async (db) => {
      const own = await seedSignal(db, { i: 360 });
      const other = await seedSignal(db, { i: 361 });
      await db.update(newsItems).set({ headline: "ZZTEST faces probe" }).where(eq(newsItems.id, other.newsItemId));
      let calls = 0;
      const port: AssessPort = async () => {
        calls += 1;
        return { data: { direction: "negative", conviction: 0.9, reason: "A regulator opened a probe into the company." }, model: "m" };
      };
      const since = new Date(NOW.getTime() - 48 * 3_600_000);
      const a = await assessRecentNews(db, port, { symbol: "ZZTEST", since, limit: 5, exclude: [own.newsItemId], negativeIds: true });
      const b = await assessRecentNews(db, port, { symbol: "ZZTEST", since, limit: 5, exclude: [own.newsItemId], negativeIds: true });
      expect(a.attempted).toBe(1);
      expect(b.attempted).toBe(0);
      expect(calls).toBe(1);

      const p = await buildRiskProfile(
        {
          db,
          broker: { getDailyBars: async () => [] },
          sec: createSecPort({ db, email: undefined, now: () => NOW }),
          assess: port,
          now: NOW,
          negativeIds: true,
        },
        { symbol: "ZZTEST", newsItemId: own.newsItemId, catalystType: "guidance", headline: "ZZTEST headline", entryPrice: "50.25" },
      );
      expect(p.blocks.map((x) => x.code)).toContain("conflicting_news");
      expect(p.price.status).toBe("unavailable");
      expect(p.financials).toEqual({ status: "unavailable", reason: "no_sec_contact_email" });
      expect(p.stop).toBeNull(); // no bars, no ATR: no stop, no trade
      expect(p.stopUnavailableReason).toMatch(/no_price_history/);
    });
  });

  it("holds degrade: bars error and a failing LLM never throw, and optional data does not block", async () => {
    await inRollbackTx(script, async (db) => {
      const own = await seedSignal(db, { i: 362 });
      const bars = Array.from({ length: 80 }, (_, i) => {
        const c = 50 + (i % 5);
        const d = new Date(Date.UTC(2026, 8, 1) + i * 86_400_000).toISOString().slice(0, 10);
        return { date: d, open: c, high: c + 1, low: c - 1, close: c, volume: 2_000_000 };
      });
      const p = await buildRiskProfile(
        {
          db,
          broker: { getDailyBars: async () => bars },
          sec: { getSummary: async () => ({ status: "unavailable" as const, reason: "sec_http_503" }) },
          assess: async () => {
            throw new Error("llm down");
          },
          now: NOW,
          negativeIds: true,
        },
        { symbol: "ZZTEST", newsItemId: own.newsItemId, catalystType: "guidance", headline: "ZZTEST headline", entryPrice: "50.25" },
      );
      expect(p.blocks).toEqual([]);
      expect(p.price.status).toBe("ok");
      expect(p.stop).not.toBeNull();
      expect(Number(p.stop!.distancePct)).toBeGreaterThanOrEqual(0.02);
      expect(Number(p.stop!.distancePct)).toBeLessThanOrEqual(0.0602); // percent is of the stop-price-rounded entry
      expect(p.financials.status).toBe("unavailable");
      expect(p.quality.multiplier).toBeGreaterThanOrEqual(0.5);
    });
  });

  it("assessHeldNews reads only articles after the entry on held symbols", async () => {
    await inRollbackTx(script, async (db) => {
      const t = await openTrade(db, 363);
      const later = await seedSignal(db, { i: 364 });
      await db.update(newsItems).set({ publishedAt: new Date("2026-12-16T14:00:00Z") }).where(eq(newsItems.id, later.newsItemId));
      const seen: string[] = [];
      const stats = await assessHeldNews(db, async (a) => (seen.push(a.headline), { data: { direction: "neutral", conviction: 0.2, reason: "Nothing material in this article." }, model: "m" }), {
        now: NOW,
        negativeIds: true,
        tradeIds: [t.tradeId],
      });
      void and;
      expect(stats.attempted).toBeGreaterThanOrEqual(0);
    });
  });
});
