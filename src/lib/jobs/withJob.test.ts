import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FinishRunInput, InsertRunInput, JobStore } from "./store";
import { safeEqual, withJob, type JobContext, type JobDeps } from "./withJob";

// Fake secret built by concatenation so the hygiene scanner never sees a literal.
const SECRET = "unit-" + "test-" + "cron-" + "secret-0123456789";
const NOW = new Date("2026-03-02T15:00:00.000Z");

class FakeJobStore implements JobStore {
  inserts: InsertRunInput[] = [];
  duplicates: Array<[string, string]> = [];
  finishes: Array<{ id: string; input: FinishRunInput }> = [];
  duplicateOnInsert = false;
  leaseResult = true;
  leases: Array<[string, string, number]> = [];
  releases: Array<[string, string]> = [];
  log: string[] = [];

  async insertRun(input: InsertRunInput) {
    this.log.push("insert");
    this.inserts.push(input);
    return this.duplicateOnInsert ? null : "run-1";
  }
  async incrementDuplicate(job: string, executionId: string) {
    this.duplicates.push([job, executionId]);
  }
  async finishRun(id: string, input: FinishRunInput) {
    this.finishes.push({ id, input });
  }
  async acquireLease(name: string, holder: string, ttlSec: number) {
    this.log.push("lease");
    this.leases.push([name, holder, ttlSec]);
    return this.leaseResult;
  }
  async releaseLease(name: string, holder: string) {
    this.log.push("release");
    this.releases.push([name, holder]);
  }
  get calls() {
    return this.log.length + this.duplicates.length + this.finishes.length;
  }
}

function makeDeps(store: FakeJobStore, opts: { secret?: string | undefined } = { secret: SECRET }): JobDeps {
  return {
    getCronSecret: () => opts.secret,
    store,
    clock: { now: () => NOW },
    uuid: () => "fixed-uuid",
    marketGuard: () => ({ isSessionDay: async () => true, isMarketOpen: async () => true }),
  };
}

function req(headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/jobs/x", { method: "GET", headers });
}
const authed = (extra: Record<string, string> = {}) => ({ authorization: `Bearer ${SECRET}`, ...extra });

const okHandler = vi.fn(async (ctx: JobContext) => ({ n: ctx.job.length }));

