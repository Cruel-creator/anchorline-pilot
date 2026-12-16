import { describe, expect, it } from "vitest";
import { createCachedAccountReader } from "@/lib/public/accountCache";
import type { AccountReader } from "@/lib/public/account";
import { computeScoreboard, type ScoreboardInput } from "@/lib/public/scoreboard";
import { fixedClock } from "@/lib/clock";
import { exitsTimeline } from "./exits";
import { account, SESSIONS, trade } from "./fixtures";
import { catalystStats, equitySeries, openRisk, pnlSince, positionViews, returnsVsStart, scoreInputsFromTrades, sectorExposure, weekStart, winStats } from "./metrics";
import { botDoingNow, nextResearchTick, ownerStatusSentence } from "./owner";
import { assembleCore, addDays } from "./core";

const TODAY = "2026-12-16";

function board(over: Partial<ScoreboardInput> = {}) {
  return computeScoreboard({ account: account(), openTrades: [], closedBreachCount: 0, tradesMissingLink: 0, completedCount: 0, sessions: SESSIONS, todayEt: TODAY, ...over });
}
const row = (b: ReturnType<typeof board>, k: string) => b.rows.find((r) => r.key === k)!;

describe("computeScoreboard", () => {
  it("passes a 9.9% position and fails 10.01%; exactly 10% passes", () => {
    const at = (mv: string) => row(board({ account: account({ positions: [{ symbol: "A", qty: "1", marketValue: mv }] }) }), "position_cap");
    expect(at("9900")).toMatchObject({ status: "pass", value: "9.90%", limit: "10%" });
    expect(at("10000").status).toBe("pass");
    expect(at("10000.01").status).toBe("fail");
  });
  it("is unknown, never pass, when account data is missing or equity is zero", () => {
    expect(row(board({ account: null }), "position_cap").status).toBe("unknown");
    expect(row(board({ account: null }), "cash").status).toBe("unknown");
    expect(row(board({ account: account({ equity: "0" }) }), "position_cap").status).toBe("unknown");
    expect(row(board({ account: account({ equity: "abc" }) }), "position_cap").status).toBe("unknown");
    expect(board({ account: null }).overall).toBe("unknown");
  });
  it("cash: zero passes, negative fails", () => {
    expect(row(board({ account: account({ cash: "0" }) }), "cash").status).toBe("pass");
    expect(row(board({ account: account({ cash: "-0.01" }) }), "cash").status).toBe("fail");
  });
  it("hold age: day 3 passes, day 4 fails, breach fails, calendar missing is unknown", () => {
    const open = (entryDate: string, extra = {}) => ({ entryDate, exitByDate: null, breach: false, ...extra });
    expect(row(board({ openTrades: [open("2026-12-14")] }), "hold_age")).toMatchObject({ status: "pass", value: "Day 3 of 3" });
    expect(row(board({ openTrades: [open("2026-12-11")] }), "hold_age").status).toBe("fail");
    expect(row(board({ openTrades: [open("2026-12-16", { breach: true })] }), "hold_age").status).toBe("fail");
    expect(row(board({ openTrades: [open("2026-12-15", { exitByDate: "2026-12-15" })] }), "hold_age").status).toBe("fail");
    expect(row(board({ openTrades: [open("2026-12-15")], sessions: null }), "hold_age").status).toBe("unknown");
    expect(row(board({ closedBreachCount: 2 }), "hold_age").detail).toContain("2 closed trades");
  });
  it("missing links and completed progress", () => {
    expect(row(board({ tradesMissingLink: 1 }), "missing_links")).toMatchObject({ status: "fail", value: "1" });
    expect(row(board({ completedCount: 19 }), "completed")).toMatchObject({ status: "progress", value: "19 of 20" });
    expect(row(board({ completedCount: 25 }), "completed")).toMatchObject({ status: "pass", value: "25 of 20" });
  });
  it("orders rows and rolls up overall", () => {
    const b = board({ tradesMissingLink: 1, account: null });
    expect(b.rows.map((r) => r.key)).toEqual(["position_cap", "cash", "hold_age", "missing_links", "completed"]);
    expect(b.overall).toBe("fail");
    expect(board().overall).toBe("pass");
  });
});

