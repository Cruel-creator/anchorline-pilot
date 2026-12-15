import { describe, expect, it } from "vitest";
import { computePnl, type PnlFill } from "./pnl";

const buy = (qty: string, price: string): PnlFill => ({ side: "buy", qty, price });
const sell = (qty: string, price: string): PnlFill => ({ side: "sell", qty, price });

describe("computePnl", () => {
  it("a single buy and sell: 10 at 50.10 then 10 at 51.00", () => {
    const p = computePnl([buy("10", "50.10"), sell("10", "51.00")]);
    expect(p).toMatchObject({
      avg_entry: "50.100000",
      avg_exit: "51.000000",
      bought_qty: "10",
      sold_qty: "10",
      cost: "501.000000",
      proceeds: "510.000000",
      realized_pnl: "9.000000",
      realized_pnl_pct: "0.017964",
    });
  });
  it("the percentage is a fraction, not a percent", () => {
    const p = computePnl([buy("100", "10"), sell("100", "10.123")]);
    expect(p.realized_pnl_pct).toBe("0.012300");
  });
  it("several partial fills at different prices use the weighted average on both sides", () => {
    const p = computePnl([buy("4", "50.00"), buy("6", "50.50"), sell("3", "52.00"), sell("7", "51.00")]);
    expect(p.avg_entry).toBe("50.300000");
    expect(p.avg_exit).toBe("51.300000");
    expect(p.realized_pnl).toBe("10.000000");
    expect(p.realized_pnl_pct).toBe("0.019881");
  });
  it("a loss is negative", () => {
    const p = computePnl([buy("10", "50.00"), sell("10", "48.50")]);
    expect(p.realized_pnl).toBe("-15.000000");
    expect(p.realized_pnl_pct).toBe("-0.030000");
  });
  it("zero cost gives a null percentage", () => {
    const p = computePnl([buy("10", "0"), sell("10", "1")]);
    expect(p.realized_pnl).toBe("10.000000");
    expect(p.realized_pnl_pct).toBeNull();
  });
  it("rounds half up at the sixth decimal", () => {
    const up = computePnl([buy("1", "10"), sell("1", "10.0000005")]);
    expect(up.realized_pnl).toBe("0.000001");
    const down = computePnl([buy("1", "10"), sell("1", "10.0000004")]);
    expect(down.realized_pnl).toBe("0.000000");
    const neg = computePnl([buy("1", "10"), sell("1", "9.9999995")]);
    expect(neg.realized_pnl).toBe("-0.000001");
  });
  it("sold qty below bought qty uses the average cost of the sold shares only", () => {
    const p = computePnl([buy("10", "50.00"), sell("4", "55.00")]);
    expect(p.cost).toBe("200.000000");
    expect(p.realized_pnl).toBe("20.000000");
    expect(p.realized_pnl_pct).toBe("0.100000");
  });
  it("buys only: entry average, no exit, no realised P&L", () => {
    const p = computePnl([buy("10", "50.10")]);
    expect(p).toMatchObject({ avg_entry: "50.100000", avg_exit: null, realized_pnl: null, realized_pnl_pct: null, sold_qty: "0" });
  });
  it("no fills at all", () => {
    expect(computePnl([])).toMatchObject({ avg_entry: null, avg_exit: null, realized_pnl: null, bought_qty: "0" });
  });
  it("exact decimal maths: 0.1 + 0.2 style sums do not drift", () => {
    const p = computePnl([buy("3", "0.1"), buy("3", "0.2"), sell("6", "0.3")]);
    expect(p.avg_entry).toBe("0.150000");
    expect(p.realized_pnl).toBe("0.900000");
  });
  it("rejects an invalid fill instead of producing a number", () => {
    expect(() => computePnl([buy("10", "NaN")])).toThrow("PNL");
    expect(() => computePnl([buy("0", "10")])).toThrow("PNL");
    expect(() => computePnl([buy("-1", "10")])).toThrow("PNL");
  });
});
