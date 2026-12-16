import { describe, expect, it } from "vitest";
import { recentActivity } from "./activity";
import type { TradeRec } from "./book";

const t = (o: Partial<TradeRec>): TradeRec =>
  ({ id: "i", symbol: "AAA", status: "open", entryAt: null, exitAt: null, realizedPnlPct: null, ...o }) as unknown as TradeRec;

describe("recentActivity", () => {
  it("lists buys and sells newest first and caps the count", () => {
    const rows = [
      t({ id: "1", symbol: "EIGQ", entryAt: new Date("2026-12-14T15:00:00Z") }),
      t({ id: "2", symbol: "PANW", status: "closed", entryAt: new Date("2026-12-11T15:00:00Z"), exitAt: new Date("2026-12-15T15:00:00Z"), realizedPnlPct: "0.021" }),
    ];
    const ev = recentActivity(rows, 5);
    expect(ev.map((e) => e.text)).toEqual(["Sold PANW +2.10%", "Bought EIGQ", "Bought PANW"]);
    expect(recentActivity(rows, 2)).toHaveLength(2);
  });
  it("is empty with no trades", () => {
    expect(recentActivity([])).toEqual([]);
  });
});
