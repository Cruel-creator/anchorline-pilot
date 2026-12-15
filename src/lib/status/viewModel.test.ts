import { describe, expect, it } from "vitest";
import type { JobSchedule } from "@/lib/jobs/schedules";
import { buildAccessView, buildStatusView, type AccessRow, type RunRow } from "./viewModel";

const schedules: JobSchedule[] = [
  { name: "heartbeat", job: "heartbeat", path: "/api/jobs/heartbeat", cron: "0 * * * *", guard: "none", lock: "lock:heartbeat", maxStaleMs: 1_800_000 },
  { name: "news", job: "news", path: "/api/jobs/news", cron: "*/15 * * * *", guard: "none", lock: "lock:news", maxStaleMs: 1_800_000 },
  { name: "report", job: "report", path: "/api/jobs/report", cron: "0 8 * * *", guard: "none", lock: "lock:report", maxStaleMs: 1_800_000 },
];

const at = (iso: string) => new Date(iso);
const row = (over: Partial<RunRow> & Pick<RunRow, "job">): RunRow => ({
  scheduleName: over.job,
  status: "ok",
  source: "schedule",
  startedAt: at("2026-12-15T16:00:00Z"),
  finishedAt: at("2026-12-15T16:00:02Z"),
  ...over,
});

describe("buildStatusView", () => {
  it("returns schedules in JOB_SCHEDULES order for shuffled rows and drops unscheduled jobs", () => {
    const rows = [
      row({ job: "report" }),
      row({ job: "test:runner", scheduleName: null }),
      row({ job: "heartbeat" }),
      row({ job: "news" }),
    ];
    const view = buildStatusView(rows, schedules);
    expect(view.jobs.map((j) => j.schedule)).toEqual(["heartbeat", "news", "report"]);
    expect(JSON.stringify(view)).not.toContain("test:runner");
    expect(view.tradingEnabled).toBe(false);
  });

  it("shows not-run-yet entries for schedules without rows", () => {
    const view = buildStatusView([row({ job: "heartbeat" })], schedules);
    expect(view.jobs[1]).toEqual({
      schedule: "news",
      status: null,
      finishedAt: null,
      finishedEt: null,
      finishedIst: null,
      source: null,
    });
  });

  it("shows a manual row (null schedule_name) when it is newer than the scheduled row", () => {
    const rows = [
      row({ job: "heartbeat", status: "ok", startedAt: at("2026-12-15T16:00:00Z"), finishedAt: at("2026-12-15T16:00:01Z") }),
      row({
        job: "heartbeat",
        scheduleName: null,
        source: "manual",
        status: "error",
        startedAt: at("2026-12-15T16:30:00Z"),
        finishedAt: at("2026-12-15T16:30:01Z"),
      }),
    ];
    const hb = buildStatusView(rows, schedules).jobs[0];
    expect(hb.source).toBe("manual");
    expect(hb.status).toBe("error");
  });

  it("does not show an older manual row over a newer scheduled row", () => {
    const rows = [
      row({ job: "heartbeat", scheduleName: null, source: "manual", startedAt: at("2026-12-15T15:00:00Z") }),
      row({ job: "heartbeat", startedAt: at("2026-12-15T16:00:00Z"), finishedAt: at("2026-12-15T16:00:02Z") }),
    ];
    const hb = buildStatusView(rows, schedules).jobs[0];
    expect(hb.source).toBe("schedule");
    expect(hb.finishedAt).toBe("2026-12-15T16:00:02.000Z");
  });

  it("formats finish times in New York and Kolkata", () => {
    const hb = buildStatusView([row({ job: "heartbeat" })], schedules).jobs[0];
    expect(hb.finishedEt).toBe("2026-12-15 11:00 ET");
    expect(hb.finishedIst).toBe("2026-12-15 21:30 IST");
  });

  it("reports a running row with no finish time", () => {
    const hb = buildStatusView([row({ job: "heartbeat", status: "running", finishedAt: null })], schedules).jobs[0];
    expect(hb.status).toBe("running");
    expect(hb.finishedAt).toBeNull();
    expect(hb.finishedEt).toBeNull();
  });

  it("never serialises execution_id, stats, error or an email address, even when rows carry them", () => {
    const dirty = {
      ...row({ job: "heartbeat" }),
      executionId: "manual:3f2c7b9e-0000-0000-0000-000000000000",
      stats: { secret: "tok_abc" },
      error: "boom for owner@example.com",
    } as unknown as RunRow;
    const json = JSON.stringify(buildStatusView([dirty], schedules));
    expect(json).not.toMatch(/execution|stats|error|manual:|tok_abc/i);
    expect(json).not.toMatch(/@/);
  });
});

const acc = (over: Partial<AccessRow> & Pick<AccessRow, "kind">): AccessRow => ({
  verdict: "go",
  createdAt: at("2026-12-15T10:00:00Z"),
  ...over,
});

