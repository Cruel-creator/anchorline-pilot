import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";
import { runWeeklySummary } from "@/lib/reports/weeklyReport";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Friday 16:45 ET: builds the weekly summary for Mr Anand once per week and delivers it (one email per week, never
// auto-resent). Guard, lock and stale limit come from the matching JOB_SCHEDULES entry. Never writes to Alpaca.
export const GET = withJob("weekly-summary", async (ctx) => runWeeklySummary({ now: ctx.now }), jobOptsFor("weekly-summary"));
