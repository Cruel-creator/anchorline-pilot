import Decimal from "decimal.js";

// Gemini spike metrics and go/no-go (D-10). Pure functions: no network, no database.

/** Research proposal A7. Flagged for the user to confirm. */
export const GEMINI_SPIKE_THRESHOLDS = { minValid: 49, total: 50, minBuyQuoteRate: 0.9 } as const;
export type SpikeThresholds = { minValid: number; total: number; minBuyQuoteRate: number };

export interface SpikeLabel {
  decision: "BUY" | "SKIP";
  catalyst_type: string;
}

export interface SpikeRow {
  id: string;
  /** JSON parsed and JudgementSchema accepted it. */
  schemaValid: boolean;
  /** checkJudgement result; null when the row was not schema-valid. */
  codeOk: boolean | null;
  decision?: "BUY" | "SKIP";
  catalyst?: string;
  /** Evidence quote is a substring of the article text. */
  quoteOk?: boolean;
  usage: { input: number; output: number; thought: number; cached: number; total: number };
  /** Which usage fields the API actually reported. */
  reported: { input: boolean; output: boolean; thought: boolean; total: boolean };
  /** USD cost as a decimal string. */
  costUsd: string;
}

interface Stat {
  mean: number;
  p95: number;
}

export interface SpikeMetrics {
  total: number;
  valid: number;
  codeChecksPassed: number;
  buyRows: number;
  buyQuoteOk: number;
  buyQuoteRate: number | null;
  labelled: number;
  decisionAgreement: number;
  decisionAgreementRate: number | null;
  catalystAgreement: number;
  /** Rows where input, output and total tokens were all reported (thought may be absent when there is no thinking). */
  tokenFieldsPresent: number;
  /** Rows where total_thought_tokens was reported. */
  thoughtReported: number;
  tokens: { input: Stat; output: Stat; thought: Stat; total: Stat };
  meanCostUsd: string;
}

function stat(values: number[]): Stat {
  if (values.length === 0) return { mean: 0, p95: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const rank = Math.ceil(0.95 * sorted.length); // nearest rank
  return { mean, p95: sorted[Math.max(0, rank - 1)] };
}

export function computeSpikeMetrics(rows: SpikeRow[], labels: Record<string, SpikeLabel>): SpikeMetrics {
  const validRows = rows.filter((r) => r.schemaValid);
  const buy = validRows.filter((r) => r.decision === "BUY");
  const buyQuoteOk = buy.filter((r) => r.quoteOk === true).length;
  const labelled = validRows.filter((r) => labels[r.id] !== undefined);
  const decisionAgreement = labelled.filter((r) => r.decision === labels[r.id].decision).length;
  const catalystAgreement = labelled.filter((r) => r.catalyst === labels[r.id].catalyst_type).length;
  const meanCost = rows.length === 0 ? new Decimal(0) : rows.reduce((acc, r) => acc.plus(r.costUsd), new Decimal(0)).div(rows.length);
  return {
    total: rows.length,
    valid: validRows.length,
    codeChecksPassed: rows.filter((r) => r.codeOk === true).length,
    buyRows: buy.length,
    buyQuoteOk,
    buyQuoteRate: buy.length === 0 ? null : buyQuoteOk / buy.length,
    labelled: labelled.length,
    decisionAgreement,
    decisionAgreementRate: labelled.length === 0 ? null : decisionAgreement / labelled.length,
    catalystAgreement,
    tokenFieldsPresent: rows.filter((r) => r.reported.input && r.reported.output && r.reported.total).length,
    thoughtReported: rows.filter((r) => r.reported.thought).length,
    tokens: {
      input: stat(rows.map((r) => r.usage.input)),
      output: stat(rows.map((r) => r.usage.output)),
      thought: stat(rows.map((r) => r.usage.thought)),
      total: stat(rows.map((r) => r.usage.total)),
    },
    meanCostUsd: meanCost.toFixed(9),
  };
}

export type SpikeVerdict = "go" | "partial" | "no-go";

export function verdictFromMetrics(
  m: SpikeMetrics,
  thresholds: SpikeThresholds = GEMINI_SPIKE_THRESHOLDS,
): { verdict: SpikeVerdict; reasons: string[] } {
  if (m.total === 0) return { verdict: "no-go", reasons: ["no-rows"] };
  const reasons: string[] = [];
  // 49 of 50 at full size; scaled up (never down) for a smaller sample.
  const requiredValid = m.total >= thresholds.total ? thresholds.minValid : Math.ceil((m.total * thresholds.minValid) / thresholds.total);
  if (m.valid < requiredValid) reasons.push("valid-below-threshold");
  if (m.tokenFieldsPresent < m.total) reasons.push("token-fields-missing");
  if (m.buyQuoteRate !== null && m.buyQuoteRate < thresholds.minBuyQuoteRate) reasons.push("buy-quote-rate-low");
  if (reasons.length > 0) return { verdict: "no-go", reasons };
  if (m.buyRows === 0) return { verdict: "partial", reasons: ["no-buy-rows"] };
  return { verdict: "go", reasons: [] };
}

/**
 * Assumption A4. Looks only at rows that have thought tokens (otherwise both readings agree).
 * true = total_tokens = input + output + thought (thoughts are NOT inside total_output_tokens).
 * false = total_tokens = input + output (thoughts are inside total_output_tokens).
 * null = no informative rows, or the rows disagree.
 */
export function detectThoughtAccounting(rows: SpikeRow[]): { thoughtsDisjoint: boolean | null } {
  const informative = rows.filter((r) => r.reported.total && r.usage.thought > 0);
  if (informative.length === 0) return { thoughtsDisjoint: null };
  const disjoint = informative.every((r) => r.usage.total === r.usage.input + r.usage.output + r.usage.thought);
  if (disjoint) return { thoughtsDisjoint: true };
  const contained = informative.every((r) => r.usage.total === r.usage.input + r.usage.output);
  return { thoughtsDisjoint: contained ? false : null };
}
