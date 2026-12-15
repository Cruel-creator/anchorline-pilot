import { describe, expect, it } from "vitest";
import { buildFixtureSessions } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import { computeExitDates, dueExit, easternDate } from "./exits";

// Pure, offline. Sessions come from the Phase 1 fixtures (verified against Alpaca's live calendar in plan 01-09),
// never recomputed with weekday arithmetic. Times are written in UTC; the comment gives the Eastern wall clock.
const SESSIONS = buildFixtureSessions("2026-10-26", "2027-01-29").map(toSession);
const RULES = { exit_window_minutes: 60, exit_extra_attempts_minutes: 45 };

describe("computeExitDates", () => {
  it("entry 2026-12-22: deadline 12-24 (early close), planned 12-23", () => {
    const d = computeExitDates(SESSIONS, new Date("2026-12-22T15:00:00Z"), { hold_sessions: 2 });
    expect(d).toEqual({ entryDate: "2026-12-22", exitByDate: "2026-12-24", plannedExitDate: "2026-12-23" });
  });
  it("entry 2026-12-23: deadline skips the 25th holiday and the weekend: 12-28, planned 12-24", () => {
    const d = computeExitDates(SESSIONS, new Date("2026-12-23T15:00:00Z"), { hold_sessions: 2 });
    expect(d.exitByDate).toBe("2026-12-28");
    expect(d.plannedExitDate).toBe("2026-12-24");
  });
  it("entry 2026-12-31 rolls the year: deadline 2027-01-05", () => {
    const d = computeExitDates(SESSIONS, new Date("2026-12-31T15:00:00Z"), { hold_sessions: 2 });
    expect(d.exitByDate).toBe("2027-01-05");
    expect(d.plannedExitDate).toBe("2027-01-04");
  });
  it("a fill at 20:00 ET on the 23rd (01:00Z on the 24th) is still the 23rd", () => {
    expect(easternDate(new Date("2026-12-24T01:00:00Z"))).toBe("2026-12-23");
    const d = computeExitDates(SESSIONS, new Date("2026-12-24T01:00:00Z"), { hold_sessions: 2 });
    expect(d.entryDate).toBe("2026-12-23");
    expect(d.exitByDate).toBe("2026-12-28");
  });
  it("hold_sessions 3 makes planned equal the deadline; 1 makes it the entry date", () => {
    const three = computeExitDates(SESSIONS, new Date("2026-12-22T15:00:00Z"), { hold_sessions: 3 });
    expect(three.plannedExitDate).toBe(three.exitByDate);
    const one = computeExitDates(SESSIONS, new Date("2026-12-22T15:00:00Z"), { hold_sessions: 1 });
    expect(one.plannedExitDate).toBe("2026-12-22");
  });
  it("a hold_sessions above the hard maximum is clamped to 3", () => {
    const d = computeExitDates(SESSIONS, new Date("2026-12-22T15:00:00Z"), { hold_sessions: 9 });
    expect(d.plannedExitDate).toBe(d.exitByDate);
  });
  it("fails closed when the cached window does not reach session 3", () => {
    expect(() => computeExitDates(SESSIONS, new Date("2027-01-28T15:00:00Z"), { hold_sessions: 2 })).toThrow("CALENDAR_WINDOW_TOO_SHORT");
  });
});

const trade = (exitByDate: string | null, plannedExitDate: string | null) => ({ exitByDate, plannedExitDate });
const due = (t: ReturnType<typeof trade>, iso: string) => dueExit({ trade: t, now: new Date(iso), sessions: SESSIONS, rules: RULES });
const T = trade("2026-12-24", "2026-12-23"); // entered 2026-12-22

