import type { JobGuard } from "./withJob";

// All schedules fire in New York time so market-hours logic matches the exchange (D-12).
export const SCHEDULE_TIMEZONE = "America/New_York";

export type JobSchedule = {
  /** Permanent: renaming a schedule in vercel.json deletes its run history. */
  name: string;
  job: string;
  path: string;
  cron: string;
  guard: JobGuard;
};

// Plan 01-13 adds the other six entries and their lock and stale fields.
export const JOB_SCHEDULES: readonly JobSchedule[] = [
  { name: "heartbeat", job: "heartbeat", path: "/api/jobs/heartbeat", cron: "0 * * * *", guard: "none" },
];
