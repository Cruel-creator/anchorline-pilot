import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";
import { runDailyReport } from "@/lib/reports/dailyReport";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Phase 3: builds and stores the pre-open report once per session date from database rows and one read-only
// Alpaca account read. Both daily-report schedules (08:30 and the 09:00 catch-up) reach this one handler.
// Guard, lock and stale limit come from the matching JOB_SCHEDULES entry. It never sends mail and never writes to Alpaca.
export const GET = withJob(
  "daily-report",
  async (ctx) => runDailyReport({ now: ctx.now, deadline: ctx.deadline }),
  jobOptsFor("daily-report"),
);