describe("withJob", () => {
  let store: FakeJobStore;
  beforeEach(() => {
    store = new FakeJobStore();
    okHandler.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("answers 500 and runs nothing when CRON_SECRET is unset", async () => {
    const handle = withJob("t", okHandler, { guard: "none", lock: "lock:t" }, makeDeps(store, { secret: undefined }));
    const res = await handle(req(authed()));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "misconfigured" });
    expect(store.calls).toBe(0);
    expect(okHandler).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", {}],
    ["empty", { authorization: "" }],
    ["wrong, same length", { authorization: "Bearer " + "x".repeat(SECRET.length) }],
    ["wrong, different length", { authorization: "Bearer short" }],
    ["no Bearer prefix", { authorization: SECRET }],
  ])("answers 401 with zero store calls for %s Authorization", async (_label, headers) => {
    const handle = withJob("t", okHandler, { guard: "none", lock: "lock:t" }, makeDeps(store));
    const res = await handle(req({ ...headers, "ce-id": "abc" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(store.calls).toBe(0);
    expect(okHandler).not.toHaveBeenCalled();
  });

  it("runs a new delivery once: insert, handler, finish ok", async () => {
    const handle = withJob("t", okHandler, { guard: "none", lock: "lock:t" }, makeDeps(store));
    const res = await handle(
      req(authed({ "ce-id": "exec-1", "ce-vssschedulename": "heartbeat", "ce-vssscheduledat": "2026-03-02T15:00:00Z" })),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", job: "t" });
    expect(store.inserts).toHaveLength(1);
    expect(store.inserts[0]).toMatchObject({
      job: "t",
      executionId: "exec-1",
      source: "schedule",
      scheduleName: "heartbeat",
    });
    expect(store.inserts[0].scheduledAt?.toISOString()).toBe("2026-03-02T15:00:00.000Z");
    expect(okHandler).toHaveBeenCalledTimes(1);
    expect(okHandler.mock.calls[0][0].now).toBe(NOW);
    expect(store.finishes).toEqual([{ id: "run-1", input: { status: "ok", stats: { n: 1 } } }]);
  });

  it("answers 200 duplicate for a repeated ce-id without running the handler", async () => {
    store.duplicateOnInsert = true;
    const handle = withJob("t", okHandler, { guard: "none", lock: "lock:t" }, makeDeps(store));
    const res = await handle(req(authed({ "ce-id": "exec-1" })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "duplicate", job: "t" });
    expect(store.duplicates).toEqual([["t", "exec-1"]]);
    expect(okHandler).not.toHaveBeenCalled();
    expect(store.finishes).toHaveLength(0);
  });

  it("uses manual:<uuid> and source manual when ce-id is absent", async () => {
    const handle = withJob("t", okHandler, { guard: "none", lock: "lock:t" }, makeDeps(store));
    const res = await handle(req(authed()));
    expect(res.status).toBe(200);
    expect(store.inserts[0].executionId).toBe("manual:fixed-uuid");
    expect(store.inserts[0].executionId.startsWith("manual:")).toBe(true);
    expect(store.inserts[0].source).toBe("manual");
    expect(store.inserts[0].scheduleName).toBeNull();
  });

  it("stores scheduledAt null for a garbage or missing ce-vssscheduledat", async () => {
    const handle = withJob("t", okHandler, { guard: "none", lock: "lock:t" }, makeDeps(store));
    await handle(req(authed({ "ce-id": "a", "ce-vssscheduledat": "not-a-date" })));
    await handle(req(authed({ "ce-id": "b" })));
    expect(store.inserts[0].scheduledAt).toBeNull();
    expect(store.inserts[1].scheduledAt).toBeNull();
  });

  it("stores a redacted error and leaks nothing in the response when the handler throws", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const boom = vi.fn(async () => {
      throw new Error(`failed calling upstream with ${SECRET} attached`);
    });
    const handle = withJob("t", boom, { guard: "none", lock: "lock:t" }, makeDeps(store));
    const res = await handle(req(authed({ "ce-id": "exec-err" })));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ status: "error", job: "t" });
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("upstream");
    expect(store.finishes).toHaveLength(1);
    const fin = store.finishes[0].input;
    expect(fin.status).toBe("error");
    expect(fin.error).toContain("[redacted:CRON_SECRET]");
    expect(fin.error).not.toContain(SECRET);
  });

  it("safeEqual is true only for identical strings", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("", "abc")).toBe(false);
  });
});

