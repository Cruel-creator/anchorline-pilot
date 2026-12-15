import { format } from "date-fns";
import { tz } from "@date-fns/tz";
import Decimal from "decimal.js";
import { and, desc, eq } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { accessChecks, jobRuns } from "@/db/schema/ops";
import { ACCESS_KINDS, type AccessKind, type AccessVerdict } from "@/lib/access/record";
import type { JobSchedule } from "@/lib/jobs/schedules";

// Whitelisted view model for the public status page (D-13). Run rows expose only the
// fields below: execution_id, stats and error are never selected for them. The one
// exception is the latest ok heartbeat's stats, which buildSafetyView reduces to a fixed
// key whitelist before anything is rendered.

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

/** The newest ok heartbeat: its raw stats (whitelisted later) and finish time. */
export type HeartbeatReading = { stats: Record<string, unknown>; finishedAt: Date };

export interface StatusSource {
  latestRuns(): Promise<RunRow[]>;
  latestAccessChecks(): Promise<AccessRow[]>;
  latestOkHeartbeatStats(): Promise<HeartbeatReading | null>;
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

/** Account safety readback from the latest ok heartbeat (D-09, D-13). Money is pre-formatted text. */
export type SafetyView = {
  equity: string;
  cash: string;
  maxMarginMultiplier: string;
  /** null when the reading did not carry a real boolean. */
  noShorting: boolean | null;
  accountStatus: string;
  asOf: string;
  asOfEt: string;
  asOfIst: string;
};

export type StatusView = {
  jobs: JobHealth[];
  access: AccessHealth[];
  safety: SafetyView | null;
  tradingEnabled: false;
};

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
    async latestOkHeartbeatStats() {
      const [row] = await db
        .select({ stats: jobRuns.stats, finishedAt: jobRuns.finishedAt })
        .from(jobRuns)
        .where(and(eq(jobRuns.job, "heartbeat"), eq(jobRuns.status, "ok")))
        .orderBy(desc(jobRuns.startedAt))
        .limit(1);
      if (!row || !row.finishedAt || row.stats === null || typeof row.stats !== "object" || Array.isArray(row.stats)) {
        return null;
      }
      return { stats: row.stats as Record<string, unknown>, finishedAt: row.finishedAt };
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
  heartbeat: HeartbeatReading | null = null,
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
  return { jobs, access: buildAccessView(accessRows), safety: buildSafetyView(heartbeat), tradingEnabled: false };
}

const UNAVAILABLE = "unavailable";
const SAFETY_KEYS = ["equity", "cash", "maxMarginMultiplier", "noShorting", "status"] as const;
const THOUSANDS = /\B(?=(\d{3})+(?!\d))/g;

/** Exact decimal formatting: half up to cents, thousands separators, never a float. */
function formatMoney(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") return UNAVAILABLE;
  let d: Decimal;
  try {
    d = new Decimal(value);
  } catch {
    return UNAVAILABLE;
  }
  if (!d.isFinite()) return UNAVAILABLE;
  const fixed = d.toFixed(2, Decimal.ROUND_HALF_UP);
  const negative = fixed.startsWith("-");
  const [whole, cents] = (negative ? fixed.slice(1) : fixed).split(".");
  return `${negative ? "-" : ""}$${whole.replace(THOUSANDS, ",")}.${cents}`;
}

const text = (v: unknown): string => (typeof v === "string" && v !== "" ? v.slice(0, 40) : UNAVAILABLE);

/** Pure: only the whitelisted stats keys are read; any other key is dropped. Null without an ok heartbeat. */
export function buildSafetyView(heartbeat: HeartbeatReading | null): SafetyView | null {
  if (heartbeat === null) return null;
  const { stats, finishedAt } = heartbeat;
  // An ok heartbeat from before the readback existed carries none of the safety keys: no panel data.
  if (!SAFETY_KEYS.some((k) => k in stats)) return null;
  return {
    equity: formatMoney(stats.equity),
    cash: formatMoney(stats.cash),
    maxMarginMultiplier: text(stats.maxMarginMultiplier),
    noShorting: typeof stats.noShorting === "boolean" ? stats.noShorting : null,
    accountStatus: text(stats.status),
    asOf: finishedAt.toISOString(),
    asOfEt: `${format(finishedAt, "yyyy-MM-dd HH:mm", { in: tz(ET) })} ET`,
    asOfIst: `${format(finishedAt, "yyyy-MM-dd HH:mm", { in: tz(IST) })} IST`,
  };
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
