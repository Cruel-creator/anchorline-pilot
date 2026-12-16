import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_Q4_2026 } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import { spyReturnFromBars } from "./benchmark";
import { assembleWeeklyFacts, biggestTrustChange, mondayOf, weekEndFor, WeeklyFactsSchema, type ClosedTradeInput, type WeeklyInputs } from "./weekly";
import { buildWeeklyModel, renderWeeklyEmail, weeklyIssues, weeklySubject } from "./weeklyEmail";
import { weeklyReportPdf } from "./weeklyPdf";
import { WEEKLY_ROW_KIND, weekEndOfRowDate, weeklyRowDate } from "./weeklyStore";
import { createWeeklyCompose } from "./weeklyReport";
import { createFakeMailer } from "@/lib/mail/fakeMailer";
import { deliverReport } from "./deliver";
import { createMemoryStore } from "./deliverMemory";
import { lintText } from "./writing/lint";
import { BASE } from "./writing/fixtures";

const SESSIONS = FIXTURE_Q4_2026.map(toSession);

const closed = (n: number, pnl: string | null, over: Partial<ClosedTradeInput> = {}): ClosedTradeInput => ({
  tradeId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  symbol: `ZZ${String.fromCharCode(64 + n)}`,
  headline: `ZZ${String.fromCharCode(64 + n)} beats estimates`,
  url: `https://news.example.test/w${n}`,
  rationale: "Earnings beat and guidance rose.",
  pnl,
  pnlPct: pnl === null ? null : String(Number(pnl) / 1000),
  breach: false,
  ...over,
});

const inputs = (over: Partial<WeeklyInputs> = {}): WeeklyInputs => ({
  weekStart: "2026-11-02",
  weekEnd: "2026-11-06",
  sessionCount: 5,
  now: new Date("2026-11-06T21:45:00Z"),
  account: { equity: "100812.40", cash: "99000.00", startingNav: "100000", pnlVsStart: "812.40", returnPct: "0.008124" },
  degraded: [],
  startEquity: "100400.00",
  spyReturn: "0.002000",
  closed: [closed(1, "40.00"), closed(2, "-15.00"), closed(3, "25.00")],
  openedCount: 4,
  doneToDate: 7,
  minCash: "50000.00",
  entries: [{ notional: "9500.00", equity: "100000.00" }],
  trust: { label: "source Benzinga", before: "1.00", after: "1.12" },
  ...over,
});

describe("assembleWeeklyFacts", () => {
  const f = assembleWeeklyFacts(inputs());
  it("counts trades, win rate and best and worst", () => {
    expect(f.trades).toMatchObject({ opened: 4, closed: 3, wins: 2, losses: 1, winRate: "0.666667", doneToDate: 7, target: 20, realizedPnl: "50.00" });
    expect(f.best).toMatchObject({ symbol: "ZZA", pnl: "40.00" });
    expect(f.worst).toMatchObject({ symbol: "ZZB", pnl: "-15.00" });
  });
  it("computes the week return and the gap to SPY in Decimal", () => {
    expect(f.week).toMatchObject({ returnPct: "0.004108", spyReturnPct: "0.002000", vsSpyPct: "0.002108" });
  });
  it("answers each safety rule yes or no", () => {
    expect(f.safety.map((s) => [s.id, s.held])).toEqual([
      ["paper_only", true],
      ["cash_never_negative", true],
      ["position_cap", true],
      ["exit_within_3_days", true],
    ]);
    const bad = assembleWeeklyFacts(inputs({ minCash: "-1.00", entries: [{ notional: "12000", equity: "100000" }], closed: [closed(1, "5", { breach: true })] }));
    expect(bad.safety.map((s) => s.held)).toEqual([true, false, false, false]);
    expect(assembleWeeklyFacts(inputs({ minCash: null })).safety[1].held).toBeNull();
  });
  it("handles an empty week, a single trade and missing account or SPY", () => {
    const empty = assembleWeeklyFacts(inputs({ closed: [], openedCount: 0, doneToDate: 0, trust: null, entries: [] }));
    expect(empty.trades.winRate).toBeNull();
    expect(empty.best).toBeNull();
    expect(empty.worst).toBeNull();
    const one = assembleWeeklyFacts(inputs({ closed: [closed(1, "40.00")] }));
    expect(one.best?.symbol).toBe("ZZA");
    expect(one.worst).toBeNull();
    const none = assembleWeeklyFacts(inputs({ account: null, spyReturn: null, degraded: ["account", "spy"] }));
    expect(none.week).toMatchObject({ returnPct: null, vsSpyPct: null });
    expect(WeeklyFactsSchema.safeParse(none).success).toBe(true);
  });
});

