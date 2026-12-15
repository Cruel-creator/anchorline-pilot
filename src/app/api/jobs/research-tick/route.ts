import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";
import { runResearchTick } from "@/lib/signals/researchTick";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Phase 2, shadow mode: ingest Alpaca news, judge with Gemini, queue signals. No order path exists here.
// Guard, lock and stale limit come from the matching JOB_SCHEDULES entry.
export const GET = withJob(
  "research-tick",
  async (ctx) => runResearchTick({ now: ctx.now, deadline: ctx.deadline }),
  jobOptsFor("research-tick"),
);
