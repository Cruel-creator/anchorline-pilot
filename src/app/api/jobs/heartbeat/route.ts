import { readSafetyState } from "@/lib/alpaca/account";
import { getAlpaca } from "@/lib/alpaca/client";
import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The heartbeat doubles as the account safety readback (D-09): the public status page renders
// from this row instead of calling Alpaca per page request (D-13). Strings and booleans only;
// Alpaca money stays as its numeric strings.
export const GET = withJob(
  "heartbeat",
  async () => {
    const s = await readSafetyState(getAlpaca());
    return {
      multiplier: s.multiplier,
      maxMarginMultiplier: s.maxMarginMultiplier,
      noShorting: s.noShorting,
      cash: s.cash,
      equity: s.equity,
      status: s.status,
      tradingBlocked: s.tradingBlocked,
    };
  },
  jobOptsFor("heartbeat"),
);