describe("createCachedAccountReader", () => {
  const snap = (e: string) => ({ equity: e, cash: "1", positions: [], asOf: new Date(0) });
  it("serves from cache for 60s, refetches after, shares in-flight, and serves stale on error", async () => {
    let now = 1_000_000;
    let calls = 0;
    let fail = false;
    const inner: AccountReader = {
      async getAccountSnapshot() {
        calls += 1;
        if (fail) throw new Error("boom");
        return snap(String(calls));
      },
    };
    const clock = { now: () => new Date(now) };
    const r = createCachedAccountReader(inner, { clock });
    const [a, b, c] = await Promise.all([r.getAccountSnapshot(), r.getAccountSnapshot(), r.getAccountSnapshot()]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
    expect(c.equity).toBe("1");
    now += 30_000;
    await r.getAccountSnapshot();
    expect(calls).toBe(1);
    now += 40_000;
    fail = true;
    expect((await r.getAccountSnapshot()).equity).toBe("1");
    expect(calls).toBe(2);
    now += 901_000;
    await expect(r.getAccountSnapshot()).rejects.toThrow("boom");
  });
  it("never caches an error as a value", async () => {
    const r = createCachedAccountReader(
      {
        async getAccountSnapshot() {
          throw new Error("x");
        },
      },
      { clock: fixedClock("2026-12-16T00:00:00Z") },
    );
    await expect(r.getAccountSnapshot()).rejects.toThrow();
  });
});

describe("positions and open risk", () => {
  const open = [trade()];
  it("computes last, P&L, % of equity, bar position, risk to stop and day k", () => {
    const [p] = positionViews(open, account(), SESSIONS, TODAY);
    expect(p).toMatchObject({ symbol: "ZZTEST", last: "52.00", pnl: "20.00", dayK: 3, dayN: 3, riskToStop: "50.00", overdue: false });
    expect(p.pctOfEquity).toBe("0.005200");
    expect(p.barPos).toBeCloseTo((52 - 47) / (56 - 47), 5);
  });
  it("shows dashes (null) when stop or account is absent and counts coverage", () => {
    const pv = positionViews([trade(), trade({ id: "x", stop: null, symbol: "AAA" })], account(), SESSIONS, TODAY);
    expect(pv[1].riskToStop).toBeNull();
    expect(pv[1].barPos).toBeNull();
    const r = openRisk(pv, "100000");
    expect(r).toMatchObject({ usd: "50.00", pctNav: "0.000500", covered: 1, total: 2 });
    const none = positionViews(open, null, SESSIONS, TODAY)[0];
    expect(none.last).toBeNull();
    expect(openRisk([none], null).usd).toBeNull();
  });
  it("flags overdue past the deadline", () => {
    const [p] = positionViews([trade({ exitByDate: "2026-12-15" })], account(), SESSIONS, TODAY);
    expect(p.overdue).toBe(true);
  });
  it("sector exposure as share of equity", () => {
    const pv = positionViews(open, account(), SESSIONS, TODAY);
    expect(sectorExposure(pv, "100000")).toEqual([{ sector: "Technology", usd: "520.00", pct: 0.0052 }]);
  });
});

describe("returns, series and periods", () => {
  it("returns vs the 100k start", () => {
    expect(returnsVsStart("101800")).toEqual({ nav: "101800.00", pnlVsStart: "1800.00", returnFraction: "0.018000" });
    expect(returnsVsStart(null).nav).toBeNull();
  });
  it("equity series starts at the start value and the live point replaces a same-day close", () => {
    const s = equitySeries([{ date: "2026-12-15", equity: "100500" }, { date: TODAY, equity: "1" }], "101000", TODAY);
    expect(s.map((p) => p.value)).toEqual([100000, 100500, 101000]);
  });
  it("day and week P&L against the previous close", () => {
    const h = [
      { date: "2026-12-11", equity: "100200" },
      { date: "2026-12-15", equity: "100500" },
    ];
    expect(pnlSince(h, "101000", TODAY)).toBe("500.00");
    expect(pnlSince(h, "101000", weekStart(TODAY))).toBe("800.00");
    expect(pnlSince([], "101000", TODAY)).toBe("1000.00");
    expect(pnlSince(h, null, TODAY)).toBeNull();
    expect(weekStart(TODAY)).toBe("2026-12-14");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("win stats and catalysts", () => {
  const closed = [
    trade({ id: "a", status: "closed", realizedPnl: "30.00", realizedPnlPct: "0.06", catalyst: "guidance" }),
    trade({ id: "b", status: "closed", realizedPnl: "-10.00", realizedPnlPct: "-0.02", catalyst: "guidance" }),
    trade({ id: "c", status: "closed", realizedPnl: "5.00", realizedPnlPct: "0.01", catalyst: "m&a" }),
    trade({ id: "d", status: "open" }),
  ];
  it("counts only completed trades", () => {
    const w = winStats(closed);
    expect(w).toMatchObject({ n: 3, wins: 2, totalPnl: "25.00" });
    expect(w.best?.id).toBe("a");
    expect(w.worst?.id).toBe("b");
  });
  it("win rate and average by catalyst, most trades first", () => {
    const c = catalystStats(closed);
    expect(c[0]).toMatchObject({ catalyst: "guidance", n: 2, winRate: 0.5, avgPnlPct: "0.020000" });
    expect(c[1].catalyst).toBe("m&a");
  });
  it("score inputs: missing links, completed and open entry dates", () => {
    const i = scoreInputsFromTrades([trade({ url: null }), trade({ id: "z", url: "javascript:alert(1)" }), ...closed.slice(0, 1)]);
    expect(i.tradesMissingLink).toBe(2);
    expect(i.completedCount).toBe(1);
    expect(i.openTrades[0].entryDate).toBe("2026-12-14");
  });
});

describe("exits timeline", () => {
  it("groups by the next three sessions and puts overdue first", () => {
    const pv = positionViews(
      [
        trade({ id: "1", symbol: "AAA", plannedExitDate: "2026-12-16" }),
        trade({ id: "2", symbol: "BBB", plannedExitDate: "2026-12-18" }),
        trade({ id: "3", symbol: "OLD", exitByDate: "2026-12-14", plannedExitDate: "2026-12-14" }),
        trade({ id: "4", symbol: "FAR", plannedExitDate: "2027-01-20", exitByDate: "2027-01-22" }),
      ],
      account(),
      SESSIONS,
      TODAY,
    );
    const t = exitsTimeline(pv, SESSIONS, TODAY);
    expect(t.columns.map((c) => c.date)).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
    expect(t.columns[0].chips.map((c) => c.symbol)).toEqual(["AAA"]);
    expect(t.columns[2].chips.map((c) => c.symbol)).toEqual(["BBB"]);
    expect(t.overdue.map((c) => c.symbol)).toEqual(["OLD"]);
    expect(t.later.map((c) => c.symbol)).toEqual(["FAR"]);
  });
  it("copes with no calendar", () => {
    const pv = positionViews([trade()], account(), null, TODAY);
    expect(exitsTimeline(pv, null, TODAY).columns).toEqual([]);
  });
});

describe("owner sentences", () => {
  const b = board();
  it("builds the five-second sentence", () => {
    expect(ownerStatusSentence({ weekPnl: "1800", navNow: "101800", openCount: 4, scoreboard: b, accountOk: true })).toBe(
      "Portfolio up 1.8% this week. 4 positions open. All safety rules green.",
    );
    expect(ownerStatusSentence({ weekPnl: null, navNow: null, openCount: 1, scoreboard: board({ account: null }), accountOk: false })).toBe(
      "Account figures are unavailable right now. 1 position open. Some safety checks could not be verified.",
    );
    expect(ownerStatusSentence({ weekPnl: "-50", navNow: "99950", openCount: 0, scoreboard: board({ tradesMissingLink: 1 }), accountOk: true })).toContain("down 0.1%");
  });
  it("next research tick skips weekends and night hours", () => {
    // Fri 2026-12-18 20:10 ET is after the last tick; next is Mon 04:00 ET = 09:00Z.
    expect(nextResearchTick(new Date("2026-12-19T01:10:00Z")).toISOString()).toBe("2026-12-21T09:00:00.000Z");
    expect(nextResearchTick(new Date("2026-12-16T15:01:00Z")).toISOString()).toBe("2026-12-16T15:15:00.000Z");
    expect(botDoingNow({ articlesToday: 63, now: new Date("2026-12-16T19:46:00Z"), marketOpen: true })).toBe("Watching 63 news items today; next check 15:00 ET. Market is open.");
  });
});

describe("assembleCore", () => {
  it("derives positions, board and returns, and tolerates a missing account", () => {
    const c = assembleCore({ now: new Date("2026-12-16T15:30:00Z"), account: account(), trades: [trade()], sessions: SESSIONS, daily: [], history: [] });
    expect(c.todayEt).toBe(TODAY);
    expect(c.positions).toHaveLength(1);
    expect(c.board.overall).toBe("pass");
    expect(c.returns.nav).toBe("100000.00");
    const d = assembleCore({ now: new Date("2026-12-16T15:30:00Z"), account: null, trades: [trade()], sessions: SESSIONS, daily: [], history: [] });
    expect(d.board.overall).toBe("unknown");
    expect(d.returns.nav).toBeNull();
    expect(d.asOf.toISOString()).toBe("2026-12-16T15:30:00.000Z");
  });
});
