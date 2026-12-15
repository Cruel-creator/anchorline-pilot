import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Phase 1: a no-op through the one runner. A later phase swaps the handler; guard, lock and stale limit
// come from the matching JOB_SCHEDULES entry. This handler never calls Alpaca, Gemini or an order API.
export const GET = withJob("post-close-wrap", async () => ({ noop: true }), jobOptsFor("post-close-wrap"));