describe("dueExit", () => {
  it("planned day: not due at 14:59 ET, due at 15:00 with reason time and one attempt", () => {
    expect(due(T, "2026-12-23T19:59:00Z").due).toBe(false); // 14:59 ET
    const r = due(T, "2026-12-23T20:00:00Z"); // 15:00 ET
    expect(r).toMatchObject({ due: true, reason: "time", maxAttempts: 1, overdue: false });
  });
  it("planned day: three attempts from 45 minutes before the close (15:15 ET), one until then", () => {
    expect(due(T, "2026-12-23T20:14:00Z").maxAttempts).toBe(1); // 15:14
    expect(due(T, "2026-12-23T20:15:00Z").maxAttempts).toBe(3); // 15:15
    expect(due(T, "2026-12-23T20:59:00Z")).toMatchObject({ due: true, maxAttempts: 3, minutesToClose: 1 });
  });
  it("early-close planned day 2026-12-24: window opens at 12:00 ET, extra attempts from 12:15", () => {
    const early = trade("2026-12-28", "2026-12-24");
    expect(due(early, "2026-12-24T16:59:00Z").due).toBe(false); // 11:59 ET
    expect(due(early, "2026-12-24T17:00:00Z")).toMatchObject({ due: true, reason: "time", maxAttempts: 1 }); // 12:00 ET
    expect(due(early, "2026-12-24T17:14:00Z").maxAttempts).toBe(1);
    expect(due(early, "2026-12-24T17:15:00Z").maxAttempts).toBe(3); // 12:15 ET
  });
  it("deadline day: due from 09:45 ET with reason deadline and three attempts, not before, not before the open, not after the close", () => {
    expect(due(T, "2026-12-24T14:44:00Z").due).toBe(false); // 09:44 ET
    expect(due(T, "2026-12-24T14:45:00Z")).toMatchObject({ due: true, reason: "deadline", maxAttempts: 3, overdue: false }); // 09:45 ET
    expect(due(T, "2026-12-24T14:00:00Z").due).toBe(false); // 09:00 ET, before the open
    expect(due(T, "2026-12-24T17:59:00Z").due).toBe(true); // 12:59 ET, early close at 13:00
    expect(due(T, "2026-12-24T18:00:00Z").due).toBe(false); // 13:00 ET, at the close
  });
  it("the day before the planned day is never due", () => {
    const t = trade("2026-12-28", "2026-12-24");
    expect(due(t, "2026-12-23T20:30:00Z").due).toBe(false);
    expect(due(t, "2026-12-23T15:00:00Z").due).toBe(false);
  });
  it("a day after the planned day but before the deadline uses the same closing window", () => {
    const t = trade("2026-12-28", "2026-12-23");
    expect(due(t, "2026-12-24T16:30:00Z").due).toBe(false); // 11:30 ET on the early-close day
    expect(due(t, "2026-12-24T17:00:00Z")).toMatchObject({ due: true, reason: "time" }); // 12:00 ET
  });
  it("overdue: due from the open with reason overdue", () => {
    expect(due(T, "2026-12-28T14:29:00Z").due).toBe(false); // 09:29 ET
    expect(due(T, "2026-12-28T14:30:00Z")).toMatchObject({ due: true, reason: "overdue", overdue: true, maxAttempts: 3 }); // 09:30 ET
  });
  it("a trade with no exit_by_date is treated as overdue", () => {
    expect(due(trade(null, null), "2026-12-28T15:00:00Z")).toMatchObject({ due: true, reason: "overdue", overdue: true });
  });
  it("a weekend or a holiday is never due, even for an overdue trade", () => {
    expect(due(T, "2026-12-26T16:00:00Z").due).toBe(false); // Saturday
    expect(due(T, "2026-12-27T16:00:00Z").due).toBe(false); // Sunday
    expect(due(T, "2026-12-25T16:00:00Z").due).toBe(false); // Christmas
  });
  it("after the close is not due", () => {
    expect(due(T, "2026-12-23T21:00:00Z").due).toBe(false); // 16:00 ET
  });
  it("the window start is correct on both sides of the 2026-11-01 DST change", () => {
    const t = trade("2026-11-04", "2026-10-30");
    // Friday 2026-10-30 is EDT: close 16:00 = 20:00Z, window opens 15:00 = 19:00Z.
    expect(due(t, "2026-10-30T18:59:00Z").due).toBe(false);
    expect(due(t, "2026-10-30T19:00:00Z").due).toBe(true);
    // Monday 2026-11-02 is EST: close 16:00 = 21:00Z, window opens 15:00 = 20:00Z.
    const later = trade("2026-11-04", "2026-11-02");
    expect(due(later, "2026-11-02T19:59:00Z").due).toBe(false);
    expect(due(later, "2026-11-02T20:00:00Z").due).toBe(true);
  });
  it("reports minutes to the close, rounded up", () => {
    expect(due(T, "2026-12-23T20:00:30Z").minutesToClose).toBe(60);
  });
});
