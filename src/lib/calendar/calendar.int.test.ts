import { inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { cursors, tradingCalendar } from "@/db/schema/ops";
import { createScriptDb } from "@/db/client";
import { fetchCalendarYear, type CalendarCapableClient, type RawDay } from "@/lib/alpaca/calendarSource";
import { getAlpaca } from "@/lib/alpaca/client";
import { exitBySession } from "./exitBy";
import { FIXTURE_Q1_2026, FIXTURE_Q4_2026, buildFixtureSessions } from "./fixtures";
import { ensureCalendarYears, loadSessions } from "./repository";

// Part 1 runs against the real Neon database with a fake calendar source, inside a transaction that is
// always rolled back, so no fixture row can ever stand in for real Alpaca coverage.
// Part 2 (live Alpaca) runs only with ALPACA_LIVE_CALENDAR=1 and a valid paper key.

const NEVER_CALLED = {} as CalendarCapableClient;
const ROLLBACK = new Error("rollback-probe");
const handle = createScriptDb({ unpooled: true });
afterAll(() => handle.close());

// Whole-year fake: weekday rule plus the fixture exceptions. Only December and January are asserted.
const fakeYear = (year: number): RawDay[] => buildFixtureSessions(`${year}-01-01`, `${year}-12-31`);

async function inRolledBackTx(fn: (tx: Parameters<Parameters<typeof handle.db.transaction>[0]>[0]) => Promise<void>) {
  await expect(
    handle.db.transaction(async (tx) => {
      await tx.delete(cursors).where(inArray(cursors.name, ["calendar:2026", "calendar:2027", "calendar:2031"]));
      await tx.delete(tradingCalendar);
      await fn(tx);
      throw ROLLBACK;
    }),
  ).rejects.toBe(ROLLBACK);
}

describe("calendar cache on Neon (fake source, rolled back)", () => {
  it("caches whole years, writes coverage cursors and yields exit-by dates", async () => {
    await inRolledBackTx(async (tx) => {
      const calls: number[] = [];
      const fetchYear = async (y: number) => {
        calls.push(y);
        return fakeYear(y);
      };
      await ensureCalendarYears(tx as never, NEVER_CALLED, [2026, 2027], { fetchYear });
      expect(calls).toEqual([2026, 2027]);
      const cur = await tx.select().from(cursors).where(inArray(cursors.name, ["calendar:2026", "calendar:2027"]));
      expect(cur.map((c) => c.name).sort()).toEqual(["calendar:2026", "calendar:2027"]);

      const sessions = await loadSessions(tx as never, "2026-12-14", "2027-01-08");
      const dec24 = sessions.find((s) => s.date === "2026-12-24");
      expect(dec24?.closeUtc.toISOString()).toBe("2026-12-24T18:00:00.000Z");
      expect(dec24?.earlyClose).toBe(true);
      expect(sessions.some((s) => s.date === "2026-12-25")).toBe(false);
      expect(sessions.some((s) => s.date === "2027-01-01")).toBe(false);
      expect(exitBySession(sessions, "2026-12-23").date).toBe("2026-12-28");
      expect(exitBySession(sessions, "2026-12-24").date).toBe("2026-12-29");
      expect(exitBySession(sessions, "2026-12-31").date).toBe("2027-01-05");

      // Second call finds the cursors and does not fetch again.
      await ensureCalendarYears(tx as never, NEVER_CALLED, [2026, 2027], { fetchYear });
      expect(calls).toEqual([2026, 2027]);
    });
  });

  it("fails closed with CALENDAR_NOT_LOADED when a year in the range has no cursor", async () => {
    await inRolledBackTx(async (tx) => {
      await expect(loadSessions(tx as never, "2031-12-30", "2031-12-31")).rejects.toThrow("CALENDAR_NOT_LOADED");
    });
  });

  it("does not cache an empty year", async () => {
    await inRolledBackTx(async (tx) => {
      await expect(ensureCalendarYears(tx as never, NEVER_CALLED, [2031], { fetchYear: async () => [] })).rejects.toThrow(
        /CALENDAR_EMPTY/,
      );
      const cur = await tx.select().from(cursors).where(inArray(cursors.name, ["calendar:2031"]));
      expect(cur).toHaveLength(0);
    });
  });
});

describe.skipIf(process.env.ALPACA_LIVE_CALENDAR !== "1")("live Alpaca calendar (paper, read-only)", () => {
  const alpaca = () => getAlpaca();

  it("caches 2026 and 2027 and yields the exit-by dates, early close and holidays", async () => {
    await ensureCalendarYears(handle.db, alpaca(), [2026, 2027]);
    const cur = await handle.db.select().from(cursors).where(inArray(cursors.name, ["calendar:2026", "calendar:2027"]));
    expect(cur.map((c) => c.name).sort()).toEqual(["calendar:2026", "calendar:2027"]);
    const sessions = await loadSessions(handle.db, "2026-12-14", "2027-01-08");
    const dec24 = sessions.find((s) => s.date === "2026-12-24");
    expect(dec24?.closeUtc.toISOString()).toBe("2026-12-24T18:00:00.000Z");
    expect(dec24?.earlyClose).toBe(true);
    expect(sessions.some((s) => s.date === "2026-12-25")).toBe(false);
    expect(sessions.some((s) => s.date === "2027-01-01")).toBe(false);
    expect(exitBySession(sessions, "2026-12-23").date).toBe("2026-12-28");
    expect(exitBySession(sessions, "2026-12-24").date).toBe("2026-12-29");
    expect(exitBySession(sessions, "2026-12-31").date).toBe("2027-01-05");
  });

  it("fixtures equal the live calendar for both ranges", async () => {
    const y2026 = await fetchCalendarYear(alpaca(), 2026);
    const y2027 = await fetchCalendarYear(alpaca(), 2027);
    const live = [...y2026, ...y2027];
    const within = (a: string, b: string) => live.filter((d) => d.date >= a && d.date <= b);
    expect(within("2026-01-02", "2026-03-31")).toEqual(FIXTURE_Q1_2026);
    expect(within("2026-10-26", "2027-01-29")).toEqual(FIXTURE_Q4_2026);
  });
});
