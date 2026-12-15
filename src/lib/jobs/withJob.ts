import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { getDb } from "@/db/client";
import { getAlpaca } from "@/lib/alpaca/client";
import { EnvError, getCronEnv } from "@/lib/env";
import { safeErrorText } from "@/lib/redact";
import { createMarketGuard, type MarketGuard } from "./marketGuard";
import { createPgJobStore, type JobStore } from "./store";

export type JobGuard = "none" | "session-day" | "market-open";

export type JobOpts = {
  guard: JobGuard;
  /** Lease name; runs that share it cannot overlap. */
  lock: string;
  /** A delivery scheduled longer ago than this is skipped (default 30 minutes). */
  maxStaleMs?: number;
  /** Lease time to live (default 330 s = maxDuration 300 + 30). */
  ttlSec?: number;
};

export const DEFAULT_MAX_STALE_MS = 30 * 60 * 1000;
export const DEFAULT_LEASE_TTL_SEC = 330;

export type JobContext = {
  job: string;
  executionId: string;
  source: "schedule" | "manual";
  scheduledAt: Date | null;
  now: Date;
  deadline: AbortSignal;
  /** Always false in Phase 1: no job may place an order. */
  ordersEnabled: false;
};

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown>>;

export type JobDeps = {
  getCronSecret(): string | undefined;
  store: JobStore;
  clock: { now(): Date };
  uuid(): string;
  /** Lazy: called only after the bearer, stale and de-dupe steps, and inside the guard try block. */
  marketGuard: () => MarketGuard;
};

const sha256 = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time string comparison over SHA-256 digests (equal length by construction). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function defaultJobDeps(): JobDeps {
  return {
    getCronSecret() {
      try {
        return getCronEnv().CRON_SECRET;
      } catch (err) {
        if (err instanceof EnvError) return undefined;
        throw err;
      }
    },
    // Lazy: nothing touches the database until the bearer has passed.
    store: lazyStore(),
    clock: { now: () => new Date() },
    uuid: randomUUID,
    marketGuard: () => createMarketGuard({ db: getDb(), alpaca: getAlpaca() }),
  };
}

function lazyStore(): JobStore {
  let inner: JobStore | undefined;
  const get = () => (inner ??= createPgJobStore(getDb()));
  return {
    insertRun: (i) => get().insertRun(i),
    incrementDuplicate: (j, e) => get().incrementDuplicate(j, e),
    finishRun: (id, i) => get().finishRun(id, i),
    acquireLease: (n, h, t) => get().acquireLease(n, h, t),
    releaseLease: (n, h) => get().releaseLease(n, h),
  };
}

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function parseScheduledAt(raw: string | null): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function withJob(name: string, handler: JobHandler, opts: JobOpts, deps?: JobDeps) {
  const maxStaleMs = opts.maxStaleMs ?? DEFAULT_MAX_STALE_MS;
  const ttlSec = opts.ttlSec ?? DEFAULT_LEASE_TTL_SEC;
  return async function handle(req: Request): Promise<Response> {
    const d = deps ?? defaultJobDeps();

    // (a) fail closed when the secret is unset or invalid
    const secret = d.getCronSecret();
    if (secret === undefined) return json({ error: "misconfigured" }, 500);

    // (b) bearer check before any other work
    const auth = req.headers.get("authorization") ?? "";
    if (!safeEqual(auth, `Bearer ${secret}`)) return json({ error: "unauthorized" }, 401);

    // (c) identity of this delivery
    const ceId = req.headers.get("ce-id");
    const executionId = ceId ? ceId : `manual:${d.uuid()}`;
    const source = ceId ? "schedule" : "manual";
    const scheduledAt = parseScheduledAt(req.headers.get("ce-vssscheduledat"));
    const scheduleName = req.headers.get("ce-vssschedulename") || null;
    const now = d.clock.now();

    // (d) stale check: a missing or unparseable scheduled time is never stale
    const stale = scheduledAt !== null && now.getTime() - scheduledAt.getTime() > maxStaleMs;

    // (e) de-dupe insert (a stale delivery is recorded as skipped_stale straight away)
    const runId = await d.store.insertRun({
      job: name,
      scheduleName,
      executionId,
      source,
      scheduledAt,
      status: stale ? "skipped_stale" : "running",
    });
    if (runId === null) {
      await d.store.incrementDuplicate(name, executionId);
      return json({ status: "duplicate", job: name }, 200);
    }
    if (stale) return json({ status: "skipped_stale", job: name }, 200);

    // (f) market guard: any thrown error fails closed and the handler never runs
    if (opts.guard !== "none") {
      let open: boolean;
      try {
        const guard = d.marketGuard();
        open = opts.guard === "session-day" ? await guard.isSessionDay(now) : await guard.isMarketOpen();
      } catch (err) {
        await d.store.finishRun(runId, { status: "error", error: `MARKET_GUARD_UNAVAILABLE: ${safeErrorText(err)}` });
        return json({ status: "error", job: name }, 503);
      }
      if (!open) {
        await d.store.finishRun(runId, { status: "skipped_closed" });
        return json({ status: "skipped_closed", job: name }, 200);
      }
    }

    // (g) lease, (h) handler, (i) finalize; the lease is released whenever it was acquired
    let leased = false;
    try {
      leased = await d.store.acquireLease(opts.lock, executionId, ttlSec);
      if (!leased) {
        await d.store.finishRun(runId, { status: "skipped_locked" });
        return json({ status: "skipped_locked", job: name }, 200);
      }
      const stats = await handler({
        job: name,
        executionId,
        source,
        scheduledAt,
        now,
        deadline: AbortSignal.timeout(280_000),
        ordersEnabled: false,
      });
      await d.store.finishRun(runId, { status: "ok", stats });
      return json({ status: "ok", job: name }, 200);
    } catch (err) {
      await d.store.finishRun(runId, { status: "error", error: safeErrorText(err) });
      return json({ status: "error", job: name }, 500);
    } finally {
      if (leased) {
        try {
          await d.store.releaseLease(opts.lock, executionId);
        } catch {
          // The row is already finalised; an unreleased lease simply expires at its TTL.
        }
      }
    }
  };
}
