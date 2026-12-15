import type { RawDay } from "@/lib/alpaca/calendarSource";

// NYSE exceptions as data, used only to build test sessions offline. The integration test
// (RUN with a valid paper key) proves FIXTURE_Q1_2026 and FIXTURE_Q4_2026 equal Alpaca's live
// calendar; if they ever differ, the fixture is wrong, never Alpaca.
const CLOSED = new Set([
  "2026-01-01",
  "2026-01-19",
  "2026-02-16",
  "2026-11-26",
  "2026-12-25",
  "2027-01-01",
  "2027-01-18",
]);
const EARLY_1300 = new Set(["2026-11-27", "2026-12-24"]);

/** Weekdays from `start` to `end` inclusive (YYYY-MM-DD), minus closures, with early closes applied. */
export function buildFixtureSessions(start: string, end: string): RawDay[] {
  const out: RawDay[] = [];
  const last = Date.parse(`${end}T00:00:00Z`);
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= last; t += 86_400_000) {
    const d = new Date(t);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const date = d.toISOString().slice(0, 10);
    if (CLOSED.has(date)) continue;
    out.push({ date, open: "09:30", close: EARLY_1300.has(date) ? "13:00" : "16:00" });
  }
  return out;
}

export const FIXTURE_Q1_2026: RawDay[] = buildFixtureSessions("2026-01-02", "2026-03-31");
export const FIXTURE_Q4_2026: RawDay[] = buildFixtureSessions("2026-10-26", "2027-01-29");
