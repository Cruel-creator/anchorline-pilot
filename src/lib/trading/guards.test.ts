import { describe, expect, it } from "vitest";
import { buildFixtureSessions } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import { decideStreakAction, evaluateGuards, isStopOut, losingStreak, sessionsSince, type ClosedTradeLite, type GuardInput } from "./guards";

const sessions = buildFixtureSessions("2026-12-07", "2027-01-15").map(toSession);
const t = (o: Partial<ClosedTradeLite> = {}): ClosedTradeLite => ({
  id: Math.random().toString(36).slice(2),
  symbol: "AAA",
  source: "benzinga",
  catalyst: "guidance",
  exitReason: "stop",
  pnl: "-100",
  exitDate: "2026-12-14",
  exitAt: new Date("2026-12-14T19:00:00Z"),
  ...o,
});
const input = (o: Partial<GuardInput> = {}): GuardInput => ({
  symbol: "ZZZ",
  source: "benzinga",
  catalyst: "guidance",
  sector: "Technology",
  newsItemId: "n1",
  today: "2026-12-16",
  sessions,
  closed: [],
  tradedNewsItemIds: [],
  exposures: [],
  equity: "100000",
  newNotional: "5000",
  entriesThisTick: 0,
  prevCloseEquity: "100000",
  threeSessionsAgoEquity: "100000",
  spyChange: 0,
  vixyChange: 0,
  ...o,
});
const failing = (g: ReturnType<typeof evaluateGuards>) => g.filter((c) => !c.pass).map((c) => c.note ?? c.name);

describe("sessionsSince", () => {
  it("counts sessions strictly after the exit date up to today", () => {
    expect(sessionsSince(sessions, "2026-12-16", "2026-12-16")).toBe(0);
    expect(sessionsSince(sessions, "2026-12-14", "2026-12-16")).toBe(2);
    expect(sessionsSince(sessions, "2026-12-11", "2026-12-14")).toBe(1); // across a weekend
  });
});

