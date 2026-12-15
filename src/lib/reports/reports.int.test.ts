import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { inRollbackTx, type TestDb } from "../../../tests/tradingFixtures";
import { closeDb, createScriptDb } from "@/db/client";
import { judgements, newsItems, reports, signals, trades } from "@/db/tables";
import { buildFixtureSessions, FIXTURE_Q4_2026 } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import type { AccountReader } from "@/lib/public/account";
import { runDailyReport } from "./dailyReport";
import { ReportFactsSchema, type ReportDb } from "./facts";
import { ensureReport, latestReportDate, loadReportRow, REPORT_KIND } from "./store";

// Real Neon, fake account reader, fixture sessions. The database is shared with production (D-24): every
// test but the concurrency one runs in a transaction that is rolled back, with negative news ids and ZZTEST.
const script = createScriptDb();
const SESSIONS = FIXTURE_Q4_2026.map(toSession);
const BASE = "https://pilot.example.test";
const SESSION_DATE = "2026-11-03";
const NOW = new Date("2026-11-03T13:30:00Z"); // 08:30 ET after the DST change; window opens 2026-11-02T14:30Z
const CONCURRENT_DATE = "2026-11-04";

afterAll(async () => {
  await script.db.delete(reports).where(and(eq(reports.reportDate, CONCURRENT_DATE), eq(reports.kind, REPORT_KIND)));
  const left = await script.db.execute(sql`select count(*)::int as n from news_items where alpaca_news_id between -9300999 and -9300000`);
  expect(left.rows[0]).toEqual({ n: 0 });
  await script.close();
  await closeDb();
});

function reader(over: Partial<{ equity: string; cash: string; positions: { symbol: string; qty: string; marketValue: string }[]; delayMs: number; fail: boolean }> = {}): AccountReader {
  return {
    async getAccountSnapshot() {
      if (over.delayMs) await new Promise((r) => setTimeout(r, over.delayMs));
      if (over.fail) throw new Error("alpaca down");
      return {
        equity: over.equity ?? "100412.50",
        cash: over.cash ?? "99500.00",
        positions: over.positions ?? [{ symbol: "ZZTEST", qty: "10", marketValue: "520.00" }],
        asOf: NOW,
      };
    },
  };
}

interface SeedOpts {
  i: number;
  status: string;
  entryAt: string;
  exitAt?: string;
  avgExit?: string;
  pnl?: string;
  pnlPct?: string;
  exitReason?: string;
  qtyOpen?: number;
  fetchedAt?: string;
  headline?: string;
  rationale?: string;
}

async function seedTrade(db: TestDb, o: SeedOpts) {
  const at = new Date(o.fetchedAt ?? o.entryAt);
  const [news] = await db
    .insert(newsItems)
    .values({
      alpacaNewsId: -9_300_000 - o.i,
      headline: o.headline ?? `ZZTEST report headline ${o.i}`,
      url: `https://example.test/report-${o.i}`,
      source: "benzinga",
      symbols: ["ZZTEST"],
      publishedAt: at,
      fetchedAt: at,
      status: "judged",
    })
    .returning();
  const [j] = await db
    .insert(judgements)
    .values({ newsItemId: news.id, ticker: "ZZTEST", decision: "BUY", conviction: "0.900", model: "test-model-zz", promptVersion: "test-v1", valid: true, createdAt: at })
    .returning();
  const [sig] = await db
    .insert(signals)
    .values({ newsItemId: news.id, judgementId: j.id, symbol: "ZZTEST", conviction: "0.900", status: "consumed", createdAt: at })
    .returning();
  const [t] = await db
    .insert(trades)
    .values({
      signalId: sig.id,
      newsItemId: news.id,
      symbol: "ZZTEST",
      status: o.status,
      qtyOpen: o.qtyOpen ?? 0,
      entryAt: new Date(o.entryAt),
      avgEntry: "50.000000",
      exitAt: o.exitAt ? new Date(o.exitAt) : null,
      avgExit: o.avgExit ?? null,
      exitReason: o.exitReason ?? null,
      realizedPnl: o.pnl ?? null,
      realizedPnlPct: o.pnlPct ?? null,
      rationale: o.rationale ?? "Guidance was raised for the full year.",
      headline: o.headline ?? `ZZTEST report headline ${o.i}`,
      url: `https://example.test/report-${o.i}`,
      source: "benzinga",
      plannedExitDate: "2026-11-04",
      exitByDate: "2026-11-04",
    })
    .returning();
  return { news, trade: t };
}

const asDb = (tx: TestDb) => tx as unknown as ReportDb;

