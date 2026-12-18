import { and, count, eq, gte, lte, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { jobRuns } from "@/db/schema/ops";
import { etDateOf } from "@/lib/public/format";
import { etDayStart } from "@/lib/dash/fmt";

export async function loadHistory(now: Date) {
  try {
    const today = etDateOf(now);
    const dates = Array.from({ length: 7 }, (_, i) =>
      new Date(Date.parse(today) - (6-i)*86400000).toISOString().slice(0,10)
    );
    const day = sql<string>`to_char(${jobRuns.startedAt} at time zone 'America/New_York', 'YYYY-MM-DD')`;
    const rows = await getDb().select({
      day, job: jobRuns.job, schedule: jobRuns.scheduleName, status: jobRuns.status, runs: count(),
    }).from(jobRuns).where(and(
      eq(jobRuns.source, "schedule"),
      gte(jobRuns.startedAt, etDayStart(dates[0])),
      lte(jobRuns.startedAt, now)
    )).groupBy(day, jobRuns.job, jobRuns.scheduleName, jobRuns.status);
    return dates.map(date => {
      const totals = { ok: 0, error: 0, skipped: 0, running: 0 };
      for (const row of rows) {
        if (row.day !== date) continue;
        if (row.status === "ok" || row.status === "error" || row.status === "running") totals[row.status] += row.runs;
        else if (row.status.startsWith("skipped_")) totals.skipped += row.runs;
      }
      return { date, ...totals, runs: rows.filter(r => r.day === date) };
    });
  } catch {
    return null;
  }
}
