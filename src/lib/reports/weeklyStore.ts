import { and, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { reports } from "@/db/tables";
import { safeErrorText } from "@/lib/redact";
import type { ReportDb } from "./facts";
import { STALE_BUILD_MS, type ReportRow } from "./store";

// Weekly summary rows in the shared reports table.
//
// LIMITATION (no schema change allowed in this slice): reports_kind_ck only admits 'pre_open' and
// 'post_close_wrap', so a kind of 'weekly' cannot be inserted. The weekly summary is stored under
// 'post_close_wrap' with report_date set to the SATURDAY after the week-ending Friday. Saturday is never a
// session, so it cannot collide with a real post-close wrap row, and the pre-open archive never sees it.
// When a migration adds 'weekly' to the check, flip WEEKLY_ROW_KIND to "weekly" and weeklyRowDate to the identity.
export const WEEKLY_ROW_KIND = "post_close_wrap";

/** The reports.report_date for a week ending on weekEnd (a Friday, or the last session of a short week). */
export function weeklyRowDate(weekEnd: string): string {
  return new Date(new Date(`${weekEnd}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
}

/** The week-end date a weekly row stands for. */
export function weekEndOfRowDate(rowDate: string): string {
  return new Date(new Date(`${rowDate}T12:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
}

export async function loadWeeklyRow(db: Pick<ReportDb, "select">, weekEnd: string): Promise<ReportRow | null> {
  const [row] = await db
    .select()
    .from(reports)
    .where(and(eq(reports.reportDate, weeklyRowDate(weekEnd)), eq(reports.kind, WEEKLY_ROW_KIND)))
    .limit(1);
  return row ?? null;
}

/** Week-end dates of stored weekly summaries, newest first. */
export async function listWeeklyWeekEnds(db: Pick<ReportDb, "select">, limit = 12): Promise<string[]> {
  const rows = await db
    .select({ d: reports.reportDate })
    .from(reports)
    .where(and(eq(reports.kind, WEEKLY_ROW_KIND), ne(reports.status, "building"), isNotNull(reports.factPack), sql`extract(isodow from ${reports.reportDate}) = 6`))
    .orderBy(desc(reports.reportDate))
    .limit(limit);
  return rows.map((r) => weekEndOfRowDate(r.d));
}

export interface WeeklyBuilt {
  factPack: unknown;
  text: string;
  html: string;
}

export type WeeklyOutcome = "built" | "existing" | "building_elsewhere";

/** Claim-by-insert, build once, store; the same protocol as the pre-open store. */
export async function ensureWeekly(
  db: ReportDb,
  now: Date,
  weekEnd: string,
  build: () => Promise<WeeklyBuilt>,
): Promise<{ outcome: WeeklyOutcome; row: ReportRow }> {
  const date = weeklyRowDate(weekEnd);
  const buildInto = async (id: string): Promise<ReportRow> => {
    try {
      const b = await build();
      const [row] = await db
        .update(reports)
        .set({ factPack: b.factPack, bodyText: b.text, bodyHtml: b.html, status: "ready", lastError: null, updatedAt: now })
        .where(and(eq(reports.id, id), eq(reports.status, "building")))
        .returning();
      if (row) return row;
      const [cur] = await db.select().from(reports).where(eq(reports.id, id));
      return cur;
    } catch (err) {
      await db
        .update(reports)
        .set({ status: "failed", lastError: safeErrorText(err), updatedAt: now })
        .where(and(eq(reports.id, id), eq(reports.status, "building")));
      throw err;
    }
  };

  const claimed = await db
    .insert(reports)
    .values({ reportDate: date, kind: WEEKLY_ROW_KIND, status: "building", updatedAt: now })
    .onConflictDoNothing({ target: [reports.reportDate, reports.kind] })
    .returning({ id: reports.id });
  if (claimed[0]) return { outcome: "built", row: await buildInto(claimed[0].id) };

  const [existing] = await db.select().from(reports).where(and(eq(reports.reportDate, date), eq(reports.kind, WEEKLY_ROW_KIND))).limit(1);
  if (!existing) throw new Error("REPORT_CLAIM_LOST: row vanished between claim and load");
  const stale = existing.status === "building" && now.getTime() - existing.updatedAt.getTime() > STALE_BUILD_MS;
  const rebuildable = existing.status === "failed" && existing.factPack === null;
  if (stale || rebuildable) {
    const guard = stale
      ? and(eq(reports.id, existing.id), eq(reports.status, "building"), sql`date_trunc('milliseconds', ${reports.updatedAt}) = ${existing.updatedAt.toISOString()}::timestamptz`)
      : and(eq(reports.id, existing.id), eq(reports.status, "failed"), isNull(reports.factPack));
    const won = await db.update(reports).set({ status: "building", updatedAt: now }).where(guard).returning({ id: reports.id });
    if (won[0]) return { outcome: "built", row: await buildInto(existing.id) };
    const [cur] = await db.select().from(reports).where(eq(reports.id, existing.id));
    return { outcome: cur.status === "building" ? "building_elsewhere" : "existing", row: cur };
  }
  return { outcome: existing.status === "building" ? "building_elsewhere" : "existing", row: existing };
}
