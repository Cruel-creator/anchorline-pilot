import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { jobRuns, locks } from "@/db/tables";

export type RunSource = "schedule" | "manual";
export type FinalStatus = "ok" | "error" | "skipped_locked" | "skipped_closed" | "skipped_stale";

export interface InsertRunInput {
  job: string;
  scheduleName: string | null;
  executionId: string;
  source: RunSource;
  scheduledAt: Date | null;
  /** Initial status: "running" (default) or "skipped_stale" for a late delivery. */
  status?: "running" | "skipped_stale";
}

export interface FinishRunInput {
  status: FinalStatus;
  stats?: Record<string, unknown> | null;
  error?: string | null;
}

export interface JobStore {
  /** Inserts a running row. Returns the new id, or null when (job, executionId) already exists. */
  insertRun(input: InsertRunInput): Promise<string | null>;
  incrementDuplicate(job: string, executionId: string): Promise<void>;
  finishRun(id: string, input: FinishRunInput): Promise<void>;
  /** Takes the named lease for ttlSec seconds. True only when this holder got it. */
  acquireLease(name: string, holder: string, ttlSec: number): Promise<boolean>;
  /** Deletes the lease only when both name and holder match. */
  releaseLease(name: string, holder: string): Promise<void>;
}

/** Anything that can run a drizzle sql statement (the db or a transaction). */
export type SqlExecutor = Pick<NodePgDatabase, "execute">;

/**
 * One statement, safe through a pooled connection. A row comes back only when the lease was
 * free, or its expires_at is strictly earlier than now(): a lease expiring exactly now still blocks.
 */
export async function acquireLeaseOn(
  exec: SqlExecutor,
  name: string,
  holder: string,
  ttlSec: number,
): Promise<boolean> {
  const res = await exec.execute(sql`
    INSERT INTO locks (name, holder, acquired_at, expires_at)
    VALUES (${name}, ${holder}, now(), now() + (${ttlSec}::int * interval '1 second'))
    ON CONFLICT (name) DO UPDATE
      SET holder = EXCLUDED.holder,
          acquired_at = EXCLUDED.acquired_at,
          expires_at = EXCLUDED.expires_at
      WHERE locks.expires_at < now()
    RETURNING holder`);
  return res.rows.length > 0;
}

export function createPgJobStore(db: NodePgDatabase): JobStore {
  return {
    async insertRun(input) {
      const rows = await db
        .insert(jobRuns)
        .values({
          job: input.job,
          scheduleName: input.scheduleName,
          executionId: input.executionId,
          source: input.source,
          scheduledAt: input.scheduledAt,
          status: input.status ?? "running",
          finishedAt: input.status && input.status !== "running" ? sql`now()` : null,
        })
        .onConflictDoNothing({ target: [jobRuns.job, jobRuns.executionId] })
        .returning({ id: jobRuns.id });
      return rows[0]?.id ?? null;
    },
    async incrementDuplicate(job, executionId) {
      await db
        .update(jobRuns)
        .set({ duplicateCount: sql`${jobRuns.duplicateCount} + 1` })
        .where(and(eq(jobRuns.job, job), eq(jobRuns.executionId, executionId)));
    },
    async finishRun(id, input) {
      await db
        .update(jobRuns)
        .set({
          status: input.status,
          stats: input.stats ?? null,
          error: input.error ?? null,
          finishedAt: sql`now()`,
        })
        .where(eq(jobRuns.id, id));
    },
    acquireLease: (name, holder, ttlSec) => acquireLeaseOn(db, name, holder, ttlSec),
    async releaseLease(name, holder) {
      await db.delete(locks).where(and(eq(locks.name, name), eq(locks.holder, holder)));
    },
  };
}
