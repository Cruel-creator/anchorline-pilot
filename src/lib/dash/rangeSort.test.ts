import { describe, expect, it } from "vitest";
import { filterSeries, parseRange } from "./range";
import { parseSort, sortHref, sortRows, type Sortable } from "./sort";

const pts = (...d: string[]) => d.map((date, i) => ({ date, value: 100000 + i }));

describe("range", () => {
  it("parses with an All default", () => {
    expect(parseRange({})).toBe("all");
    expect(parseRange({ range: "1W" })).toBe("1w");
    expect(parseRange({ range: "zzz" })).toBe("all");
  });
  it("filters by days and keeps two points minimum", () => {
    const s = pts("2026-11-01~start", "2026-11-02", "2026-12-10", "2026-12-15");
    expect(filterSeries(s, "all", "2026-12-16")).toHaveLength(4);
    expect(filterSeries(s, "1w", "2026-12-16").map((p) => p.date)).toEqual(["2026-12-10", "2026-12-15"]);
    expect(filterSeries(s, "1m", "2026-12-16")).toHaveLength(2);
    expect(filterSeries(pts("2026-12-01~start", "2026-12-02"), "1w", "2026-12-30")).toHaveLength(2);
  });
});

describe("sort", () => {
  const row = (symbol: string, pnl: string | null, dayK: number | null): Sortable => ({ symbol, pnl, pnlPct: pnl, dayK, stopDist: null });
  const rows = [row("B", "5", 1), row("A", "-2", 3), row("C", null, 2), row("D", "9", null)];
  it("defaults to pnl desc, nulls last", () => {
    expect(parseSort({})).toEqual({ key: "pnl", dir: "desc" });
    expect(sortRows(rows, (r) => r, parseSort({})).map((r) => r.symbol)).toEqual(["D", "B", "A", "C"]);
  });
  it("sorts by symbol and day, rejects junk", () => {
    expect(sortRows(rows, (r) => r, parseSort({ sort: "symbol" })).map((r) => r.symbol)).toEqual(["A", "B", "C", "D"]);
    expect(sortRows(rows, (r) => r, parseSort({ sort: "day", dir: "asc" })).map((r) => r.symbol)).toEqual(["B", "C", "A", "D"]);
    expect(parseSort({ sort: "drop table" })).toEqual({ key: "pnl", dir: "desc" });
  });
  it("header links flip direction and keep filters", () => {
    const q = { status: "open" as const, catalyst: null, source: null };
    expect(sortHref("/karthik", q, { key: "pnl", dir: "desc" }, "pnl")).toBe("/karthik?status=open&sort=pnl&dir=asc");
    expect(sortHref("/karthik", { status: "all", catalyst: null, source: null }, { key: "pnl", dir: "desc" }, "symbol")).toBe("/karthik?sort=symbol&dir=asc");
  });
});

describe("range ytd and 1y", () => {
  const s = pts("2025-11-01~start", "2025-12-30", "2026-01-02", "2026-06-01", "2026-12-15");
  it("parses the new keys", () => {
    expect(parseRange({ range: "YTD" })).toBe("ytd");
    expect(parseRange({ range: "1y" })).toBe("1y");
  });
  it("ytd starts on 1 January of the current ET year", () => {
    expect(filterSeries(s, "ytd", "2026-12-16").map((p) => p.date)).toEqual(["2026-01-02", "2026-06-01", "2026-12-15"]);
  });
  it("1y keeps the last 365 days", () => {
    expect(filterSeries(s, "1y", "2026-12-16").map((p) => p.date)).toEqual(["2025-12-30", "2026-01-02", "2026-06-01", "2026-12-15"]);
  });
});
