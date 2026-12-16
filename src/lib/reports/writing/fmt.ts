import Decimal from "decimal.js";
import { formatSessionDate } from "@/lib/public/format";

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const group = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** "$100,413" (whole dollars, half up). */
export function usd0(v: string): string {
  const d = new D(v);
  const s = d.abs().toFixed(0);
  return `${d.isNegative() && s !== "0" ? "-" : ""}$${group(s)}`;
}

/** "+0.4%" from a fraction string. */
export function pct1(fraction: string): string {
  const p = new D(fraction).times(100).toDecimalPlaces(1);
  return `${p.isNegative() ? "-" : p.isZero() ? "" : "+"}${p.abs().toFixed(1)}%`;
}

/** "Wed 16 Dec" from YYYY-MM-DD. */
export function shortDate(date: string): string {
  return formatSessionDate(date).replace(/\s+\d{4}$/, "");
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
