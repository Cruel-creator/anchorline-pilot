import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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

// Go/no-go evidence for the status page (D-13). One row per spike or verdict; details hold no secrets.
export const accessChecks = pgTable(
  "access_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    verdict: text("verdict").notNull(),
    details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("access_checks_kind_created_at_idx").on(t.kind, t.createdAt.desc()),
    check("access_checks_kind_ck", sql`${t.kind} in ('alpaca','alpaca-news','gmail','gemini','schedules')`),
    check("access_checks_verdict_ck", sql`${t.verdict} in ('go','no-go','partial')`),
  ],
);

// Lease lock (plan 01-12): a holder owns a name until expires_at.
export const locks = pgTable("locks", {
  name: text("name").primaryKey(),
  holder: text("holder").notNull(),
  acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

// Watermarks and coverage markers (news cursor, calendar:<year>).
export const cursors = pgTable("cursors", {
  name: text("name").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Cache of Alpaca calendar sessions (trading-day logic never uses date arithmetic).
export const tradingCalendar = pgTable("trading_calendar", {
  date: date("date").primaryKey(),
  openUtc: timestamp("open_utc", { withTimezone: true }).notNull(),
  closeUtc: timestamp("close_utc", { withTimezone: true }).notNull(),
  openLocal: text("open_local").notNull(),
  closeLocal: text("close_local").notNull(),
  earlyClose: boolean("early_close").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});

// Small key/value switches (kill switch, orders-enabled switch later).
export const systemFlags = pgTable("system_flags", {
  key: text("key").primaryKey(),
  value: jsonb("value"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});
