// Local one-shot runner for a job handler. Prints names, counts and booleans only: never an article body,
// URL or key. Research mode runs ingest then judge. Trade mode runs the real trade tick with the entries
// switch forced off and a read-only broker (shadow only). Reconcile runs the post-close reconcile with a
// read-only broker. Neither mode can place or cancel an order.
//
//   npx tsx scripts/tick-once.ts --job research --limit 2
//   npx tsx scripts/tick-once.ts --job trade
//   npx tsx scripts/tick-once.ts --job reconcile
import { existsSync } from "node:fs";
import { inArray } from "drizzle-orm";
import { closeDb, getDb } from "../src/db/client";
import { judgements, llmUsage } from "../src/db/tables";
import { systemClock } from "../src/lib/clock";
import { safeErrorText } from "../src/lib/redact";
import { executeResearchTick } from "../src/lib/signals/researchTick";
import { createAlpacaBroker } from "../src/lib/trading/broker";
import { executeReconcileClose } from "../src/lib/trading/reconcileClose";
import { loadActiveRules } from "../src/lib/trading/rules";
import { decideSwitch } from "../src/lib/trading/switch";
import { executeTradeTick } from "../src/lib/trading/tradeTick";

if (existsSync(".env.local")) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.log("note: .env.local could not be loaded");
  }
}

const ALLOWED_JOBS = ["research", "trade", "reconcile"] as const;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function research(limit: number): Promise<number> {
  let fails = 0;
  const db = getDb();
  const rules = await loadActiveRules(db, systemClock.now());
  if (rules.version === 1) console.log("PASS rule-v1");
  else {
    console.log(`FAIL rule-v1 version=${rules.version}`);
    fails++;
  }

  // Same code path as the route: synthetic ctx, 280 s deadline. --limit overrides max_judgements_per_tick.
  const run = await executeResearchTick({ now: new Date(), deadline: AbortSignal.timeout(280_000) }, { db, limit });
  if (run.ingest) console.log(`PASS ingested n=${run.ingest.inserted} fetched=${run.ingest.fetched} duplicates=${run.ingest.duplicates}`);
  for (const e of run.errors) {
    console.log(`FAIL ${e.split(":")[0]} reason=${e}`);
    fails++;
  }
  const stats = run.judged;
  const ids = stats?.judgedNewsIds ?? [];
  const rows = ids.length ? await db.select().from(judgements).where(inArray(judgements.newsItemId, ids)) : [];
  if (rows.length > 0) console.log(`PASS judgement-row n=${rows.length}`);
  else {
    console.log(`FAIL judgement-row n=0 llm_errors=${stats?.llm_errors ?? "n/a"} circuit_open=${stats?.circuit_open ?? "n/a"}`);
    fails++;
  }
  const usageIds = rows.map((j) => j.llmUsageId).filter((x): x is string => !!x);
  const usage = usageIds.length ? await db.select().from(llmUsage).where(inArray(llmUsage.id, usageIds)) : [];
  const linked =
    rows.length > 0 &&
    usageIds.length === rows.length &&
    usage.length === usageIds.length &&
    usage.every((u) => u.ok && u.promptTokens > 0 && u.outputTokens > 0 && Number(u.costUsd) > 0);
  if (linked) console.log("PASS llm-usage-linked");
  else {
    console.log("FAIL llm-usage-linked");
    fails++;
  }
  for (const j of rows) {
    const u = usage.find((x) => x.id === j.llmUsageId);
    console.log(`INFO decision=${j.decision} valid=${j.valid} costUsd=${u?.costUsd ?? "n/a"}`);
  }
  console.log(`INFO tick stats=${JSON.stringify(run.stats)}`);
  return fails;
}

// Trade mode: always shadow. The switch is forced off and writes are disallowed, so no order can leave
// this script. The --allow-orders flag exists for a later, explicit use and is refused here.
async function trade(): Promise<number> {
  if (process.argv.includes("--allow-orders")) {
    console.log("FAIL allow-orders: refused; no plan task enables orders from this script");
    return 1;
  }
  let fails = 0;
  const sw = { ...decideSwitch({ envDisabled: undefined, flagValue: null }), writesAllowed: false };
  const run = await executeTradeTick(
    { now: new Date(), deadline: AbortSignal.timeout(280_000) },
    { db: getDb(), sw, broker: createAlpacaBroker({ writesAllowed: false }) },
  );
  const placed = (run.stats.drain as { placed?: number } | null)?.placed ?? 0;
  if (run.stats.switch_mode === "shadow" && placed === 0) console.log("PASS shadow-only");
  else {
    console.log(`FAIL shadow-only mode=${String(run.stats.switch_mode)} placed=${placed}`);
    fails++;
  }
  for (const a of run.alerts) {
    console.log(`FAIL ${a.split(":")[0]} reason=${a}`);
    fails++;
  }
  console.log(`INFO tick stats=${JSON.stringify(run.stats)}`);
  return fails;
}

// Reconcile mode: the adapter is built with writes disallowed, so a write method would throw before any request.
async function reconcile(): Promise<number> {
  let fails = 0;
  const run = await executeReconcileClose(
    { now: new Date(), deadline: AbortSignal.timeout(280_000) },
    { db: getDb(), broker: createAlpacaBroker({ writesAllowed: false }) },
  );
  const sync = run.stats.sync as { fills_inserted?: number } | undefined;
  if (sync && typeof sync.fills_inserted === "number") console.log("PASS shadow-only");
  else {
    console.log("FAIL shadow-only reason=sync stats missing");
    fails++;
  }
  for (const a of run.alerts) {
    console.log(`FAIL ${a.split(":")[0]} reason=${a}`);
    fails++;
  }
  console.log(`INFO reconcile stats=${JSON.stringify(run.stats)}`);
  return fails;
}

async function main() {
  const job = arg("--job");
  if (!job || !(ALLOWED_JOBS as readonly string[]).includes(job)) {
    console.log(`FAIL job: --job must be one of ${ALLOWED_JOBS.join(", ")}`);
    process.exit(2);
  }
  const limit = Number(arg("--limit") ?? "2");
  let fails = 1;
  try {
    fails =
      job === "trade"
        ? await trade()
        : job === "reconcile"
          ? await reconcile()
          : await research(Number.isFinite(limit) && limit > 0 ? limit : 2);
  } catch (err) {
    console.log(`FAIL ${job} reason=${safeErrorText(err)}`);
  } finally {
    await closeDb();
  }
  process.exit(fails === 0 ? 0 : 1);
}

void main();