describe("access panel view", () => {
  it("returns the five kinds in ACCESS_KINDS order for shuffled input", () => {
    const view = buildAccessView([acc({ kind: "schedules" }), acc({ kind: "alpaca" }), acc({ kind: "gemini" })]);
    expect(view.map((a) => a.kind)).toEqual(["alpaca", "alpaca-news", "gmail", "gemini", "schedules"]);
  });

  it("shows not run for kinds without a row", () => {
    const view = buildAccessView([acc({ kind: "gemini", verdict: "partial" })]);
    expect(view.find((a) => a.kind === "gmail")).toEqual({
      kind: "gmail",
      verdict: "not run",
      checkedAt: null,
      checkedEt: null,
      checkedIst: null,
    });
    expect(view.find((a) => a.kind === "gemini")?.verdict).toBe("partial");
  });

  it("keeps only the newest row per kind", () => {
    const view = buildAccessView([
      acc({ kind: "gmail", verdict: "no-go", createdAt: at("2026-12-15T09:00:00Z") }),
      acc({ kind: "gmail", verdict: "go", createdAt: at("2026-12-15T11:00:00Z") }),
      acc({ kind: "gmail", verdict: "partial", createdAt: at("2026-12-15T10:00:00Z") }),
    ]);
    const gmail = view.find((a) => a.kind === "gmail");
    expect(gmail?.verdict).toBe("go");
    expect(gmail?.checkedAt).toBe("2026-12-15T11:00:00.000Z");
    expect(gmail?.checkedEt).toBe("2026-12-15 06:00 ET");
    expect(gmail?.checkedIst).toBe("2026-12-15 16:30 IST");
  });

  it("ignores rows with an unknown kind or verdict", () => {
    const view = buildAccessView([acc({ kind: "bogus" }), acc({ kind: "alpaca", verdict: "weird" })]);
    expect(view.every((a) => a.verdict === "not run")).toBe(true);
  });

  it("never carries details, even when the input rows have them", () => {
    const secretish = "detail-value-should-not-appear";
    const rows = [{ ...acc({ kind: "alpaca" }), details: { note: secretish } }] as unknown as AccessRow[];
    const view = buildStatusView([], schedules, rows);
    const json = JSON.stringify(view);
    expect(json).not.toContain(secretish);
    expect(json).not.toContain("details");
    expect(Object.keys(view.access[0]).sort()).toEqual(["checkedAt", "checkedEt", "checkedIst", "kind", "verdict"]);
  });

  it("buildStatusView returns access rows next to jobs", () => {
    const view = buildStatusView([], schedules, [acc({ kind: "schedules" })]);
    expect(view.access).toHaveLength(5);
    expect(view.access[4].verdict).toBe("go");
  });
});

describe("account safety view", () => {
  const reading = (stats: Record<string, unknown>, finishedAt = at("2026-12-15T16:00:02Z")) => ({ stats, finishedAt });
  const goodStats = {
    multiplier: "1",
    maxMarginMultiplier: "1",
    noShorting: true,
    cash: "1234.5",
    equity: "100000.005",
    status: "ACTIVE",
    tradingBlocked: false,
  };

  it("is null when there is no ok heartbeat", () => {
    expect(buildStatusView([], schedules, [], null).safety).toBeNull();
    expect(buildStatusView([], schedules).safety).toBeNull();
  });

  it("is null for an ok heartbeat from before the readback existed (no safety keys)", () => {
    expect(buildStatusView([], schedules, [], reading({ heartbeat: true })).safety).toBeNull();
  });

  it("exposes only the whitelisted keys, formatted with decimal.js and no float rounding", () => {
    const safety = buildStatusView([], schedules, [], reading({ ...goodStats, apiKey: "tok_leak", error: "boom" })).safety;
    expect(safety).toEqual({
      equity: "$100,000.01",
      cash: "$1,234.50",
      maxMarginMultiplier: "1",
      noShorting: true,
      accountStatus: "ACTIVE",
      asOf: "2026-12-15T16:00:02.000Z",
      asOfEt: "2026-12-15 11:00 ET",
      asOfIst: "2026-12-15 21:30 IST",
    });
    const json = JSON.stringify(safety);
    expect(json).not.toMatch(/tok_leak|boom|apiKey|tradingBlocked|multiplier\"/);
  });

  it("rounds half up on exact decimal strings, including negatives and large values", () => {
    const money = (cash: string, equity: string) =>
      buildStatusView([], schedules, [], reading({ ...goodStats, cash, equity })).safety;
    expect(money("0.005", "1.005")?.equity).toBe("$1.01");
    expect(money("0.005", "1.005")?.cash).toBe("$0.01");
    expect(money("-1234.565", "1234567890.125")?.cash).toBe("-$1,234.57");
    expect(money("0", "1234567890.125")?.equity).toBe("$1,234,567,890.13");
  });

  it("shows unavailable for a missing, non-numeric or wrongly typed money field instead of throwing", () => {
    const safety = buildStatusView([], schedules, [], reading({ ...goodStats, cash: "abc", equity: 5 })).safety;
    expect(safety?.cash).toBe("unavailable");
    expect(safety?.equity).toBe("unavailable");
    const missing = buildStatusView([], schedules, [], reading({ maxMarginMultiplier: "1" })).safety;
    expect(missing?.cash).toBe("unavailable");
    expect(missing?.noShorting).toBeNull();
    expect(missing?.accountStatus).toBe("unavailable");
  });

  it("does not let a tampered flag type through as a boolean", () => {
    const safety = buildStatusView([], schedules, [], reading({ ...goodStats, noShorting: "true" })).safety;
    expect(safety?.noShorting).toBeNull();
  });
});
