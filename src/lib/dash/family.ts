import { STARTING_NAV } from "@/lib/reports/facts";
import { etDateOf } from "@/lib/public/format";
import { clip } from "./fmt";
import { D, dec, sumDec } from "./num";
import { isCompleted } from "./metrics";
import type { TradeRec } from "./book";

// One family's share of the pilot book (DASH-03): share_numerator / share_denominator of everything.

export interface FamilyShare {
  numerator: number;
  denominator: number;
  startShare: string;
  navShare: string | null;
  pnlShare: string | null;
  returnFraction: string | null;
  totalNav: string | null;
  /** denominator x the shown (cent-rounded) share, and how far that is from the total. */
  sumOfShares: string | null;
  roundingDiff: string | null;
}

export const DEFAULT_FAMILY = { numerator: 1, denominator: 14 } as const;

export function familyShare(equity: string | null | undefined, numerator: number, denominator: number): FamilyShare {
  const num = Number.isInteger(numerator) && numerator > 0 ? numerator : DEFAULT_FAMILY.numerator;
  const den = Number.isInteger(denominator) && denominator > 0 ? denominator : DEFAULT_FAMILY.denominator;
  const frac = new D(num).div(den);
  const startShare = new D(STARTING_NAV).times(frac);
  const eq = dec(equity);
  if (!eq) {
    return { numerator: num, denominator: den, startShare: startShare.toFixed(2), navShare: null, pnlShare: null, returnFraction: null, totalNav: null, sumOfShares: null, roundingDiff: null };
  }
  const navShare = eq.times(frac).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const sum = navShare.times(den);
  return {
    numerator: num,
    denominator: den,
    startShare: startShare.toFixed(2),
    navShare: navShare.toFixed(2),
    pnlShare: eq.minus(STARTING_NAV).times(frac).toFixed(2),
    returnFraction: eq.minus(STARTING_NAV).div(STARTING_NAV).toFixed(6),
    totalNav: eq.toFixed(2),
    sumOfShares: sum.toFixed(2),
    roundingDiff: sum.minus(eq).abs().toFixed(2),
  };
}

export interface FamilyTradeLine {
  tradeId: string;
  symbol: string;
  headline: string | null;
  state: "open" | "closed" | "other";
  words: string;
  shareOfPnl: string | null;
}

/** Plain-English lines, newest first. The family's profit or loss on a trade is that trade's result times its share. */
export function familyTradeLines(all: readonly TradeRec[], numerator: number, denominator: number, limit = 12): FamilyTradeLine[] {
  const frac = new D(numerator > 0 ? numerator : 1).div(denominator > 0 ? denominator : 14);
  return all
    .filter((t) => t.status === "open" || t.status === "pending_exit" || t.status === "closed")
    .slice(0, limit)
    .map((t) => {
      const when = t.entryAt ? etDateOf(t.entryAt) : null;
      const why = clip(t.rationale, 150);
      if (isCompleted(t)) {
        const p = dec(t.realizedPnl)!.times(frac);
        return {
          tradeId: t.id,
          symbol: t.symbol,
          headline: t.headline,
          state: "closed" as const,
          words: `Bought ${when ? `on ${when}` : ""} and sold. ${why}`.replace(/\s+/g, " ").trim(),
          shareOfPnl: p.toFixed(2),
        };
      }
      return { tradeId: t.id, symbol: t.symbol, headline: t.headline, state: "open" as const, words: `Holding. ${why}`.trim(), shareOfPnl: null };
    });
}

export function familyRealisedShare(all: readonly TradeRec[], numerator: number, denominator: number): string {
  const frac = new D(numerator > 0 ? numerator : 1).div(denominator > 0 ? denominator : 14);
  return sumDec(all.filter(isCompleted).map((t) => t.realizedPnl)).times(frac).toFixed(2);
}
