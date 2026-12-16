import Decimal from "decimal.js";

// Decimal helpers for the dashboards. Money arrives as strings and stays Decimal until it is formatted (D-05).
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

/** A finite Decimal, or null for null, empty, NaN or non-numeric input. */
export function dec(v: string | number | null | undefined): Dec | null {
  if (v === null || v === undefined || v === "") return null;
  try {
    const d = new D(v);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

export const ZERO = new D(0);

export function sumDec(values: ReadonlyArray<string | number | null | undefined>): Dec {
  let t = ZERO;
  for (const v of values) {
    const d = dec(v);
    if (d) t = t.plus(d);
  }
  return t;
}

/** Fraction (0.0123) as a number for chart geometry only; never used for money display. */
export const toNum = (d: Dec | null): number => (d ? d.toNumber() : 0);

/** "pos", "neg" or "flat" for P&L colouring. Green and red are reserved for P&L. */
export function pnlTone(v: string | number | null | undefined): "pos" | "neg" | "flat" {
  const d = dec(v);
  if (!d || d.isZero()) return "flat";
  return d.gt(0) ? "pos" : "neg";
}
