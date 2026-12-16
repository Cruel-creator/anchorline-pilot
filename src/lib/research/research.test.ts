import { describe, expect, it } from "vitest";
import { atr, maxDrawdown, priceStats, realizedVol, type DailyBar } from "./indicators";
import { scoreQuality } from "./quality";
import { reactionFor, summariseReactions } from "./reactions";
import { deriveFlags, quarterly, summariseCompanyFacts } from "./secFacts";
import { FALLBACK_SECTOR, sectorOf } from "./sectors";

const bars = (n: number, f: (i: number) => number): DailyBar[] =>
  Array.from({ length: n }, (_, i) => {
    const c = f(i);
    const d = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    return { date: d, open: c, high: c + 1, low: c - 1, close: c, volume: 1_000_000 };
  });

describe("indicators", () => {
  it("ATR of a constant 2-wide range is 2", () => {
    expect(atr(bars(30, () => 100))).toBeCloseTo(2, 6);
  });
  it("needs 15 bars", () => {
    expect(atr(bars(14, () => 100))).toBeNull();
    expect(priceStats(bars(14, () => 100), 100)).toBeNull();
  });
  it("realised vol is zero for a flat series and drawdown measures peak to trough", () => {
    expect(realizedVol(bars(30, () => 100), 20)).toBe(0);
    const b = bars(10, (i) => [100, 120, 90, 95, 100, 100, 100, 100, 100, 100][i]);
    expect(maxDrawdown(b, 60)).toBeCloseTo(0.25, 6);
  });
  it("priceStats reports 52 week distances and dollar volume", () => {
    const s = priceStats(bars(40, (i) => 100 + i), 140)!;
    expect(s.high52w).toBe(140);
    expect(s.distHigh52w).toBeCloseTo(0, 6);
    expect(s.avgDollarVolume20).toBeGreaterThan(1e8);
    expect(s.atrPct).toBeGreaterThan(0);
  });
});

describe("reactions", () => {
  const b = bars(10, (i) => 100 + i);
  it("measures day 1 and day 3 from the close before the news session", () => {
    const r = reactionFor(b, { newsDate: b[2].date, afterClose: false })!;
    expect(r.d1).toBeCloseTo(102 / 101 - 1, 9);
    expect(r.d3).toBeCloseTo(104 / 101 - 1, 9);
    const post = reactionFor(b, { newsDate: b[2].date, afterClose: true })!;
    expect(post.d1).toBeCloseTo(103 / 102 - 1, 9);
  });
  it("ignores events without three later sessions and summarises the rest", () => {
    expect(reactionFor(b, { newsDate: b[8].date, afterClose: false })).toBeNull();
    const s = summariseReactions(b, [
      { newsDate: b[2].date, afterClose: false },
      { newsDate: b[3].date, afterClose: false },
      { newsDate: b[9].date, afterClose: false },
    ]);
    expect(s.n).toBe(2);
    expect(s.winsD3).toBe(2);
    expect(s.text).toMatch(/^won 2 of 2 after 3 sessions, average \+/);
    expect(summariseReactions(b, []).n).toBe(0);
  });
});

describe("secFacts", () => {
  const f = (start: string, end: string, val: number, filed = "2026-05-01") => ({ start, end, val, filed });
  it("builds quarters from direct 3-month facts and year-to-date differences", () => {
    const q = quarterly([
      f("2026-01-01", "2026-03-31", 10),
      f("2026-01-01", "2026-06-30", 25),
      f("2026-01-01", "2026-09-30", 45),
    ]);
    expect(q).toEqual([
      { end: "2026-03-31", value: 10 },
      { end: "2026-06-30", value: 15 },
      { end: "2026-09-30", value: 20 },
    ]);
  });
  it("derives the five flags from a synthetic filing", () => {
    const q = (vals: number[]) =>
      vals.map((v, i) => ({ end: `2025-${String(3 + i * 3).padStart(2, "0")}-28`, value: v }));
    const r = deriveFlags({
      revenue: q([100, 95, 90, 80, 70]),
      netIncome: q([-1, -2, -3, 4]),
      opCashFlow: q([-10, -10, -10, -10]),
      cash: 30,
      debt: 70,
      assets: 100,
      shares: 110,
      sharesYearAgo: 100,
    });
    expect(r.flags).toEqual({ unprofitable: true, revenue_declining: true, high_leverage: true, cash_runway_lt_4q: true, recent_dilution: true });
    expect(r.lossQuarters).toBe(3);
    expect(r.missing).toEqual([]);
  });
  it("marks missing data instead of guessing", () => {
    const s = summariseCompanyFacts("1", { facts: {} });
    expect(s.missing.length).toBe(5);
    expect(Object.values(s.flags).every((x) => x === false)).toBe(true);
  });
});

describe("quality", () => {
  it("is 1.0 for a clean company and shrinks with each flag, with plain-English reasons", () => {
    const clean = scoreQuality({ price: null, reactions: null, financials: null });
    expect(clean.score).toBe(1);
    expect(clean.multiplier).toBe(1);
    expect(clean.notes.length).toBe(2);
    const weak = scoreQuality({
      price: null,
      reactions: null,
      financials: {
        quartersSeen: 4,
        lossQuarters: 3,
        flags: { unprofitable: true, revenue_declining: true, high_leverage: false, cash_runway_lt_4q: true, recent_dilution: false },
      },
    });
    expect(weak.score).toBeCloseTo(0.5, 6);
    expect(weak.multiplier).toBeCloseTo(0.75, 6);
    expect(weak.reasons[0]).toBe("Smaller size: company lost money in 3 of the last 4 quarters");
  });
  it("never leaves the 0.5..1 multiplier band", () => {
    const worst = scoreQuality({
      price: { price: 10, bars: 100, atr14: 2, atrPct: 0.2, vol20: 1, vol60: 1, high52w: 20, low52w: 5, distHigh52w: -0.5, distLow52w: 1, maxDrawdown60: 0.5, avgDollarVolume20: 1000 },
      reactions: { n: 5, winsD1: 0, winsD3: 0, avgD1: -0.01, avgD3: -0.02, text: "" },
      financials: { quartersSeen: 4, lossQuarters: 4, flags: { unprofitable: true, revenue_declining: true, high_leverage: true, cash_runway_lt_4q: true, recent_dilution: true } },
    });
    expect(worst.score).toBeGreaterThanOrEqual(0);
    expect(worst.multiplier).toBeGreaterThanOrEqual(0.5);
    expect(worst.multiplier).toBeLessThanOrEqual(1);
  });
});

describe("sectors", () => {
  it("maps known tickers and falls back to Other", () => {
    expect(sectorOf("nvda")).toBe("Technology");
    expect(sectorOf("ZZTEST")).toBe(FALLBACK_SECTOR);
  });
});
