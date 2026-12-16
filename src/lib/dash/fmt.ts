import { TZDate } from "@date-fns/tz";
import Decimal from "decimal.js";
import { dec } from "@/lib/dash/num";
import { etDateOf, formatEtIst } from "@/lib/public/format";

export { etDateOf, formatEtIst };

const HM = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

/** "Updated 2 min ago" style age, coarse on purpose. */
export function agoText(from: Date, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - from.getTime()) / 1000));
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** Freshness stamp: "Updated 2 min ago · 14:32 ET / 01:02 IST". */
export function freshnessStamp(asOf: Date, now: Date): string {
  return `Updated ${agoText(asOf, now)} · ${HM(asOf, "America/New_York")} ET / ${HM(asOf, "Asia/Kolkata")} IST`;
}

/** "Wed 16 Dec, 14:32 ET" for one instant. */
export function shortEt(d: Date): string {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short" }).format(d);
  return `${day.replace(/,/g, "")}, ${HM(d, "America/New_York")} ET`;
}

/** "Wed 16 Dec" from a YYYY-MM-DD session date. */
export function shortDate(date: string): string {
  const [y, m, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })
    .format(new Date(Date.UTC(y, m - 1, day)))
    .replace(/,/g, "");
}

/** Whole dollars with thousands separators, for big KPI numbers (Decimal rounding, never float maths). */
export function usd0(v: string | number): string {
  const d = dec(v);
  if (!d) return "—";
  const r = d.abs().toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0);
  const grouped = r.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${d.isNegative() && r !== "0" ? "-" : ""}$${grouped}`;
}

/** Truncates to max characters with an ellipsis. */
export function clip(text: string | null | undefined, max: number): string {
  const t = (text ?? "").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** The instant an ET calendar date starts (00:00 America/New_York), correct across DST. */
export function etDayStart(dateEt: string): Date {
  const [y, m, d] = dateEt.split("-").map(Number);
  return new Date(new TZDate(y, m - 1, d, 0, 0, 0, "America/New_York").getTime());
}

/** Small dollar amounts with four decimals ("$0.0123"), for AI cost figures. */
export function usd4(v: string | number | null | undefined): string {
  const d = dec(v);
  return d ? `${d.isNegative() ? "-" : ""}$${d.abs().toFixed(4)}` : "—";
}
