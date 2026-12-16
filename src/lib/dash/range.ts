import type { SeriesPoint } from "./metrics";

// Range chips for the hero chart: ?range=1w|1m|ytd|1y|all, filtered server-side. Pure.

export type RangeKey = "1w" | "1m" | "ytd" | "1y" | "all";
export const RANGES: ReadonlyArray<{ key: RangeKey; label: string; days: number | null }> = [
  { key: "1w", label: "1W", days: 7 },
  { key: "1m", label: "1M", days: 30 },
  { key: "ytd", label: "YTD", days: null },
  { key: "1y", label: "1Y", days: 365 },
  { key: "all", label: "All", days: null },
];

export function parseRange(sp: Record<string, string | string[] | undefined>): RangeKey {
  const v = Array.isArray(sp.range) ? sp.range[0] : sp.range;
  const k = typeof v === "string" ? v.trim().toLowerCase() : "";
  return RANGES.some((r) => r.key === k) ? (k as RangeKey) : "all";
}

function shift(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

/** Keeps points on or after (today - days). Always keeps at least the last two points so a line can be drawn. */
export function filterSeries(points: readonly SeriesPoint[], range: RangeKey, todayEt: string): SeriesPoint[] {
  if (range === "all") return [...points];
  const days = RANGES.find((r) => r.key === range)?.days ?? null;
  // Year to date starts on 1 January of the current ET year.
  const cutoff = range === "ytd" ? `${todayEt.slice(0, 4)}-01-01` : shift(todayEt, days ?? 0);
  const kept = points.filter((p) => p.date.replace("~start", "") >= cutoff);
  return kept.length >= 2 ? kept : points.slice(-2);
}
