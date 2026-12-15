import Decimal from "decimal.js";

// Public formatting helpers (Phase 3). Time zones are always explicit (never process-local getters) and
// money and percentages go through Decimal on strings, never parseFloat (D-05).

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const ET = "America/New_York";
const IST = "Asia/Kolkata";

/** America/New_York calendar date of an instant, YYYY-MM-DD. */
export function etDateOf(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function stamp(d: Date, timeZone: string, label: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")} ${label}`;
}

/** "Wed 16 Dec 2026, 08:30 ET" and "Wed 16 Dec 2026, 19:00 IST" for one instant. */
export function formatEtIst(d: Date): { et: string; ist: string; both: string } {
  const et = stamp(d, ET, "ET");
  const ist = stamp(d, IST, "IST");
  return { et, ist, both: `${et} / ${ist}` };
}

/** Long date for a YYYY-MM-DD session date, such as "Wed 16 Dec 2026". Calendar arithmetic only. */
export function formatSessionDate(date: string): string {
  const [y, m, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" })
    .format(new Date(Date.UTC(y, m - 1, day)))
    .replace(/,/g, "");
}

function group(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fixed(v: string | number, dp: number): { neg: boolean; text: string } {
  const d = new D(v);
  if (!d.isFinite()) throw new Error("FORMAT: not a finite number");
  const s = d.abs().toFixed(dp, Decimal.ROUND_HALF_UP);
  const [i, f] = s.split(".");
  const text = f ? `${group(i)}.${f}` : group(i);
  const isZero = /^[0.]+$/.test(s);
  return { neg: d.isNegative() && !isZero, text };
}

/** "$1,234.50" and "-$12.30". */
export function formatUsd(v: string | number): string {
  const { neg, text } = fixed(v, 2);
  return `${neg ? "-" : ""}$${text}`;
}

/** "+$12.30", "-$12.30", "$0.00". */
export function formatSignedUsd(v: string | number): string {
  const { neg, text } = fixed(v, 2);
  const isZero = text === "0.00";
  return `${neg ? "-" : isZero ? "" : "+"}$${text}`;
}

/** Fraction string 0.0123 gives "+1.23%"; zero gives "0.00%". */
export function formatPct(fraction: string | number): string {
  const d = new D(fraction).times(100);
  const { neg, text } = fixed(d.toFixed(), 2);
  const isZero = text === "0.00";
  return `${neg ? "-" : isZero ? "" : "+"}${text}%`;
}

/** Plain quantity with no trailing zeros, for share counts that may arrive as "10.000000". */
export function formatQty(v: string | number): string {
  const d = new D(v);
  return d.isFinite() ? d.toFixed() : String(v);
}

/**
 * The trimmed URL only when its scheme is http or https (any case) and it parses as an absolute URL with no
 * whitespace or control characters; otherwise null. Every public link and email link goes through this (D-03).
 */
export function safeHttpUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  const t = url.trim();
  if (!/^https?:\/\//i.test(t)) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(t)) return null;
  try {
    const u = new URL(t);
    return u.protocol === "http:" || u.protocol === "https:" ? t : null;
  } catch {
    return null;
  }
}
