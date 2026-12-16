import type { DailyBar } from "./indicators";

// Past reactions (spec 12.1): how the stock moved 1 and 3 sessions after earlier news of the same catalyst type.
// Sources are our own stored judgements (no Alpaca news back-fill yet: documented gap). Pure.

export interface PastEvent {
  /** ET trading date the news landed on (YYYY-MM-DD). */
  newsDate: string;
  /** Published after the 16:00 ET close: the reaction starts the next session, so today's close is the baseline. */
  afterClose: boolean;
}

export interface ReactionSummary {
  n: number;
  winsD1: number;
  winsD3: number;
  avgD1: number | null;
  avgD3: number | null;
  /** e.g. "won 4 of 6 after 3 sessions, average +1.8%". */
  text: string;
}

/**
 * Baseline = the last close before the news session (the close of the news date itself when it was published
 * after the close). Day 1 and day 3 are the closes 1 and 3 sessions after the baseline. Null when the bars cannot say.
 */
export function reactionFor(bars: readonly DailyBar[], ev: PastEvent): { d1: number; d3: number } | null {
  let base = -1;
  for (let i = 0; i < bars.length; i += 1) {
    const before = ev.afterClose ? bars[i].date <= ev.newsDate : bars[i].date < ev.newsDate;
    if (before) base = i;
    else break;
  }
  if (base < 0 || bars[base].close <= 0 || base + 3 >= bars.length) return null;
  const c0 = bars[base].close;
  return { d1: bars[base + 1].close / c0 - 1, d3: bars[base + 3].close / c0 - 1 };
}

export function summariseReactions(bars: readonly DailyBar[], events: readonly PastEvent[]): ReactionSummary {
  const rs = events.map((e) => reactionFor(bars, e)).filter((r): r is { d1: number; d3: number } => r !== null);
  const n = rs.length;
  if (n === 0) return { n: 0, winsD1: 0, winsD3: 0, avgD1: null, avgD3: null, text: "No earlier news of this type with enough price history" };
  const winsD1 = rs.filter((r) => r.d1 > 0).length;
  const winsD3 = rs.filter((r) => r.d3 > 0).length;
  const avgD1 = rs.reduce((s, r) => s + r.d1, 0) / n;
  const avgD3 = rs.reduce((s, r) => s + r.d3, 0) / n;
  const sign = avgD3 >= 0 ? "+" : "";
  return {
    n,
    winsD1,
    winsD3,
    avgD1,
    avgD3,
    text: `won ${winsD3} of ${n} after 3 sessions, average ${sign}${(avgD3 * 100).toFixed(1)}%`,
  };
}