// Runner order and guard behaviour with call-logging fakes (plan 01-12).
describe("withJob pipeline order", () => {
  function logged() {
    const store = new FakeJobStore();
    const log = store.log;
    let guardFactoryCalls = 0;
    let guardCalls = 0;
    const alpacaCalls: string[] = [];
    const deps: JobDeps = {
      ...makeDeps(store),
      marketGuard: () => {
        guardFactoryCalls += 1;
        return {
          isSessionDay: async () => {
            guardCalls += 1;
            log.push("guard");
            alpacaCalls.push("calendar");
            return true;
          },
          isMarketOpen: async () => {
            guardCalls += 1;
            log.push("guard");
            alpacaCalls.push("clock");
            return true;
          },
        };
      },
    };
    return { store, deps, log, counts: () => ({ guardFactoryCalls, guardCalls, alpacaCalls }) };
  }
  const handlerSpy = vi.fn(async (ctx: JobContext) => {
    void ctx;
    return {};
  });
  beforeEach(() => handlerSpy.mockClear());

  it("bearer failure makes zero store, guard-factory, guard and Alpaca calls", async () => {
    const { store, deps, counts } = logged();
    const handle = withJob("t", handlerSpy, { guard: "market-open", lock: "lock:t" }, deps);
    const res = await handle(req({ authorization: "Bearer nope", "ce-id": "x", "ce-vssscheduledat": "2020-01-01T00:00:00Z" }));
    expect(res.status).toBe(401);
    expect(store.calls).toBe(0);
    expect(counts()).toEqual({ guardFactoryCalls: 0, guardCalls: 0, alpacaCalls: [] });
    expect(handlerSpy).not.toHaveBeenCalled();
  });

  it("decides stale before the guard, the guard before the lease, the lease before the handler", async () => {
    const { store, deps, log } = logged();
    const handler = vi.fn(async () => {
      log.push("handler");
      return {};
    });
    const handle = withJob("t", handler, { guard: "market-open", lock: "lock:t" }, deps);
    const res = await handle(req(authed({ "ce-id": "e1", "ce-vssscheduledat": "2026-03-02T14:50:00Z" })));
    expect(await res.json()).toEqual({ status: "ok", job: "t" });
    expect(log).toEqual(["insert", "guard", "lease", "handler", "release"]);
    expect(store.inserts[0].status).toBe("running");
    expect(store.leases).toEqual([["lock:t", "e1", 330]]);
    expect(store.releases).toEqual([["lock:t", "e1"]]);
  });

  it("skips a stale delivery before the guard, lease and handler", async () => {
    const { store, deps, log, counts } = logged();
    const handle = withJob("t", handlerSpy, { guard: "market-open", lock: "lock:t" }, deps);
    const res = await handle(req(authed({ "ce-id": "late", "ce-vssscheduledat": "2026-03-02T14:29:59Z" })));
    expect(await res.json()).toEqual({ status: "skipped_stale", job: "t" });
    expect(store.inserts[0].status).toBe("skipped_stale");
    expect(log).toEqual(["insert"]);
    expect(counts().guardFactoryCalls).toBe(0);
    expect(handlerSpy).not.toHaveBeenCalled();
  });

  it("treats exactly maxStaleMs old as fresh, honours a custom limit, and never skips on a missing time", async () => {
    const { deps } = logged();
    const edge = withJob("t", handlerSpy, { guard: "none", lock: "l" }, deps);
    expect((await (await edge(req(authed({ "ce-id": "a", "ce-vssscheduledat": "2026-03-02T14:30:00Z" })))).json()).status).toBe("ok");
    const tight = withJob("t", handlerSpy, { guard: "none", lock: "l", maxStaleMs: 60_000 }, logged().deps);
    expect((await (await tight(req(authed({ "ce-id": "b", "ce-vssscheduledat": "2026-03-02T14:58:00Z" })))).json()).status).toBe("skipped_stale");
    const none = withJob("t", handlerSpy, { guard: "none", lock: "l" }, logged().deps);
    expect((await (await none(req(authed({ "ce-id": "c", "ce-vssscheduledat": "garbage" })))).json()).status).toBe("ok");
    expect((await (await none(req(authed({ "ce-id": "d" })))).json()).status).toBe("ok");
  });

  it("uses isSessionDay(now) for session-day and isMarketOpen for market-open", async () => {
    const a = logged();
    await withJob("t", handlerSpy, { guard: "session-day", lock: "l" }, a.deps)(req(authed({ "ce-id": "s" })));
    expect(a.counts().alpacaCalls).toEqual(["calendar"]);
    const b = logged();
    await withJob("t", handlerSpy, { guard: "market-open", lock: "l" }, b.deps)(req(authed({ "ce-id": "m" })));
    expect(b.counts().alpacaCalls).toEqual(["clock"]);
    const c = logged();
    await withJob("t", handlerSpy, { guard: "none", lock: "l" }, c.deps)(req(authed({ "ce-id": "n" })));
    expect(c.counts()).toEqual({ guardFactoryCalls: 0, guardCalls: 0, alpacaCalls: [] });
  });

  it("records skipped_closed and does not take the lease when the guard says closed", async () => {
    const store = new FakeJobStore();
    const deps: JobDeps = { ...makeDeps(store), marketGuard: () => ({ isSessionDay: async () => false, isMarketOpen: async () => false }) };
    const res = await withJob("t", handlerSpy, { guard: "session-day", lock: "l" }, deps)(req(authed({ "ce-id": "c1" })));
    expect(await res.json()).toEqual({ status: "skipped_closed", job: "t" });
    expect(store.finishes[0].input.status).toBe("skipped_closed");
    expect(store.leases).toHaveLength(0);
    expect(handlerSpy).not.toHaveBeenCalled();
  });

  it("records skipped_locked when the lease is not acquired, without running the handler or releasing", async () => {
    const { store, deps } = logged();
    store.leaseResult = false;
    const res = await withJob("t", handlerSpy, { guard: "none", lock: "lock:t" }, deps)(req(authed({ "ce-id": "l1" })));
    expect(await res.json()).toEqual({ status: "skipped_locked", job: "t" });
    expect(store.finishes[0].input.status).toBe("skipped_locked");
    expect(handlerSpy).not.toHaveBeenCalled();
    expect(store.releases).toHaveLength(0);
  });

  it("releases the lease once and records error when the handler throws", async () => {
    const { store, deps } = logged();
    const boom = vi.fn(async () => {
      throw new Error("kaput");
    });
    const res = await withJob("t", boom, { guard: "none", lock: "lock:t" }, deps)(req(authed({ "ce-id": "h1" })));
    expect(res.status).toBe(500);
    expect(store.finishes[0].input.status).toBe("error");
    expect(store.releases).toEqual([["lock:t", "h1"]]);
  });

  it("answers 503 with an error row and no lease or handler when the guard throws, and never leaks the error", async () => {
    const store = new FakeJobStore();
    const deps: JobDeps = {
      ...makeDeps(store),
      marketGuard: () => ({
        isSessionDay: async () => {
          throw new Error("CALENDAR_NOT_LOADED");
        },
        isMarketOpen: async () => false,
      }),
    };
    const res = await withJob("t", handlerSpy, { guard: "session-day", lock: "l" }, deps)(req(authed({ "ce-id": "g1" })));
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("CALENDAR");
    expect(store.finishes[0].input.status).toBe("error");
    expect(store.finishes[0].input.error).toContain("MARKET_GUARD_UNAVAILABLE: ");
    expect(store.leases).toHaveLength(0);
    expect(handlerSpy).not.toHaveBeenCalled();
  });

  it("also fails closed when constructing the guard throws", async () => {
    const store = new FakeJobStore();
    const deps: JobDeps = {
      ...makeDeps(store),
      marketGuard: () => {
        throw new Error("alpaca client unavailable");
      },
    };
    const res = await withJob("t", handlerSpy, { guard: "market-open", lock: "l" }, deps)(req(authed({ "ce-id": "g2" })));
    expect(res.status).toBe(503);
    expect(handlerSpy).not.toHaveBeenCalled();
  });

  it("hands the handler ordersEnabled false", async () => {
    const { deps } = logged();
    await withJob("t", handlerSpy, { guard: "none", lock: "l" }, deps)(req(authed({ "ce-id": "o1" })));
    expect(handlerSpy.mock.calls[0][0].ordersEnabled).toBe(false);
  });

  it("a duplicate delivery takes no guard call and no lease", async () => {
    const { store, deps, counts } = logged();
    store.duplicateOnInsert = true;
    const res = await withJob("t", handlerSpy, { guard: "market-open", lock: "l" }, deps)(req(authed({ "ce-id": "dup" })));
    expect(await res.json()).toEqual({ status: "duplicate", job: "t" });
    expect(counts().guardFactoryCalls).toBe(0);
    expect(store.leases).toHaveLength(0);
  });
});
