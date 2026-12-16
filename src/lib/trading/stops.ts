import Decimal from "decimal.js";

// Volatility-based stops (spec 12.2). Pure: no I/O. Every price is a Decimal string at the boundary.
// - Initial stop = entry - k x ATR(14), k = 1.5 (1.2 when quality < 0.5), clamped to 2%..6% below entry.
// - Target = entry + 2 x stop distance.
// - Up >= 1 x ATR: stop to breakeven; after that trail 1 x ATR below the highest price seen since entry.
// - Gap rule: opens more than 1.5 x ATR below entry.
// The stop only ever moves up. The 3-session deadline is handled by exits.ts and always wins.

export const STOP_K = new Decimal("1.5");
export const STOP_K_WEAK = new Decimal("1.2");
export const WEAK_QUALITY = new Decimal("0.5");
export const MIN_STOP_PCT = new Decimal("0.02");
export const MAX_STOP_PCT = new Decimal("0.06");
export const TARGET_R = new Decimal(2);
export const BREAKEVEN_ATR = new Decimal(1);
export const TRAIL_ATR = new Decimal(1);
export const GAP_ATR = new Decimal("1.5");

export type StopExitReason = "stop" | "target" | "trail" | "news_reversal" | "gap";
export type TrailState = "breakeven" | "trailing" | null;

const dec = (v: Decimal.Value | null | undefined): Decimal => {
  if (v === null || v === undefined || v === "") return new Decimal(NaN);
  try {
    return new Decimal(v);
  } catch {
    return new Decimal(NaN);
  }
};
const ok = (d: Decimal) => d.isFinite() && d.gt(0);
const cents = (d: Decimal, mode: Decimal.Rounding = Decimal.ROUND_HALF_UP) => d.toDecimalPlaces(2, mode);

export interface InitialStop {
  k: string;
  /** k x ATR before clamping. */
  rawDistance: string;
  /** Distance after the 2%..6% clamp, taken from the rounded stop price. */
  distance: string;
  distancePct: string;
  stopPrice: string;
  targetPrice: string;
  clamped: "min" | "max" | null;
}

/** Null when the entry or the ATR is not a positive number: no stop, no trade. */
export function computeInitialStop(args: { entry: Decimal.Value; atr: Decimal.Value | null; quality: Decimal.Value }): InitialStop | null {
  const entry = dec(args.entry);
  const a = dec(args.atr);
  const q = dec(args.quality);
  if (!ok(entry) || !ok(a)) return null;
  const k = q.isFinite() && q.lt(WEAK_QUALITY) ? STOP_K_WEAK : STOP_K;
  const raw = k.mul(a);
  const lo = entry.mul(MIN_STOP_PCT);
  const hi = entry.mul(MAX_STOP_PCT);
  const clamped: InitialStop["clamped"] = raw.lt(lo) ? "min" : raw.gt(hi) ? "max" : null;
  const wanted = Decimal.min(Decimal.max(raw, lo), hi);
  // The stop is rounded down to the cent (never tighter than asked); the real distance comes from the rounded price.
  const stop = cents(entry.minus(wanted), Decimal.ROUND_DOWN);
  if (!ok(stop)) return null;
  const distance = entry.minus(stop);
  if (!ok(distance)) return null;
  const target = cents(entry.plus(distance.mul(TARGET_R)));
  return {
    k: k.toFixed(),
    rawDistance: raw.toFixed(6),
    distance: distance.toFixed(6),
    distancePct: distance.div(entry).toFixed(6),
    stopPrice: stop.toFixed(2),
    targetPrice: target.toFixed(2),
    clamped,
  };
}

export interface StopState {
  entry: string;
  atr: string;
  initialStop: string;
  stop: string;
  target: string;
  highest: string | null;
  trailState: TrailState;
}

export interface StopChange {
  kind: "breakeven" | "trail";
  from: string;
  to: string;
}

export interface StopStep {
  highest: string;
  stop: string;
  trailState: TrailState;
  changes: StopChange[];
  /** A price-based exit that fires now; news_reversal is decided elsewhere. */
  trigger: Exclude<StopExitReason, "news_reversal"> | null;
}

/** One evaluation at the latest trade price. Never lowers the stop. Null when the state or price is unusable. */
export function stepStop(state: StopState, price: Decimal.Value, dayOpen?: { open: Decimal.Value; isAfterEntryDay: boolean } | null): StopStep | null {
  const entry = dec(state.entry);
  const a = dec(state.atr);
  const p = dec(price);
  let stop = dec(state.stop);
  const initial = dec(state.initialStop);
  const target = dec(state.target);
  if (!ok(entry) || !ok(a) || !ok(p) || !ok(stop) || !ok(initial) || !ok(target)) return null;
  const prevHigh = dec(state.highest);
  const highest = Decimal.max(ok(prevHigh) ? prevHigh : entry, p);
  let trailState: TrailState = state.trailState;
  const changes: StopChange[] = [];

  if (trailState === null && highest.gte(entry.plus(a.mul(BREAKEVEN_ATR)))) {
    trailState = "breakeven";
    if (entry.gt(stop)) {
      changes.push({ kind: "breakeven", from: stop.toFixed(2), to: cents(entry).toFixed(2) });
      stop = cents(entry);
    } else {
      changes.push({ kind: "breakeven", from: stop.toFixed(2), to: stop.toFixed(2) });
    }
  }
  if (trailState !== null) {
    const trail = cents(highest.minus(a.mul(TRAIL_ATR)), Decimal.ROUND_DOWN);
    if (trail.gt(stop)) {
      changes.push({ kind: "trail", from: stop.toFixed(2), to: trail.toFixed(2) });
      stop = trail;
      trailState = "trailing";
    }
  }

  let trigger: StopStep["trigger"] = null;
  if (dayOpen && dayOpen.isAfterEntryDay) {
    const open = dec(dayOpen.open);
    if (ok(open) && open.lt(entry.minus(a.mul(GAP_ATR)))) trigger = "gap";
  }
  if (!trigger && p.lte(stop)) trigger = stop.gt(initial) ? "trail" : "stop";
  if (!trigger && p.gte(target)) trigger = "target";
  return { highest: highest.toFixed(6), stop: stop.toFixed(2), trailState, changes, trigger };
}

/** Thesis broken: a new clearly negative assessment of the symbol at or above the conviction bar. */
export const NEWS_REVERSAL_MIN_CONVICTION = 0.6;
export function isNewsReversal(a: { direction: string; conviction: number | string | null }): boolean {
  const c = typeof a.conviction === "string" ? Number(a.conviction) : (a.conviction ?? NaN);
  return a.direction === "negative" && Number.isFinite(c) && c >= NEWS_REVERSAL_MIN_CONVICTION;
}
