import type { JobGuard } from "./withJob";

// All schedules fire in New York time so market-hours logic matches the exchange (D-12).
export const SCHEDULE_TIMEZONE = "America/New_York";

/** Vercel Hobby: runs per billing period before further runs are silently skipped. */
export const HOBBY_RUN_CAP = 5000;
/** Our own ceiling for the worst-case month, leaving headroom under the cap. */
export const RUN_BUDGET_LIMIT = 3750;

export type JobSchedule = {
  /** Permanent: renaming a schedule in vercel.json deletes its run history. */
  name: string;
  job: string;
  path: string;
  cron: string;
  guard: JobGuard;
  /** Lease name; jobs that share it never overlap. */
  lock: string;
  maxStaleMs: number;
};

const MIN = 60_000;

export const JOB_SCHEDULES: readonly JobSchedule[] = [
  { name: "heartbeat", job: "heartbeat", path: "/api/jobs/heartbeat", cron: "0 * * * *", guard: "none", lock: "lock:heartbeat", maxStaleMs: 30 * MIN },
  { name: "research-tick", job: "research-tick", path: "/api/jobs/research-tick", cron: "*/15 4-19 * * 1-5", guard: "session-day", lock: "lock:research", maxStaleMs: 30 * MIN },
];

/** Runner options for a job, read from its first schedule entry (a job's entries share guard, lock and stale limit). */
export function jobOptsFor(job: string): { guard: JobGuard; lock: string; maxStaleMs: number } {
  const entry = JOB_SCHEDULES.find((s) => s.job === job);
  if (!entry) throw new Error(`No schedule entry for job ${job}`);
  return { guard: entry.guard, lock: entry.lock, maxStaleMs: entry.maxStaleMs };
}
