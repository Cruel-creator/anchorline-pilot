import { withJob } from "@/lib/jobs/withJob";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const GET = withJob("heartbeat", async () => ({ heartbeat: true }), { guard: "none", lock: "lock:heartbeat" });
