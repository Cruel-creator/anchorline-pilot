import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";
import { runReconcileClose } from "@/lib/trading/reconcileClose";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Phase 2: post-close reconcile. Read-only toward the broker (the adapter is built with writes disallowed):
// syncs fills, flags positions still open at or past their deadline-day close as a breach, reports the day.
// Guard, lock and stale limit come from the matching JOB_SCHEDULES entry.
export const GET = withJob(
  "reconcile-close",
  async (ctx) => runReconcileClose({ now: ctx.now, deadline: ctx.deadline }),
  jobOptsFor("reconcile-close"),
);
