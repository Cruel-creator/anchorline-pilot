import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";
import { runTradeTick } from "@/lib/trading/tradeTick";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Phase 2, shadow until the entries flag is armed (plan 02-04): drain queued signals through the one risk
// gate and the one order module. Guard, lock and stale limit come from the matching JOB_SCHEDULES entry.
export const GET = withJob(
  "trade-tick",
  async (ctx) => runTradeTick({ now: ctx.now, deadline: ctx.deadline }),
  jobOptsFor("trade-tick"),
);
