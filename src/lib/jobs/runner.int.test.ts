import { randomUUID } from "node:crypto";
import { like, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/jobs/heartbeat/route";
import { closeDb, createScriptDb } from "@/db/client";
import { jobRuns, locks } from "@/db/tables";
import type { MarketGuard } from "./marketGuard";
import { acquireLeaseOn, createPgJobStore } from "./store";
import { withJob, type JobDeps } from "./withJob";

// Real Neon through .env.local. Every execution id starts with "test:", every job and lock name
// with "test:", and everything is cleaned up afterwards.
const script = createScriptDb();
const store = createPgJobStore(script.db);

function req(headers: Record<string, string>) {
  return new Request("http://localhost/api/jobs/heartbeat", { method: "GET", headers });
}
const SECRET = () => process.env.CRON_SECRET as string;
const bearer = () => ({ authorization: `Bearer ${SECRET()}` });
const tid = () => `test:${randomUUID()}`;

async function rowsFor(job: string, executionId: string) {
  const all = await script.db.select().from(jobRuns).where(like(jobRuns.executionId, "test:%"));
  return all.filter((r) => r.job === job && r.executionId === executionId);
}

function deps(guard: Partial<MarketGuard> = {}): JobDeps {
  return {
    getCronSecret: () => SECRET(),
    store,
    clock: { now: () => new Date() },
    uuid: () => randomUUID(),
    marketGuard: () => ({
      isSessionDay: async () => true,
      isMarketOpen: async () => true,
      ...guard,
    }),
  };
}

afterAll(async () => {
  await script.db.delete(jobRuns).where(like(jobRuns.job, "test:%"));
  await script.db.delete(jobRuns).where(like(jobRuns.executionId, "test:%"));
  await script.db.delete(locks).where(like(locks.name, "test:%"));
  const left = await script.db.execute(sql`select
    (select count(*) from job_runs where job like 'test:%' or execution_id like 'test:%')::int as runs,
    (select count(*) from locks where name like 'test:%')::int as locks`);
  expect(left.rows[0]).toEqual({ runs: 0, locks: 0 });
  await script.close();
  await closeDb();
});

describe("job route against the real database", () => {
  // The heartbeat handler reads the Alpaca account (a valid paper key is not guaranteed here), so the
  // ok and duplicate path runs a test job through the real store; the 401 paths use the real route.
  it("writes one ok row for an authorised delivery, and de-dupes a repeat ce-id", async () => {
    const job = tid();
    const handle = withJob(job, async () => ({ heartbeat: true }), { guard: "none", lock: tid() }, deps());
    const ceId = tid();
    const first = await handle(req({ ...bearer(), "ce-id": ceId }));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: "ok", job });

    let rows = await rowsFor(job, ceId);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("ok");
    expect(rows[0].source).toBe("schedule");
    expect(rows[0].finishedAt).not.toBeNull();
    expect(rows[0].scheduledAt).toBeNull();
    expect(rows[0].duplicateCount).toBe(0);

    const second = await handle(req({ ...bearer(), "ce-id": ceId }));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ status: "duplicate", job });

    rows = await rowsFor(job, ceId);
    expect(rows).toHaveLength(1);
    expect(rows[0].duplicateCount).toBe(1);
  });

  it("answers 401 with no new row when Authorization is missing", async () => {
    const ceId = tid();
    const res = await GET(req({ "ce-id": ceId }));
    expect(res.status).toBe(401);
    expect(await rowsFor("heartbeat", ceId)).toHaveLength(0);
  });

  it("answers 401 with no new row for a wrong bearer", async () => {
    const ceId = tid();
    const res = await GET(req({ authorization: "Bearer wrong", "ce-id": ceId }));
    expect(res.status).toBe(401);
    expect(await rowsFor("heartbeat", ceId)).toHaveLength(0);
  });
});

