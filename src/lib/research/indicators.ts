// Pure price-history statistics for the company risk profile (spec 12.1). Bars are plain numbers: these are
// descriptive statistics, never an order amount. Order and stop maths stay in Decimal (see trading/stops.ts).

export interface DailyBar {
  /** Exchange (ET) trading date, YYYY-MM-DD. */
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface PriceStats {
  price: number;
  bars: number;
  atr14: number | null;
  atrPct: number | null;
  vol20: number | null;
  vol60: number | null;
  high52w: number | null;
  low52w: number | null;
  distHigh52w: number | null;
  distLow52w: number | null;
  maxDrawdown60: number | null;
  avgDollarVolume20: number | null;
}

const finite = (n: number) => Number.isFinite(n);

/** Wilder ATR over `period` true ranges. Needs period + 1 bars; null otherwise. */
export function atr(bars: readonly DailyBar[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  const tr: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const b = bars[i];
    const pc = bars[i - 1].close;
    tr.push(Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc)));
  }
  if (tr.some((x) => !finite(x) || x < 0)) return null;
  let a = tr.slice(0, period).reduce((s, x) => s + x, 0) / period;
  for (let i = period; i < tr.length; i += 1) a = (a * (period - 1) + tr[i]) / period;
  return finite(a) && a > 0 ? a : null;
}

/** Annualised realised volatility (stdev of the last `n` log returns x sqrt(252)), as a fraction. */
export function realizedVol(bars: readonly DailyBar[], n: number): number | null {
  if (bars.length < n + 1) return null;
  const closes = bars.slice(-(n + 1)).map((b) => b.close);
  if (closes.some((c) => !finite(c) || c <= 0)) return null;
  const r: number[] = [];
  for (let i = 1; i < closes.length; i += 1) r.push(Math.log(closes[i] / closes[i - 1]));
  const mean = r.reduce((s, x) => s + x, 0) / r.length;
  const variance = r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(variance) * Math.sqrt(252);
}

/** Largest peak-to-trough fall of the close over the last `n` bars, as a positive fraction (0.2 = 20%). */
export function maxDrawdown(bars: readonly DailyBar[], n = 60): number | null {
  const w = bars.slice(-n);
  if (w.length < 2) return null;
  let peak = w[0].close;
  let worst = 0;
  for (const b of w) {
    if (b.close > peak) peak = b.close;
    if (peak > 0) worst = Math.max(worst, (peak - b.close) / peak);
  }
  return finite(worst) ? worst : null;
}

export function avgDollarVolume(bars: readonly DailyBar[], n = 20): number | null {
  const w = bars.slice(-n);
  if (w.length === 0) return null;
  const v = w.reduce((s, b) => s + b.close * b.volume, 0) / w.length;
  return finite(v) ? v : null;
}

/** All statistics from up to a year of daily bars (oldest first) and the current price. Null when there is no usable history. */
export function priceStats(bars: readonly DailyBar[], price: number): PriceStats | null {
  const clean = bars.filter((b) => [b.open, b.high, b.low, b.close, b.volume].every(finite) && b.close > 0);
  if (clean.length < 15 || !finite(price) || price <= 0) return null;
  const yr = clean.slice(-252);
  const high = Math.max(...yr.map((b) => b.high));
  const low = Math.min(...yr.map((b) => b.low));
  const a = atr(clean, 14);
  return {
    price,
    bars: clean.length,
    atr14: a,
    atrPct: a === null ? null : a / price,
    vol20: realizedVol(clean, 20),
    vol60: realizedVol(clean, 60),
    high52w: high,
    low52w: low,
    distHigh52w: price / high - 1,
    distLow52w: price / low - 1,
    maxDrawdown60: maxDrawdown(clean, 60),
    avgDollarVolume20: avgDollarVolume(clean, 20),
  };
}
