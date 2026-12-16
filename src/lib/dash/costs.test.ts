import { describe, expect, it } from "vitest";
import type { DailyRec, UsageRec } from "./book";
import { computeCosts, costOnDay } from "./costs";
import { familyRealisedShare, familyShare, familyTradeLines } from "./family";
import { trade } from "./fixtures";

const NEWS_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NEWS_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const usage = (over: Partial<UsageRec>): UsageRec => ({ ts: new Date("2026-12-14T15:00:00Z"), callKind: "judge", model: "m", costUsd: "0.001", refType: "news_item", refId: NEWS_A, tokens: 100, ...over });
const daily = (over: Partial<DailyRec> = {}): DailyRec => ({ date: "2026-12-14", equityClose: null, dayPnl: null, tradesOpened: 2, tradesClosed: 0, llmCostUsd: null, infraCostEstUsd: "0.020000000", breaches: 0, ...over });

describe("computeCosts", () => {
  const trades = [
    trade({ id: "t1", symbol: "AAA", newsItemId: NEWS_A, status: "closed", realizedPnl: "10.00", realizedPnlPct: "0.02" }),
    trade({ id: "t2", symbol: "BBB", newsItemId: NEWS_B, status: "open" }),
  ];
  const use: UsageRec[] = [
    usage({ costUsd: "0.0010", refId: NEWS_A }),
    usage({ costUsd: "0.0030", refId: NEWS_B }),
    usage({ costUsd: "0.0020", refType: "news_item", refId: "unrelated-skipped-article" }),
    usage({ costUsd: "0.0040", callKind: "report", refType: null, refId: null }),
  ];
  const r = computeCosts(trades, use, [daily()]);

  it("attributes direct spend by news item and splits the day's other AI spend and infra equally", () => {
    const a = r.perTrade.find((t) => t.tradeId === "t1")!;
    const b = r.perTrade.find((t) => t.tradeId === "t2")!;
    expect(a.direct).toBe("0.0010");
    expect(b.direct).toBe("0.0030");
    // overhead = 0.0100 day total - 0.0040 direct = 0.0060, split across 2 trades
    expect(a.sharedLlm).toBe("0.0030");
    expect(a.infra).toBe("0.0100");
    expect(a.total).toBe("0.0140");
    expect(b.total).toBe("0.0160");
  });
  it("cost as % of P&L only for profitable completed trades", () => {
    expect(r.perTrade.find((t) => t.tradeId === "t1")!.costPctOfPnl).toBe("0.001400");
    expect(r.perTrade.find((t) => t.tradeId === "t2")!.costPctOfPnl).toBeNull();
    const loss = computeCosts([trade({ id: "x", newsItemId: NEWS_A, status: "closed", realizedPnl: "-5.00" })], [usage({})], [daily()]);
    expect(loss.perTrade[0].costPctOfPnl).toBeNull();
    expect(loss.costPctOfTotalPnl).toBeNull();
  });
  it("totals per day and week, cost per completed trade and unattributed spend", () => {
    expect(r.perDay).toHaveLength(1);
    expect(r.perDay[0]).toMatchObject({ key: "2026-12-14", llm: "0.0100", infra: "0.0200", total: "0.0300", tokens: 400, tradesOpened: 2 });
    expect(r.perWeek[0]).toMatchObject({ key: "2026-12-14", total: "0.0300" });
    expect(r.totalCost).toBe("0.0300");
    expect(r.completed).toBe(1);
    expect(r.costPerCompleted).toBe("0.0300");
    expect(r.costPctOfTotalPnl).toBe("0.003000");
    expect(r.unattributed).toBe("0.0060");
  });
  it("copes with no usage, no daily rows and no trades", () => {
    const e = computeCosts([], [], []);
    expect(e).toMatchObject({ perTrade: [], perDay: [], totalCost: "0.0000", costPerCompleted: null });
  });
  it("per-trade rows never carry the news item id", () => {
    expect(JSON.stringify(r.perTrade)).not.toContain(NEWS_A);
  });
  it("costOnDay sums one ET day", () => {
    expect(costOnDay(use, "2026-12-14")).toBe("0.0100");
    expect(costOnDay(use, "2026-12-15")).toBe("0.0000");
  });
});

describe("family share", () => {
  it("computes a 1/14 share, return and a reconciliation that matches the total to rounding", () => {
    const s = familyShare("100606.94", 1, 14);
    expect(s).toMatchObject({ numerator: 1, denominator: 14, startShare: "7142.86", navShare: "7186.21", pnlShare: "43.35", returnFraction: "0.006069", totalNav: "100606.94" });
    expect(s.sumOfShares).toBe("100606.94");
    expect(s.roundingDiff).toBe("0.00");
    const odd = familyShare("100000.01", 1, 14);
    expect(odd.roundingDiff).not.toBeNull();
    expect(Number(odd.roundingDiff)).toBeLessThanOrEqual(0.07);
  });
  it("is null-safe without an account and rejects a bad share", () => {
    expect(familyShare(null, 1, 14)).toMatchObject({ navShare: null, pnlShare: null, sumOfShares: null, startShare: "7142.86" });
    expect(familyShare("100000", 0, 0)).toMatchObject({ numerator: 1, denominator: 14 });
  });
  it("trade lines are plain words with the family's slice of each result", () => {
    const lines = familyTradeLines([trade({ id: "c", status: "closed", realizedPnl: "140.00", rationale: "Guidance was raised." }), trade({ id: "o", status: "open" }), trade({ id: "f", status: "failed_entry" })], 1, 14);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ state: "closed", shareOfPnl: "10.00" });
    expect(lines[0].words).toContain("Guidance was raised.");
    expect(lines[1]).toMatchObject({ state: "open", shareOfPnl: null });
    expect(familyRealisedShare([trade({ status: "closed", realizedPnl: "140.00" })], 1, 14)).toBe("10.00");
  });
});
