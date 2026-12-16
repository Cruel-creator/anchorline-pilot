import type { PriceStats } from "./indicators";
import type { ReactionSummary } from "./reactions";
import type { FinancialFlags } from "./secFacts";

// Quality score 0..1 from the flags (spec 12.1). It shrinks size (x0.5 to x1.0) and, below 0.5, tightens the
// stop (k 1.2). Every deduction carries a plain-English reason that the trade page and the report show.
// Missing optional data never lowers the score; it is listed as a note instead.

export interface QualityInput {
  price: PriceStats | null;
  reactions: ReactionSummary | null;
  financials: { flags: FinancialFlags; lossQuarters: number | null; quartersSeen: number } | null;
}

export interface Quality {
  score: number;
  /** 0.5 + 0.5 x score, always within 0.5..1. */
  multiplier: number;
  reasons: string[];
  notes: string[];
}

const pct = (x: number, d = 0) => `${(x * 100).toFixed(d)}%`;

export function scoreQuality(i: QualityInput): Quality {
  let score = 1;
  const reasons: string[] = [];
  const notes: string[] = [];
  const hit = (cost: number, reason: string) => {
    score -= cost;
    reasons.push(reason);
  };

  if (i.financials) {
    const f = i.financials.flags;
    if (f.unprofitable) {
      const n = i.financials.lossQuarters;
      hit(0.2, `Smaller size: company lost money in ${n ?? "most"} of the last ${i.financials.quartersSeen || 4} quarters`);
    }
    if (f.revenue_declining) hit(0.1, "Smaller size: revenue is falling");
    if (f.high_leverage) hit(0.15, "Smaller size: debt is high compared with total assets (over 60%)");
    if (f.cash_runway_lt_4q) hit(0.2, "Smaller size: cash would last under four quarters at the current burn");
    if (f.recent_dilution) hit(0.1, "Smaller size: share count is up more than 5% in a year");
  } else {
    notes.push("Financial statements were not available, so no balance-sheet adjustment was made");
  }

  if (i.price) {
    const p = i.price;
    if (p.atrPct !== null) {
      if (p.atrPct > 0.08) hit(0.2, `Smaller size: very volatile (typical daily range ${pct(p.atrPct, 1)} of price)`);
      else if (p.atrPct > 0.05) hit(0.1, `Smaller size: volatile (typical daily range ${pct(p.atrPct, 1)} of price)`);
    }
    if (p.maxDrawdown60 !== null && p.maxDrawdown60 > 0.3) hit(0.1, `Smaller size: fell ${pct(p.maxDrawdown60)} peak to trough in the last 60 days`);
    if (p.avgDollarVolume20 !== null) {
      if (p.avgDollarVolume20 < 5_000_000) hit(0.2, "Smaller size: thinly traded (under $5M a day)");
      else if (p.avgDollarVolume20 < 20_000_000) hit(0.1, "Smaller size: light trading volume (under $20M a day)");
    }
  } else {
    notes.push("Price history was not available");
  }

  if (i.reactions && i.reactions.n >= 3 && i.reactions.winsD3 / i.reactions.n < 0.4) {
    hit(0.1, `Smaller size: earlier news of this type moved the stock up only ${i.reactions.winsD3} of ${i.reactions.n} times`);
  }

  score = Math.min(1, Math.max(0, Math.round(score * 1000) / 1000));
  return { score, multiplier: Math.round((0.5 + 0.5 * score) * 1000) / 1000, reasons, notes };
}
