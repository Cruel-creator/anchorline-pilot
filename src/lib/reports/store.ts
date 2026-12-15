import { and, desc, eq, isNull, isNotNull, ne, sql } from "drizzle-orm";
import { reports } from "@/db/tables";
import type { Session } from "@/lib/calendar/sessions";
import type { AccountReader } from "@/lib/public/account";
import { safeErrorText } from "@/lib/redact";
import { buildReportFacts, type ReportDb } from "./facts";
import { renderHtml, renderText } from "./render";

// One reports row per (report_date, kind), claimed by INSERT ... ON CONFLICT DO NOTHING and advanced only by
// compare-and-set updates (D-07, T-03-03). Nothing here sends anything: delivery is plan 03-03.

export const REPORT_KIND = "pre_open";
export const STALE_BUILD_MS = 600_000;

export type ReportRow = typeof reports.$inferSelect;
export type EnsureOutcome = "built" | "existing" | "building_elsewhere";

export interface EnsureDeps {
  db: ReportDb;
  reader: AccountReader;
  sessions: readonly Session[];
  now: Date;
  baseUrl: string;
}

export interface EnsureArgs {
  sessionDate: string;
  buildMode: "scheduled" | "script";
  includeTestRows?: boolean;
}

export async function loadReportRow(db: Pick<ReportDb, "select">, date: string, kind: string = REPORT_KIND): Promise<ReportRow | null> {
  const [row] = await db
    .select()
    .from(reports)
    .where(and(eq(reports.reportDate, date), eq(reports.kind, kind)))
    .limit(1);
  return row ?? null;
}

/** Newest pre-open report date that has a stored fact pack and is not still building; null when none. */
export async function latestReportDate(db: Pick<ReportDb, "select">): Promise<string | null> {
  const [row] = await db
    .select({ d: reports.reportDate })
    .from(reports)
    .where(and(eq(reports.kind, REPORT_KIND), ne(reports.status, "building"), isNotNull(reports.factPack)))
    .orderBy(desc(reports.reportDate))
    .limit(1);
  return row?.d ?? null;
}

async function buildInto(deps: EnsureDeps, args: EnsureArgs, id: string): Promise<ReportRow> {
  const { db, now } = deps;
  try {
    const facts = await buildReportFacts(
      { db, reader: deps.reader, sessions: deps.sessions, now },
      { sessionDate: args.sessionDate, buildMode: args.buildMode, includeTestRows: args.includeTestRows },
    );
    const renderOpts = { baseUrl: deps.baseUrl };
    const [row] = await db
      .update(reports)
      .set({
        factPack: facts,
        bodyText: renderText(facts, renderOpts),
        bodyHtml: renderHtml(facts, renderOpts),
        status: "ready",
        lastError: null,
        updatedAt: now,
      })
      .where(and(eq(reports.id, id), eq(reports.status, "building")))
      .returning();
    if (row) return row;
    // Someone else moved the row on while we built; their row wins and ours is dropped.
    const [current] = await db.select().from(reports).where(eq(reports.id, id));
    return current;
  } catch (err) {
    await db
      .update(reports)
      .set({ status: "failed", lastError: safeErrorText(err), updatedAt: now })
      .where(and(eq(reports.id, id), eq(reports.status, "building")));
    throw err;
  }
}

/**
 * Builds and stores the report for a session date exactly once. Claimed: build and store. Not claimed: a building
 * row older than STALE_BUILD_MS is reclaimed by exactly one caller; a failed row with no fact pack is rebuilt the
 * same way; anything else is returned untouched.
 */
export async function ensureReport(deps: EnsureDeps, args: EnsureArgs): Promise<{ outcome: EnsureOutcome; row: ReportRow }> {
  const { db, now } = deps;
  const claimed = await db
    .insert(reports)
    .values({ reportDate: args.sessionDate, kind: REPORT_KIND, status: "building", updatedAt: now })
    .onConflictDoNothing({ target: [reports.reportDate, reports.kind] })
    .returning({ id: reports.id });
  if (claimed[0]) {
    return { outcome: "built", row: await buildInto(deps, args, claimed[0].id) };
  }

  const existing = await loadReportRow(db, args.sessionDate);
  if (!existing) throw new Error("REPORT_CLAIM_LOST: row vanished between claim and load");

  const stale = existing.status === "building" && now.getTime() - existing.updatedAt.getTime() > STALE_BUILD_MS;
  const rebuildable = existing.status === "failed" && existing.factPack === null;
  if (stale || rebuildable) {
    const guard = stale
      ? and(
          eq(reports.id, existing.id),
          eq(reports.status, "building"),
          sql`date_trunc('milliseconds', ${reports.updatedAt}) = ${existing.updatedAt.toISOString()}::timestamptz`,
        )
      : and(eq(reports.id, existing.id), eq(reports.status, "failed"), isNull(reports.factPack));
    const won = await db.update(reports).set({ status: "building", updatedAt: now }).where(guard).returning({ id: reports.id });
    if (won[0]) return { outcome: "built", row: await buildInto(deps, args, existing.id) };
    const current = (await loadReportRow(db, args.sessionDate)) ?? existing;
    return { outcome: current.status === "building" ? "building_elsewhere" : "existing", row: current };
  }

  return { outcome: existing.status === "building" ? "building_elsewhere" : "existing", row: existing };
}
