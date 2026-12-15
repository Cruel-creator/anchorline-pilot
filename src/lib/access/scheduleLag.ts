import type { AccessVerdict } from "./record";

// Schedule-lag verdict (FND-04). Pure so the thresholds are unit-testable.

/** Hobby runs may fire anywhere in [scheduled, scheduled + 15 min]; allow one minute of slack. */
export const MAX_P95_LAG_SEC = 960;

/** Nearest-rank percentile of a numeric list (p in 0..100). NaN for an empty list. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
}

export type ScheduleLag = {
  scheduledRuns: number;
  p50LagSec: number | null;
  p95LagSec: number | null;
  verdict: AccessVerdict;
};

/** go: at least one scheduled row and p95 lag within the limit; partial otherwise. */
export function scheduleLag(lagsSec: readonly number[]): ScheduleLag {
  if (lagsSec.length === 0) return { scheduledRuns: 0, p50LagSec: null, p95LagSec: null, verdict: "partial" };
  const p50 = Math.round(percentile(lagsSec, 50));
  const p95 = Math.round(percentile(lagsSec, 95));
  return { scheduledRuns: lagsSec.length, p50LagSec: p50, p95LagSec: p95, verdict: p95 <= MAX_P95_LAG_SEC ? "go" : "partial" };
}