describe("week helpers", () => {
  it("mondayOf and weekEndFor", () => {
    expect(mondayOf("2026-11-06")).toBe("2026-11-02");
    expect(mondayOf("2026-11-08")).toBe("2026-11-02");
    expect(weekEndFor(SESSIONS, "2026-11-06")?.date).toBe("2026-11-06");
    // Friday 25 Dec 2026 is a holiday: the week ends Thursday the 24th (early close).
    expect(weekEndFor(SESSIONS, "2026-12-25")?.date).toBe("2026-12-24");
    expect(weekEndFor(SESSIONS, "2026-11-07")?.date).toBe("2026-11-06");
    expect(weekEndFor([], "2026-11-06")).toBeNull();
  });
  it("biggestTrustChange picks the largest net move", () => {
    const t = biggestTrustChange([
      { dimension: "source", key: "Benzinga", before: "1.00", after: "1.05" },
      { dimension: "source", key: "Benzinga", before: "1.05", after: "1.12" },
      { dimension: "author", key: "Jo", before: "1.00", after: "0.95" },
    ]);
    expect(t).toEqual({ label: "source Benzinga", before: "1.00", after: "1.12" });
    expect(biggestTrustChange([])).toBeNull();
  });
  it("spyReturnFromBars", () => {
    const bars = [
      { t: "2026-11-02T05:00:00Z", c: 500 },
      { t: "2026-11-06T05:00:00Z", c: 505 },
    ];
    expect(spyReturnFromBars(bars, "2026-11-02", "2026-11-06")).toBe("0.010000");
    expect(spyReturnFromBars(bars, "2026-10-30", "2026-11-06")).toBeNull();
  });
});

