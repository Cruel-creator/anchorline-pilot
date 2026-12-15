import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { jobRuns } from "@/db/tables";

export type RunSource = "schedule" | "manual";
export type FinalStatus = "ok" | "error" | "skipped_locked" | "skipped_closed" | "skipped_stale";

export interface InsertRunInput {
  job: string;
  scheduleName: string | null;
  executionId: string;
  source: RunSource;
  scheduledAt: Date | null;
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
          status: "running",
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
  };
}
