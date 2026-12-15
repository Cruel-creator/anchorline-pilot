import { asc, between, inArray, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { cursors, tradingCalendar } from "@/db/schema/ops";
import { fetchCalendarYear, type CalendarCapableClient, type CalendarPath, type RawDay } from "@/lib/alpaca/calendarSource";
import { toSession, type Session } from "./sessions";

// Whole-year cache of Alpaca sessions (FND-06). A cursors row calendar:<year> records coverage,
// so a missing date inside a covered year means a holiday, and a missing year means "not fetched".

type Db = Pick<ReturnType<typeof getDb>, "select" | "transaction">;

const cursorName = (year: number) => `calendar:${year}`;

export interface EnsureOptions {
  /** Test seam: replaces the Alpaca fetch for a year. */
  fetchYear?: (year: number) => Promise<RawDay[]>;
}

/** Fetches every year whose coverage cursor is absent and caches it, one transaction per year. */
export async function ensureCalendarYears(
  db: Db,
  alpaca: CalendarCapableClient,
  years: readonly number[],
  opts: EnsureOptions = {},
): Promise<void> {
  const names = years.map(cursorName);
  const have = new Set(
    (await db.select({ name: cursors.name }).from(cursors).where(inArray(cursors.name, names))).map((r) => r.name),
  );
  for (const year of years) {
    if (have.has(cursorName(year))) continue;
    let path: CalendarPath | "injected" = "injected";
    const days = opts.fetchYear
      ? await opts.fetchYear(year)
      : await fetchCalendarYear(alpaca, year, { onPath: (p) => (path = p) });
    const sessions = days.map((d) => ({ raw: d, session: toSession(d) }));
    if (sessions.length === 0) throw new Error(`CALENDAR_EMPTY: no sessions for ${year}`);
    const fetchedAt = new Date();
    await db.transaction(async (tx) => {
      await tx
        .insert(tradingCalendar)
        .values(
          sessions.map(({ raw, session }) => ({
            date: session.date,
            openUtc: session.openUtc,
            closeUtc: session.closeUtc,
            openLocal: raw.open,
            closeLocal: raw.close,
            earlyClose: session.earlyClose,
            fetchedAt,
          })),
        )
        .onConflictDoUpdate({
          target: tradingCalendar.date,
          set: {
            openUtc: sql`excluded.open_utc`,
            closeUtc: sql`excluded.close_utc`,
            openLocal: sql`excluded.open_local`,
            closeLocal: sql`excluded.close_local`,
            earlyClose: sql`excluded.early_close`,
            fetchedAt: sql`excluded.fetched_at`,
          },
        });
      await tx
        .insert(cursors)
        .values({ name: cursorName(year), value: { year, sessions: sessions.length, fetchedAt: fetchedAt.toISOString(), source: path } })
        .onConflictDoUpdate({
          target: cursors.name,
          set: { value: sql`excluded.value`, updatedAt: sql`now()` },
        });
    });
  }
}

/** Ordered sessions from `fromDate` to `toDate` inclusive (YYYY-MM-DD). Fails closed if a year is not cached. */
export async function loadSessions(db: Pick<Db, "select">, fromDate: string, toDate: string): Promise<Session[]> {
  const firstYear = Number(fromDate.slice(0, 4));
  const lastYear = Number(toDate.slice(0, 4));
  const needed: number[] = [];
  for (let y = firstYear; y <= lastYear; y += 1) needed.push(y);
  const covered = new Set(
    (await db.select({ name: cursors.name }).from(cursors).where(inArray(cursors.name, needed.map(cursorName)))).map((r) => r.name),
  );
  if (needed.some((y) => !covered.has(cursorName(y)))) throw new Error("CALENDAR_NOT_LOADED");
  const rows = await db
    .select()
    .from(tradingCalendar)
    .where(between(tradingCalendar.date, fromDate, toDate))
    .orderBy(asc(tradingCalendar.date));
  return rows.map((r) => ({
    date: r.date,
    openUtc: r.openUtc,
    closeUtc: r.closeUtc,
    earlyClose: r.earlyClose,
  }));
}