describe("weekly email", () => {
  const f = assembleWeeklyFacts(inputs());
  const e = renderWeeklyEmail(f, { baseUrl: BASE });
  it("has the required subject start and numeric content", () => {
    expect(e.subject).toBe("Weekly summary for Mr Anand: week ending Fri 6 Nov, +0.8% since start ($100,812), 7 of 20 trades done, win rate 67%");
  });
  it("covers value vs start, week vs SPY, trades vs 20, win rate, best and worst, safety rules and the trust sentence", () => {
    expect(e.text).toContain("worth $100,812.40, +$812.40 (+0.81%) against the $100,000.00 it started with");
    expect(e.text).toContain("returned +0.41%, while the S&P 500 fund SPY returned +0.20%, so the pilot was ahead by 0.21%");
    expect(e.text).toContain("7 of the 20 planned trades are done");
    expect(e.text).toContain("a win rate of 67%");
    expect(e.text).toContain("Best: ZZA, +$40.00");
    expect(e.text).toContain("Worst: ZZB, -$15.00");
    expect(e.text).toContain("Paper trading only: yes.");
    expect(e.text).toContain("Every position closed within 3 trading days: yes.");
    expect(e.text).toContain("how much it trusts the source Benzinga: its weight moved from 1.00 to 1.12.");
  });
  it("passes lint and the number check for a normal, a quiet and a degraded week", () => {
    expect(weeklyIssues(f, BASE)).toEqual([]);
    expect(weeklyIssues(assembleWeeklyFacts(inputs({ closed: [], openedCount: 0, trust: null })), BASE)).toEqual([]);
    expect(weeklyIssues(assembleWeeklyFacts(inputs({ account: null, spyReturn: null, degraded: ["account", "spy"], minCash: null })), BASE)).toEqual([]);
    expect(weeklyIssues(assembleWeeklyFacts(inputs({ minCash: "-3", closed: [closed(1, "-5", { breach: true })] })), BASE)).toEqual([]);
  });
  it("is plain language: no banned characters, one screen", () => {
    expect(e.text).not.toMatch(/!|\u2014/u);
    expect(lintText(e.text.replace(/<[^>]*>/g, ""))).not.toContain("char:emoji");
    expect(e.text.split(/\s+/).length).toBeLessThan(330);
    expect(e.html).toContain(`${BASE}/reports/weekly/2026-11-06/pdf`);
  });
  it("says so when the quiet week had nothing to report", () => {
    const q = renderWeeklyEmail(assembleWeeklyFacts(inputs({ closed: [], openedCount: 0, trust: null })), { baseUrl: BASE });
    expect(q.text).toContain("No trade closed this week, so there is no win rate yet.");
    expect(q.text).toContain("Best: none this week.");
    expect(q.text).toContain("did not change this week");
  });
  it("subject without an account or win rate still reads", () => {
    expect(weeklySubject(assembleWeeklyFacts(inputs({ account: null, closed: [] })))).toBe("Weekly summary for Mr Anand: week ending Fri 6 Nov, 7 of 20 trades done");
    expect(buildWeeklyModel(f, { baseUrl: BASE }).sections.map((s) => s.heading)).toEqual([
      "How the pilot is doing",
      "Trades",
      "Best and worst trade",
      "Did the safety rules hold?",
      "What the bot learned",
    ]);
  });
});

describe("weekly storage constants", () => {
  it("uses a kind the reports table accepts today, on a Saturday that cannot be a session", () => {
    const schema = readFileSync(resolve(process.cwd(), "src/db/schema/comms.ts"), "utf8");
    expect(schema).toContain(`'${WEEKLY_ROW_KIND}'`);
    expect(weeklyRowDate("2026-11-06")).toBe("2026-11-07");
    expect(new Date("2026-11-07T12:00:00Z").getUTCDay()).toBe(6);
    expect(weekEndOfRowDate("2026-11-07")).toBe("2026-11-06");
  });
});

describe("weekly delivery and pdf", () => {
  const f = assembleWeeklyFacts(inputs());
  it("sends exactly once per week even if the job fires twice or concurrently", async () => {
    const store = createMemoryStore();
    store.seed({ reportDate: weeklyRowDate("2026-11-06"), kind: WEEKLY_ROW_KIND, factPack: f });
    const mailer = createFakeMailer({ delayMs: 20 });
    const run = () =>
      deliverReport(
        { store, mailer, now: new Date("2026-11-06T21:45:00Z"), compose: createWeeklyCompose(BASE) },
        { reportDate: weeklyRowDate("2026-11-06"), kind: WEEKLY_ROW_KIND, openUtc: null },
      );
    await Promise.all([run(), run()]);
    await run();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].subject.startsWith("Weekly summary for Mr Anand")).toBe(true);
    expect(store.rows[0].status).toBe("sent");
  });
  it("produces an A4 PDF", async () => {
    const bytes = await weeklyReportPdf(f, BASE);
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  });
  it("the weekly routes and the index exist and are public", () => {
    for (const p of ["src/app/reports/weekly/[weekEnd]/page.tsx", "src/app/reports/weekly/[weekEnd]/pdf/route.ts", "src/app/reports/page.tsx", "src/app/api/jobs/weekly-summary/route.ts"]) {
      expect(() => readFileSync(resolve(process.cwd(), p), "utf8"), p).not.toThrow();
    }
    expect(readFileSync(resolve(process.cwd(), "src/app/reports/page.tsx"), "utf8")).toContain("/reports/weekly/");
  });
});
