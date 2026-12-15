import { format } from "date-fns";
import { tz } from "@date-fns/tz";
import { desc } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { accessChecks, jobRuns } from "@/db/schema/ops";
import { ACCESS_KINDS, type AccessKind, type AccessVerdict } from "@/lib/access/record";
import type { JobSchedule } from "@/lib/jobs/schedules";

// Whitelisted view model for the public status page (D-13). Only the fields
// below ever leave the database: execution_id, stats and error are never
// selected, so they cannot be rendered by accident.

export type RunRow = {
  job: string;
  scheduleName: string | null;
  status: string;
  source: string;
  startedAt: Date;
  finishedAt: Date | null;
};

/** Whitelisted access_checks columns: details is never selected. */
export type AccessRow = {
  kind: string;
  verdict: string;
  createdAt: Date;
};

export interface StatusSource {
  latestRuns(): Promise<RunRow[]>;
  latestAccessChecks(): Promise<AccessRow[]>;
}

export type AccessHealth = {
  kind: AccessKind;
  verdict: AccessVerdict | "not run";
  /** ISO-8601 UTC, null when not run. */
  checkedAt: string | null;
  checkedEt: string | null;
  checkedIst: string | null;
};

export type JobHealth = {
  /** Schedule name (permanent identifier from JOB_SCHEDULES). */
  schedule: string;
  /** null when the schedule has no recorded run yet. */
  status: string | null;
  /** ISO-8601 UTC, null when not run yet or still running. */
  finishedAt: string | null;
  finishedEt: string | null;
  finishedIst: string | null;
  source: string | null;
};

export type StatusView = { jobs: JobHealth[]; access: AccessHealth[]; tradingEnabled: false };

const ET = "America/New_York";
const IST = "Asia/Kolkata";

/** Newest run per (job, schedule_name), selecting whitelisted columns only. */
export function createDbStatusSource(db: ReturnType<typeof getDb>): StatusSource {
  return {
    async latestRuns() {
      return db
        .selectDistinctOn([jobRuns.job, jobRuns.scheduleName], {
          job: jobRuns.job,
          scheduleName: jobRuns.scheduleName,
          status: jobRuns.status,
          source: jobRuns.source,
          startedAt: jobRuns.startedAt,
          finishedAt: jobRuns.finishedAt,
        })
        .from(jobRuns)
        .orderBy(jobRuns.job, jobRuns.scheduleName, desc(jobRuns.startedAt));
    },
    async latestAccessChecks() {
      return db
        .selectDistinctOn([accessChecks.kind], {
          kind: accessChecks.kind,
          verdict: accessChecks.verdict,
          createdAt: accessChecks.createdAt,
        })
        .from(accessChecks)
        .orderBy(accessChecks.kind, desc(accessChecks.createdAt));
    },
  };
}

/**
 * Pure: one entry per schedule, in `schedules` order. A row matches when its job
 * equals the schedule's job and its schedule_name equals the schedule's name or is
 * null (manual runs). The newest matching row wins. Rows for unscheduled jobs
 * (test:*, etc.) are dropped.
 */
export function buildStatusView(
  rows: readonly RunRow[],
  schedules: readonly JobSchedule[],
  accessRows: readonly AccessRow[] = [],
): StatusView {
  const jobs = schedules.map((s): JobHealth => {
    let best: RunRow | null = null;
    for (const row of rows) {
      if (row.job !== s.job) continue;
      if (row.scheduleName !== null && row.scheduleName !== s.name) continue;
      if (best === null || row.startedAt.getTime() > best.startedAt.getTime()) best = row;
    }
    if (best === null) {
      return { schedule: s.name, status: null, finishedAt: null, finishedEt: null, finishedIst: null, source: null };
    }
    const fin = best.finishedAt;
    return {
      schedule: s.name,
      status: best.status,
      finishedAt: fin ? fin.toISOString() : null,
      finishedEt: fin ? `${format(fin, "yyyy-MM-dd HH:mm", { in: tz(ET) })} ET` : null,
      finishedIst: fin ? `${format(fin, "yyyy-MM-dd HH:mm", { in: tz(IST) })} IST` : null,
      source: best.source,
    };
  });
  return { jobs, access: buildAccessView(accessRows), tradingEnabled: false };
}

const VERDICTS: readonly string[] = ["go", "no-go", "partial"];

/** Pure: one entry per ACCESS_KINDS item in fixed order; newest row per kind; "not run" when none. */
export function buildAccessView(rows: readonly AccessRow[]): AccessHealth[] {
  return ACCESS_KINDS.map((kind): AccessHealth => {
    let best: AccessRow | null = null;
    for (const row of rows) {
      if (row.kind !== kind || !VERDICTS.includes(row.verdict)) continue;
      if (best === null || row.createdAt.getTime() > best.createdAt.getTime()) best = row;
    }
    if (best === null) return { kind, verdict: "not run", checkedAt: null, checkedEt: null, checkedIst: null };
    const at = best.createdAt;
    return {
      kind,
      verdict: best.verdict as AccessVerdict,
      checkedAt: at.toISOString(),
      checkedEt: `${format(at, "yyyy-MM-dd HH:mm", { in: tz(ET) })} ET`,
      checkedIst: `${format(at, "yyyy-MM-dd HH:mm", { in: tz(IST) })} IST`,
    };
  });
}
