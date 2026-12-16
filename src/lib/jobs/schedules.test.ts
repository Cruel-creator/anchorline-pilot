import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HOBBY_RUN_CAP,
  JOB_SCHEDULES,
  RUN_BUDGET_LIMIT,
  SCHEDULE_TIMEZONE,
  assertHobbyCadence,
  jobOptsFor,
  worstCaseMonthlyRuns,
  type JobSchedule,
} from "./schedules";

const root = process.cwd();
type VercelSchedule = { schedule: string; timezone: string; path: string; requestMethod: string };
const vercel = JSON.parse(readFileSync(resolve(root, "vercel.json"), "utf8")) as {
  schedules: Record<string, VercelSchedule>;
  crons?: unknown;
};

const NAMES = [
  "heartbeat",
  "research-tick",
  "trade-tick",
  "reconcile-close",
  "post-close-wrap",
  "daily-report",
  "daily-report-catchup",
  "weekly-summary",
];

const entry = (cron: string): JobSchedule => ({
  name: "x",
  job: "x",
  path: "/api/jobs/x",
  cron,
  guard: "none",
  lock: "lock:x",
  maxStaleMs: 1_800_000,
});

describe("schedules and vercel.json parity", () => {
  it("defines exactly the eight permanent schedule names in display order", () => {
    expect(JOB_SCHEDULES.map((s) => s.name)).toEqual(NAMES);
    expect(Object.keys(vercel.schedules)).toEqual(NAMES);
  });

  it("has the same cron, path, timezone and GET method in both places, and no legacy crons key", () => {
    expect(vercel.crons).toBeUndefined();
    for (const s of JOB_SCHEDULES) {
      const v = vercel.schedules[s.name];
      expect(v, s.name).toBeDefined();
      expect(v.schedule).toBe(s.cron);
      expect(v.path).toBe(s.path);
      expect(v.timezone).toBe(SCHEDULE_TIMEZONE);
      expect(v.timezone).toBe("America/New_York");
      expect(v.requestMethod).toBe("GET");
    }
  });

  it("maps every path to a route file with literal dynamic and maxDuration exports and a withJob call", () => {
    for (const path of new Set(JOB_SCHEDULES.map((s) => s.path))) {
      const file = resolve(root, "src/app", `${path.replace(/^\//, "")}/route.ts`);
      expect(existsSync(file), file).toBe(true);
      const src = readFileSync(file, "utf8");
      expect(src, path).toMatch(/export const dynamic\s*=\s*"force-dynamic"/);
      expect(src, path).toMatch(/export const maxDuration\s*=\s*300\b/);
      expect(src, path).toMatch(/export const GET\s*=\s*withJob\(/);
    }
  });

  it("gives each route the guard it is meant to have: market-open for trade-tick, session-day for the other new jobs", () => {
    expect(jobOptsFor("trade-tick").guard).toBe("market-open");
    for (const job of ["research-tick", "reconcile-close", "post-close-wrap", "daily-report"]) {
      expect(jobOptsFor(job).guard, job).toBe("session-day");
    }
    expect(jobOptsFor("heartbeat").guard).toBe("none");
    expect(jobOptsFor("weekly-summary").guard).toBe("none");
  });

  it("shares the trading lock across trade-tick, reconcile-close and post-close-wrap and the report lock across both report schedules", () => {
    const lock = (name: string) => JOB_SCHEDULES.find((s) => s.name === name)?.lock;
    expect(lock("trade-tick")).toBe("lock:trading");
    expect(lock("reconcile-close")).toBe("lock:trading");
    expect(lock("post-close-wrap")).toBe("lock:trading");
    expect(lock("daily-report")).toBe("lock:report");
    expect(lock("daily-report-catchup")).toBe("lock:report");
    expect(lock("weekly-summary")).toBe("lock:report");
    expect(JOB_SCHEDULES.find((s) => s.name === "daily-report-catchup")?.job).toBe("daily-report");
  });

  it("uses a 90 minute stale limit for the report jobs (daily and weekly) and 30 minutes for the rest", () => {
    for (const s of JOB_SCHEDULES) {
      expect(s.maxStaleMs, s.name).toBe(s.job === "daily-report" || s.job === "weekly-summary" ? 90 * 60_000 : 30 * 60_000);
    }
  });

  it("serves the daily-report catch-up and the main schedule from the same route file", () => {
    const paths = JOB_SCHEDULES.filter((s) => s.job === "daily-report").map((s) => s.path);
    expect(paths).toEqual(["/api/jobs/daily-report", "/api/jobs/daily-report"]);
  });
});

describe("worstCaseMonthlyRuns", () => {
  it("equals 2957 for the eight schedules in a 31-day month with 23 weekdays, under both limits", () => {
    const total = worstCaseMonthlyRuns(JOB_SCHEDULES, { days: 31, weekdays: 23 });
    expect(total).toBe(2957);
    expect(Number.isInteger(total)).toBe(true);
    expect(total).toBeLessThan(RUN_BUDGET_LIMIT);
    expect(RUN_BUDGET_LIMIT).toBe(3750);
    expect(total).toBeLessThan(HOBBY_RUN_CAP);
    expect(HOBBY_RUN_CAP).toBe(5000);
  });

  it("counts inclusive hour ranges (4-19 is 16 hours) and lists (0,30 is two minutes)", () => {
    expect(worstCaseMonthlyRuns([entry("0 4-19 * * 1-5")], { days: 31, weekdays: 23 })).toBe(16 * 23);
    expect(worstCaseMonthlyRuns([entry("0,30 8 * * 1-5")], { days: 31, weekdays: 23 })).toBe(2 * 23);
  });

  it("counts every day for a wildcard day-of-week and steps for */n", () => {
    expect(worstCaseMonthlyRuns([entry("0 * * * *")], { days: 31, weekdays: 23 })).toBe(24 * 31);
    expect(worstCaseMonthlyRuns([entry("*/15 * * * *")], { days: 30, weekdays: 22 })).toBe(96 * 30);
  });

  it("handles a ranged step like 0-30/10 and a single weekday", () => {
    expect(worstCaseMonthlyRuns([entry("0-30/10 12 * * 1")], { days: 31, weekdays: 23 })).toBe(4 * 5);
  });

  it("rejects a malformed cron instead of guessing", () => {
    expect(() => worstCaseMonthlyRuns([entry("0 * *")], { days: 31, weekdays: 23 })).toThrow();
    expect(() => worstCaseMonthlyRuns([entry("61 * * * *")], { days: 31, weekdays: 23 })).toThrow();
  });
});

describe("assertHobbyCadence", () => {
  it("fails a 5-minute and a 10-minute step and a wildcard minute", () => {
    expect(() => assertHobbyCadence("*/5 * * * *")).toThrow();
    expect(() => assertHobbyCadence("*/10 4-19 * * 1-5")).toThrow();
    expect(() => assertHobbyCadence("* * * * *")).toThrow();
  });

  it("passes a 15-minute step and the hourly and daily shapes", () => {
    expect(() => assertHobbyCadence("*/15 4-19 * * 1-5")).not.toThrow();
    expect(() => assertHobbyCadence("0 * * * *")).not.toThrow();
    expect(() => assertHobbyCadence("30 8 * * 1-5")).not.toThrow();
  });

  it("fails a list of minutes that fire closer than 15 minutes apart", () => {
    expect(() => assertHobbyCadence("0,10 * * * *")).toThrow();
    expect(() => assertHobbyCadence("0,15,30,45 * * * *")).not.toThrow();
  });

  it("passes for every JOB_SCHEDULES cron", () => {
    for (const s of JOB_SCHEDULES) expect(() => assertHobbyCadence(s.cron), s.name).not.toThrow();
  });
});