describe("runner lease, de-dupe, stale and guard on the real database", () => {
  it("(a) refuses an overlapping run, then lets the next run through", async () => {
    const job = tid();
    const lock = tid();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    let handlerCalls = 0;
    const slow = withJob(
      job,
      async () => {
        handlerCalls += 1;
        started();
        await gate;
        return { done: true };
      },
      { guard: "none", lock },
      deps(),
    );
    let bCalls = 0;
    const other = withJob(job, async () => ((bCalls += 1), {}), { guard: "none", lock }, deps());

    const a = slow(req({ ...bearer(), "ce-id": tid() }));
    await startedP;

    const bId = tid();
    const b = await other(req({ ...bearer(), "ce-id": bId }));
    expect(b.status).toBe(200);
    expect(await b.json()).toEqual({ status: "skipped_locked", job });
    expect(bCalls).toBe(0);
    expect((await rowsFor(job, bId))[0].status).toBe("skipped_locked");

    release();
    const aRes = await a;
    expect(await aRes.json()).toEqual({ status: "ok", job });
    expect(handlerCalls).toBe(1);

    const cId = tid();
    const c = await other(req({ ...bearer(), "ce-id": cId }));
    expect(await c.json()).toEqual({ status: "ok", job });
    expect(bCalls).toBe(1);
    expect((await script.db.select().from(locks)).filter((l) => l.name === lock)).toHaveLength(0);
  });

  it("(b) two concurrent calls with the same ce-id give one ok and one duplicate", async () => {
    const job = tid();
    let calls = 0;
    const handle = withJob(job, async () => ((calls += 1), {}), { guard: "none", lock: tid() }, deps());
    const ceId = tid();
    const [r1, r2] = await Promise.all([
      handle(req({ ...bearer(), "ce-id": ceId })),
      handle(req({ ...bearer(), "ce-id": ceId })),
    ]);
    const statuses = [(await r1.json()).status, (await r2.json()).status].sort();
    expect(statuses).toEqual(["duplicate", "ok"]);
    expect(calls).toBe(1);
    const rows = await rowsFor(job, ceId);
    expect(rows).toHaveLength(1);
    expect(rows[0].duplicateCount).toBe(1);
  });

  it("(c) skips a delivery scheduled two hours ago without running the handler", async () => {
    const job = tid();
    let calls = 0;
    const handle = withJob(job, async () => ((calls += 1), {}), { guard: "none", lock: tid() }, deps());
    const ceId = tid();
    const scheduledAt = new Date(Date.now() - 2 * 3600_000).toISOString();
    const res = await handle(req({ ...bearer(), "ce-id": ceId, "ce-vssscheduledat": scheduledAt }));
    expect(await res.json()).toEqual({ status: "skipped_stale", job });
    expect(calls).toBe(0);
    const rows = await rowsFor(job, ceId);
    expect(rows[0].status).toBe("skipped_stale");
    expect(rows[0].finishedAt).not.toBeNull();
  });

  it("(d) a closed market records skipped_closed; a throwing guard answers 503 and fails closed", async () => {
    const job = tid();
    let calls = 0;
    const closed = withJob(
      job,
      async () => ((calls += 1), {}),
      { guard: "market-open", lock: tid() },
      deps({ isMarketOpen: async () => false }),
    );
    const closedId = tid();
    const res = await closed(req({ ...bearer(), "ce-id": closedId }));
    expect(await res.json()).toEqual({ status: "skipped_closed", job });
    expect((await rowsFor(job, closedId))[0].status).toBe("skipped_closed");

    const broken = withJob(
      job,
      async () => ((calls += 1), {}),
      { guard: "session-day", lock: tid() },
      deps({
        isSessionDay: async () => {
          throw new Error("clock offline");
        },
      }),
    );
    const brokenId = tid();
    const res2 = await broken(req({ ...bearer(), "ce-id": brokenId }));
    expect(res2.status).toBe(503);
    expect(await res2.json()).toEqual({ status: "error", job });
    const row = (await rowsFor(job, brokenId))[0];
    expect(row.status).toBe("error");
    expect(row.error).toContain("MARKET_GUARD_UNAVAILABLE: ");
    expect(calls).toBe(0);
  });

  it("(e) a lease is taken over only when expires_at is strictly earlier than now()", async () => {
    const name = tid();
    await expect(
      script.db.transaction(async (tx) => {
        await tx.insert(locks).values({ name, holder: "first", expiresAt: sql`now()` });
        expect(await acquireLeaseOn(tx, name, "second", 60)).toBe(false);
        await tx.update(locks).set({ expiresAt: sql`now() - interval '1 millisecond'` });
        expect(await acquireLeaseOn(tx, name, "third", 60)).toBe(true);
        const [row] = (await tx.select().from(locks)).filter((l) => l.name === name);
        expect(row.holder).toBe("third");
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect((await script.db.select().from(locks)).filter((l) => l.name === name)).toHaveLength(0);
  });

  it("(f) a handler that throws still releases the lease", async () => {
    const job = tid();
    const lock = tid();
    const boom = withJob(
      job,
      async () => {
        throw new Error("handler failed");
      },
      { guard: "none", lock },
      deps(),
    );
    const res = await boom(req({ ...bearer(), "ce-id": tid() }));
    expect(res.status).toBe(500);
    expect((await script.db.select().from(locks)).filter((l) => l.name === lock)).toHaveLength(0);

    let calls = 0;
    const next = withJob(job, async () => ((calls += 1), {}), { guard: "none", lock }, deps());
    const res2 = await next(req({ ...bearer(), "ce-id": tid() }));
    expect(await res2.json()).toEqual({ status: "ok", job });
    expect(calls).toBe(1);
  });

  it("(g) an open guard runs the handler with ordersEnabled false and stores its stats", async () => {
    const job = tid();
    let seen: unknown;
    const handle = withJob(
      job,
      async (ctx) => {
        seen = ctx.ordersEnabled;
        return { checked: 1 };
      },
      { guard: "session-day", lock: tid() },
      deps({ isSessionDay: async () => true }),
    );
    const ceId = tid();
    const res = await handle(req({ ...bearer(), "ce-id": ceId }));
    expect(await res.json()).toEqual({ status: "ok", job });
    expect(seen).toBe(false);
    const row = (await rowsFor(job, ceId))[0];
    expect(row.status).toBe("ok");
    expect(row.stats).toEqual({ checked: 1 });
  });
});
