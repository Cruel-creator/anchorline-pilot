import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

// Operations plane: one row per scheduled or manual job execution (FND-07).
export const jobRuns = pgTable(
  "job_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    job: text("job").notNull(),
    scheduleName: text("schedule_name"),
    executionId: text("execution_id").notNull(),
    source: text("source").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    status: text("status").notNull(),
    stats: jsonb("stats"),
    error: text("error"),
    duplicateCount: integer("duplicate_count").notNull().default(0),
  },
  (t) => [
    uniqueIndex("job_runs_job_execution_id_uq").on(t.job, t.executionId),
    index("job_runs_job_started_at_idx").on(t.job, t.startedAt.desc()),
    check(
      "job_runs_status_ck",
      sql`${t.status} in ('running','ok','error','skipped_locked','skipped_closed','skipped_stale')`,
    ),
    check("job_runs_source_ck", sql`${t.source} in ('schedule','manual')`),
  ],
);
