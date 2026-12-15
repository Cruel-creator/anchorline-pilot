import Decimal from "decimal.js";

// Dated price table for the Gemini cost ledger (D-10, COST-01). Money is Decimal / decimal strings,
// never JavaScript floats (CLAUDE.md). Values come from Google's pricing page, not from memory.

export const PRICE_SOURCE = {
  pricingUrl: "https://aistudio.google.com/docs/pricing",
  modelsUrl: "https://aistudio.google.com/docs/models",
  checkedOn: "2026-12-15",
} as const;

export interface ModelPrice {
  /** USD per 1M input tokens, paid Standard tier. */
  inPerMTok: string;
  /** USD per 1M output tokens (Google states this includes thinking tokens). */
  outPerMTok: string;
}

/** Paid Standard tier, text input. Checked against PRICE_SOURCE on PRICE_SOURCE.checkedOn. */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  "gemini-3.5-flash-lite": { inPerMTok: "0.30", outPerMTok: "2.50" },
  "gemini-3.1-flash-lite": { inPerMTok: "0.25", outPerMTok: "1.50" },
  "gemini-4-hydrogen": { inPerMTok: "1.50", outPerMTok: "7.50" },
};

/**
 * Assumption A4: whether usage.total_output_tokens already contains thought tokens.
 * false = disjoint (total_tokens = input + output + thought), so thought tokens are billed on top.
 * Settled by the 50-headline spike (scripts/spike-gemini.ts); see SUMMARY for the evidence.
 */
export const THOUGHTS_IN_OUTPUT: boolean = false;

export interface TokenCounts {
  input: number;
  output: number;
  thought: number;
}

const MILLION = new Decimal(1_000_000);

/** Cost in USD as a Decimal. Throws UNKNOWN_MODEL_PRICE for a model that is not in the table. */
export function costUsd(
  model: string,
  tokens: TokenCounts,
  thoughtsInOutput: boolean,
  prices: Record<string, ModelPrice> = MODEL_PRICES,
): Decimal {
  const price = prices[model];
  if (!price) throw new Error("UNKNOWN_MODEL_PRICE");
  const billedOutput = thoughtsInOutput ? tokens.output : tokens.output + tokens.thought;
  return new Decimal(tokens.input)
    .mul(price.inPerMTok)
    .plus(new Decimal(billedOutput).mul(price.outPerMTok))
    .div(MILLION);
}