describe("evaluateGuards", () => {
  it("passes a clean entry", () => {
    expect(failing(evaluateGuards(input()))).toEqual([]);
  });
  it("blocks a symbol for 3 sessions after a stop-out and frees it on the 3rd", () => {
    const c = [t({ symbol: "ZZZ", exitDate: "2026-12-14" })];
    expect(failing(evaluateGuards(input({ closed: c, today: "2026-12-16" })))).toEqual(["cooldown_after_stop"]);
    expect(failing(evaluateGuards(input({ closed: c, today: "2026-12-17" })))).toEqual([]);
  });
  it("uses 2 sessions after a news reversal and 1 after a win", () => {
    const rev = [t({ symbol: "ZZZ", exitReason: "news_reversal", exitDate: "2026-12-15" })];
    expect(failing(evaluateGuards(input({ closed: rev, today: "2026-12-16" })))).toEqual(["cooldown_after_reversal"]);
    expect(failing(evaluateGuards(input({ closed: rev, today: "2026-12-17" })))).toEqual([]);
    const win = [t({ symbol: "ZZZ", exitReason: "target", pnl: "50", exitDate: "2026-12-16" })];
    expect(failing(evaluateGuards(input({ closed: win, today: "2026-12-16" })))).toEqual(["cooldown_after_win"]);
    expect(failing(evaluateGuards(input({ closed: win, today: "2026-12-17" })))).toEqual([]);
  });
  it("never re-enters the same news event", () => {
    expect(failing(evaluateGuards(input({ tradedNewsItemIds: ["n1"] })))).toEqual(["same_news_event"]);
  });
  it("pauses a source x catalyst after 2 consecutive stop-outs for 2 sessions", () => {
    const c = [t({ symbol: "AAA", exitDate: "2026-12-15" }), t({ symbol: "BBB", exitDate: "2026-12-14" })];
    expect(failing(evaluateGuards(input({ closed: c, today: "2026-12-16" })))).toEqual(["source_paused"]);
    expect(failing(evaluateGuards(input({ closed: c, today: "2026-12-17" })))).toEqual([]);
    const mixed = [t({ symbol: "AAA", exitDate: "2026-12-15" }), t({ symbol: "BBB", exitReason: "target", pnl: "10" })];
    expect(failing(evaluateGuards(input({ closed: mixed, today: "2026-12-16" })))).toEqual([]);
  });
  it("caps a sector at 3 positions or 25% of equity", () => {
    const ex = (n: number, v = "1000") => Array.from({ length: n }, (_, k) => ({ symbol: `S${k}`, sector: "Technology", marketValue: v }));
    expect(failing(evaluateGuards(input({ exposures: ex(3) })))).toEqual(["sector_position_cap"]);
    expect(failing(evaluateGuards(input({ exposures: ex(2) })))).toEqual([]);
    expect(failing(evaluateGuards(input({ exposures: ex(2, "10000"), newNotional: "6000" })))).toEqual(["sector_equity_cap"]);
    expect(failing(evaluateGuards(input({ exposures: ex(3) })))).not.toContain("tick_entry_limit");
    const other = [{ symbol: "X", sector: "Energy", marketValue: "30000" }];
    expect(failing(evaluateGuards(input({ exposures: other })))).toEqual([]);
  });
  it("allows 2 new entries per tick", () => {
    expect(failing(evaluateGuards(input({ entriesThisTick: 1 })))).toEqual([]);
    expect(failing(evaluateGuards(input({ entriesThisTick: 2 })))).toEqual(["tick_entry_limit"]);
  });
  it("halts on -2% on the day and -4% over 3 sessions", () => {
    expect(failing(evaluateGuards(input({ equity: "97900" })))).toEqual(["daily_loss_halt"]);
    expect(failing(evaluateGuards(input({ equity: "98000", prevCloseEquity: "98500", threeSessionsAgoEquity: "102500" })))).toEqual(["rolling_loss_halt"]);
    expect(failing(evaluateGuards(input({ equity: "99000", prevCloseEquity: null, threeSessionsAgoEquity: null })))).toEqual([]);
  });
  it("pauses on SPY down more than 1.5% or VIXY up more than 8%", () => {
    expect(failing(evaluateGuards(input({ spyChange: -0.016 })))).toEqual(["regime_spy_drop"]);
    expect(failing(evaluateGuards(input({ vixyChange: 0.09 })))).toEqual(["regime_vixy_spike"]);
    expect(failing(evaluateGuards(input({ spyChange: -0.014, vixyChange: 0.079 })))).toEqual([]);
  });
  it("marks breakers transient and cooldowns final", () => {
    const g = evaluateGuards(input());
    const byName = Object.fromEntries(g.map((c) => [c.name, c.transient === true]));
    expect(byName.symbol_cooldown).toBe(false);
    expect(byName.same_event).toBe(false);
    expect(byName.source_cooldown).toBe(false);
    expect(byName.market_regime).toBe(true);
    expect(byName.daily_loss_halt).toBe(true);
  });
});

describe("losing streak", () => {
  it("counts consecutive stop-outs; a trailing loss counts, a trailing win does not", () => {
    expect(isStopOut(t({ exitReason: "trail", pnl: "-5" }))).toBe(true);
    expect(isStopOut(t({ exitReason: "trail", pnl: "5" }))).toBe(false);
    expect(losingStreak([t(), t(), t({ exitReason: "gap" }), t({ exitReason: "target", pnl: "9" })])).toBe(3);
    expect(losingStreak([t(), t({ exitReason: "time", pnl: "-3" }), t(), t()])).toBe(1);
  });
  it("bumps once on 3 stop-outs and resets after a later win", () => {
    const three = [t(), t(), t()];
    expect(decideStreakAction({ closedNewestFirst: three, bumpActive: false, bumpAt: null })).toBe("bump");
    expect(decideStreakAction({ closedNewestFirst: three, bumpActive: true, bumpAt: new Date("2026-12-14T22:00:00Z") })).toBeNull();
    const win = [t({ exitReason: "target", pnl: "40", exitAt: new Date("2026-12-15T19:00:00Z") }), ...three];
    expect(decideStreakAction({ closedNewestFirst: win, bumpActive: true, bumpAt: new Date("2026-12-14T22:00:00Z") })).toBe("reset");
    expect(decideStreakAction({ closedNewestFirst: win, bumpActive: false, bumpAt: null })).toBeNull();
    expect(decideStreakAction({ closedNewestFirst: [t(), t()], bumpActive: false, bumpAt: null })).toBeNull();
  });
});
