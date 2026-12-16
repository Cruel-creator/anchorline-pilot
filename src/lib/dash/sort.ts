import { blotterHref, type BlotterQuery } from "./blotter";
import { dec } from "./num";

// Server-side sort for the desk blotters: ?sort=symbol|pnl_pct|pnl|day|stop and ?dir=asc|desc. Default P&L, descending.

export type SortKey = "symbol" | "pnl_pct" | "pnl" | "day" | "stop";
export interface SortSpec {
  key: SortKey;
  dir: "asc" | "desc";
}
export const DEFAULT_SORT: SortSpec = { key: "pnl", dir: "desc" };
const KEYS: readonly SortKey[] = ["symbol", "pnl_pct", "pnl", "day", "stop"];

function one(v: string | string[] | undefined): string {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" ? x.trim().toLowerCase() : "";
}

export function parseSort(sp: Record<string, string | string[] | undefined>): SortSpec {
  const k = one(sp.sort);
  const key = (KEYS as readonly string[]).includes(k) ? (k as SortKey) : DEFAULT_SORT.key;
  const d = one(sp.dir);
  const natural: SortSpec["dir"] = key === "symbol" ? "asc" : "desc";
  return { key, dir: d === "asc" || d === "desc" ? d : key === DEFAULT_SORT.key ? DEFAULT_SORT.dir : natural };
}

/** Link for a column header: choosing the active column flips direction, a new column starts at its natural direction. */
export function sortHref(base: string, q: BlotterQuery, cur: SortSpec, key: SortKey): string {
  const dir: SortSpec["dir"] = cur.key === key ? (cur.dir === "asc" ? "desc" : "asc") : key === "symbol" ? "asc" : "desc";
  const href = blotterHref(base, q, {});
  return `${href}${href.includes("?") ? "&" : "?"}sort=${key}&dir=${dir}`;
}

export interface Sortable {
  symbol: string;
  pnl: string | null;
  pnlPct: string | null;
  dayK: number | null;
  /** Fraction of the last price down to the stop. */
  stopDist: number | null;
}

function value(r: Sortable, key: SortKey): number | null {
  if (key === "pnl") return dec(r.pnl)?.toNumber() ?? null;
  if (key === "pnl_pct") return dec(r.pnlPct)?.toNumber() ?? null;
  if (key === "day") return r.dayK;
  if (key === "stop") return r.stopDist;
  return null;
}

/** Stable sort; rows without a value always go last. */
export function sortRows<T>(rows: readonly T[], pick: (r: T) => Sortable, s: SortSpec): T[] {
  const mul = s.dir === "asc" ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, k: pick(r) }))
    .sort((a, b) => {
      if (s.key === "symbol") return mul * a.k.symbol.localeCompare(b.k.symbol) || a.i - b.i;
      const x = value(a.k, s.key);
      const y = value(b.k, s.key);
      if (x === null && y === null) return a.i - b.i;
      if (x === null) return 1;
      if (y === null) return -1;
      return mul * (x - y) || a.i - b.i;
    })
    .map((o) => o.r);
}

/** Fraction of the last price down to the stop, null when either is unknown or not a number. */
export function stopDistance(last: string | null | undefined, stop: string | null | undefined): number | null {
  const l = dec(last);
  const s = dec(stop);
  if (!l || !s || l.lte(0)) return null;
  return l.minus(s).div(l).toNumber();
}