describe("daily report on Neon (rolled back)", () => {
  it("builds one ready report from database rows, then a re-run changes nothing", async () => {
    await inRollbackTx(script, async (tx) => {
      await seedTrade(tx, { i: 1, status: "open", entryAt: "2026-11-02T15:10:00Z", qtyOpen: 10 });
      const deps = { db: asDb(tx), reader: reader(), sessions: SESSIONS, baseUrl: BASE, includeTestRows: true };

      const first = await runDailyReport({ now: NOW }, deps);
      expect(first).toMatchObject({ report: "ok", sessionDate: SESSION_DATE, outcome: "built", status: "ready", bought: 1 });

      const rows = await tx.select().from(reports).where(eq(reports.reportDate, SESSION_DATE));
      expect(rows).toHaveLength(1);
      const row = rows[0];
      expect(row.status).toBe("ready");
      const facts = ReportFactsSchema.parse(row.factPack);
      expect(facts.bought).toHaveLength(1);
      expect(facts.bought[0].headline).toBe("ZZTEST report headline 1");
      expect(facts.bought[0].newsUrl).toMatch(/^https?:\/\//);
      expect(facts.account?.returnPct).toBe("0.004125");
      expect(row.bodyText).toContain("ZZTEST report headline 1");
      expect(row.bodyText).toContain(`${BASE}/trades/${facts.bought[0].tradeId}`);
      expect(row.bodyHtml).toContain("ZZTEST report headline 1");

      const second = await runDailyReport({ now: new Date(NOW.getTime() + 30 * 60_000) }, deps);
      expect(second).toMatchObject({ outcome: "existing", status: "ready" });
      const [again] = await tx.select().from(reports).where(eq(reports.reportDate, SESSION_DATE));
      expect(again.updatedAt.getTime()).toBe(row.updatedAt.getTime());
      expect((again.factPack as { generatedAt: string }).generatedAt).toBe(facts.generatedAt);
    });
  });

  it("a failed account read degrades the report instead of blocking it", async () => {
    await inRollbackTx(script, async (tx) => {
      const out = await runDailyReport({ now: NOW }, { db: asDb(tx), reader: reader({ fail: true }), sessions: SESSIONS, baseUrl: BASE, includeTestRows: true });
      expect(out).toMatchObject({ outcome: "built", status: "ready", degraded: ["account"] });
      const row = await loadReportRow(asDb(tx), SESSION_DATE);
      expect(row?.bodyText).toContain("unavailable");
      expect(await latestReportDate(asDb(tx))).toBe(SESSION_DATE);
    });
  });

  it("a date that is not a session builds nothing", async () => {
    await inRollbackTx(script, async (tx) => {
      const out = await runDailyReport({ now: new Date("2026-11-07T13:30:00Z") }, { db: asDb(tx), reader: reader(), sessions: SESSIONS, baseUrl: BASE });
      expect(out).toEqual({ report: "not_a_session", sessionDate: "2026-11-07" });
      expect(await loadReportRow(asDb(tx), "2026-11-07")).toBeNull();
    });
  });

  it("reclaims a report stuck in building exactly once", async () => {
    await inRollbackTx(script, async (tx) => {
      const stuckAt = new Date(NOW.getTime() - 11 * 60_000);
      await tx.insert(reports).values({ reportDate: SESSION_DATE, kind: REPORT_KIND, status: "building", updatedAt: stuckAt });
      const deps = { db: asDb(tx), reader: reader(), sessions: SESSIONS, now: NOW, baseUrl: BASE };
      const fresh = await ensureReport(deps, { sessionDate: SESSION_DATE, buildMode: "scheduled", includeTestRows: true });
      expect(fresh.outcome).toBe("built");
      expect(fresh.row.status).toBe("ready");
      const again = await ensureReport(deps, { sessionDate: SESSION_DATE, buildMode: "scheduled", includeTestRows: true });
      expect(again.outcome).toBe("existing");
    });
  });

  it("leaves a recent building row alone", async () => {
    await inRollbackTx(script, async (tx) => {
      await tx.insert(reports).values({ reportDate: SESSION_DATE, kind: REPORT_KIND, status: "building", updatedAt: new Date(NOW.getTime() - 60_000) });
      const r = await ensureReport({ db: asDb(tx), reader: reader(), sessions: SESSIONS, now: NOW, baseUrl: BASE }, { sessionDate: SESSION_DATE, buildMode: "scheduled" });
      expect(r.outcome).toBe("building_elsewhere");
      expect(r.row.status).toBe("building");
    });
  });
});

describe("concurrent builds on Neon (committed rows, cleaned up in afterAll)", () => {
  it("two parallel builds for one date leave one row and exactly one built outcome", async () => {
    const sessions = buildFixtureSessions("2026-10-26", "2026-11-30").map(toSession);
    const deps = {
      db: script.db as unknown as ReportDb,
      reader: reader({ delayMs: 150 }),
      sessions,
      now: new Date(`${CONCURRENT_DATE}T13:30:00Z`),
      baseUrl: BASE,
    };
    const args = { sessionDate: CONCURRENT_DATE, buildMode: "script" as const };
    const results = await Promise.all([ensureReport(deps, args), ensureReport(deps, args)]);
    expect(results.map((r) => r.outcome).sort()).toEqual(["building_elsewhere", "built"]);
    const rows = await script.db.select().from(reports).where(and(eq(reports.reportDate, CONCURRENT_DATE), eq(reports.kind, REPORT_KIND)));
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("ready");
  });
});
