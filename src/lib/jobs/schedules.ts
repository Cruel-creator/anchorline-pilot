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

// Display order. daily-report-catchup is a second schedule for the same job and route (job_runs.schedule_name tells them apart).
export const JOB_SCHEDULES: readonly JobSchedule[] = [
  { name: "heartbeat", job: "heartbeat", path: "/api/jobs/heartbeat", cron: "0 * * * *", guard: "none", lock: "lock:heartbeat", maxStaleMs: 30 * MIN },
  { name: "research-tick", job: "research-tick", path: "/api/jobs/research-tick", cron: "*/15 4-19 * * 1-5", guard: "session-day", lock: "lock:research", maxStaleMs: 30 * MIN },
  { name: "trade-tick", job: "trade-tick", path: "/api/jobs/trade-tick", cron: "*/15 9-15 * * 1-5", guard: "market-open", lock: "lock:trading", maxStaleMs: 30 * MIN },
  { name: "reconcile-close", job: "reconcile-close", path: "/api/jobs/reconcile-close", cron: "20 16 * * 1-5", guard: "session-day", lock: "lock:trading", maxStaleMs: 30 * MIN },
  { name: "post-close-wrap", job: "post-close-wrap", path: "/api/jobs/post-close-wrap", cron: "45 16 * * 1-5", guard: "session-day", lock: "lock:trading", maxStaleMs: 30 * MIN },
  { name: "daily-report", job: "daily-report", path: "/api/jobs/daily-report", cron: "30 8 * * 1-5", guard: "session-day", lock: "lock:report", maxStaleMs: 90 * MIN },
  { name: "daily-report-catchup", job: "daily-report", path: "/api/jobs/daily-report", cron: "0 9 * * 1-5", guard: "session-day", lock: "lock:report", maxStaleMs: 90 * MIN },
  // Fridays after the close; guard none because a holiday Friday has no session but the week still needs its summary (the handler picks the week's last session).
  { name: "weekly-summary", job: "weekly-summary", path: "/api/jobs/weekly-summary", cron: "45 16 * * 5", guard: "none", lock: "lock:report", maxStaleMs: 90 * MIN },
];

/** Runner options for a job, read from its first schedule entry (a job's entries share guard, lock and stale limit). */
export function jobOptsFor(job: string): { guard: JobGuard; lock: string; maxStaleMs: number } {
  const entry = JOB_SCHEDULES.find((s) => s.job === job);
  if (!entry) throw new Error(`No schedule entry for job ${job}`);
  return { guard: entry.guard, lock: entry.lock, maxStaleMs: entry.maxStaleMs };
}

// --- cron arithmetic (five fields: minute hour day-of-month month day-of-week) ---

const FIELD_RANGES = {
  minute: [0, 59],
  hour: [0, 23],
  dow: [0, 7],
} as const;

// Expands one cron field to its sorted unique values: a wildcard, a wildcard with a step, ranges (with an optional step), single values and lists.
function expandField(field: string, [lo, hi]: readonly [number, number]): number[] {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Unsupported cron field: ${field}`);
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (step < 1) throw new Error(`Unsupported cron step in: ${field}`);
    let from: number;
    let to: number;
    if (m[1] === "*") {
      from = lo;
      to = hi;
    } else if (m[1].includes("-")) {
      [from, to] = m[1].split("-").map(Number);
    } else {
      from = Number(m[1]);
      to = m[2] === undefined ? from : hi;
    }
    if (from < lo || to > hi || from > to) throw new Error(`Cron value out of range in: ${field}`);
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

function parseCron(cron: string) {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) throw new Error(`Cron must have five fields: ${cron}`);
  if (f[2] !== "*" || f[3] !== "*") throw new Error(`Only * is supported for day-of-month and month: ${cron}`);
  const minutes = expandField(f[0], FIELD_RANGES.minute);
  const hours = expandField(f[1], FIELD_RANGES.hour);
  // 7 is Sunday as well as 0.
  const dow = [...new Set(expandField(f[4], FIELD_RANGES.dow).map((d) => d % 7))].sort((a, b) => a - b);
  return { minutes, hours, dow };
}

/**
 * Worst-case runs in one month, as an integer. Day-of-week values 1-5 share the month's weekdays
 * (rounded up per value), 0 and 6 share the remaining days; a full week counts every day exactly.
 */
export function worstCaseMonthlyRuns(
  schedules: readonly Pick<JobSchedule, "cron">[],
  month: { days: number; weekdays: number } = { days: 31, weekdays: 23 },
): number {
  const weekendDays = month.days - month.weekdays;
  let total = 0;
  for (const s of schedules) {
    const { minutes, hours, dow } = parseCron(s.cron);
    const weekdayValues = dow.filter((d) => d >= 1 && d <= 5).length;
    const weekendValues = dow.length - weekdayValues;
    const days =
      dow.length === 7
        ? month.days
        : (weekdayValues === 5 ? month.weekdays : Math.ceil((month.weekdays * weekdayValues) / 5)) +
          (weekendValues === 2 ? weekendDays : Math.ceil((weekendDays * weekendValues) / 2));
    total += minutes.length * hours.length * days;
  }
  return total;
}

/** Hobby cannot fire more often than every 15 minutes: throws when two firings in a day are closer. */
export function assertHobbyCadence(cron: string): void {
  const { minutes, hours } = parseCron(cron);
  const times: number[] = [];
  for (const h of hours) for (const m of minutes) times.push(h * 60 + m);
  times.sort((a, b) => a - b);
  if (times.length < 2) return;
  let gap = times[0] + 24 * 60 - times[times.length - 1]; // wrap to the next day
  for (let i = 1; i < times.length; i += 1) gap = Math.min(gap, times[i] - times[i - 1]);
  if (gap < 15) throw new Error(`Cron fires every ${gap} minute(s); Hobby needs at least 15: ${cron}`);
}
