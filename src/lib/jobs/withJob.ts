import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { getDb } from "@/db/client";
import { EnvError, getCronEnv } from "@/lib/env";
import { safeErrorText } from "@/lib/redact";
import { createPgJobStore, type JobStore } from "./store";

// Widened by plan 01-12; lives here so the runner owns its option types.
export type JobGuard = "none";
export type JobOpts = { guard: JobGuard };

export type JobContext = {
  job: string;
  executionId: string;
  source: "schedule" | "manual";
  scheduledAt: Date | null;
  now: Date;
  deadline: AbortSignal;
};

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown>>;

export type JobDeps = {
  getCronSecret(): string | undefined;
  store: JobStore;
  clock: { now(): Date };
  uuid(): string;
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
  };
}

function lazyStore(): JobStore {
  let inner: JobStore | undefined;
  const get = () => (inner ??= createPgJobStore(getDb()));
  return {
    insertRun: (i) => get().insertRun(i),
    incrementDuplicate: (j, e) => get().incrementDuplicate(j, e),
    finishRun: (id, i) => get().finishRun(id, i),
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
  void opts;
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

    // (d) de-dupe
    const runId = await d.store.insertRun({ job: name, scheduleName, executionId, source, scheduledAt });
    if (runId === null) {
      await d.store.incrementDuplicate(name, executionId);
      return json({ status: "duplicate", job: name }, 200);
    }

    // (e) + (f) run and record
    try {
      const stats = await handler({
        job: name,
        executionId,
        source,
        scheduledAt,
        now: d.clock.now(),
        deadline: AbortSignal.timeout(280_000),
      });
      await d.store.finishRun(runId, { status: "ok", stats });
      return json({ status: "ok", job: name }, 200);
    } catch (err) {
      await d.store.finishRun(runId, { status: "error", error: safeErrorText(err) });
      return json({ status: "error", job: name }, 500);
    }
  };
}
