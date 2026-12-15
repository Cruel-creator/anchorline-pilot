// Local one-shot runner for a job handler. Prints names, counts and booleans only: never an article body,
// URL or key. Research mode runs ingest then judge; trade and reconcile modes arrive in later plans and
// will always run in shadow with a read-only broker.
//
//   npx tsx scripts/tick-once.ts --job research --limit 2
import { existsSync } from "node:fs";
import { inArray } from "drizzle-orm";
import { closeDb, getDb } from "../src/db/client";
import { judgements, llmUsage } from "../src/db/tables";
import { getAlpaca } from "../src/lib/alpaca/client";
import { systemClock } from "../src/lib/clock";
import { getGeminiEnv } from "../src/lib/env";
import { callStructured, createGeminiDeps } from "../src/lib/llm/client";
import { ingestNews } from "../src/lib/news/ingest";
import { safeErrorText } from "../src/lib/redact";
import { dbTrust, judgePending } from "../src/lib/signals/judge";
import { loadActiveRules } from "../src/lib/trading/rules";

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
  const clock = systemClock;
  const rules = await loadActiveRules(db, clock.now());
  if (rules.version === 1) console.log("PASS rule-v1");
  else {
    console.log(`FAIL rule-v1 version=${rules.version}`);
    fails++;
  }

  try {
    const r = await ingestNews({ db, alpaca: getAlpaca() as never, clock }, { maxArticles: 50 });
    console.log(`PASS ingested n=${r.inserted} fetched=${r.fetched} duplicates=${r.duplicates}`);
  } catch (err) {
    console.log(`FAIL ingest reason=${safeErrorText(err)}`);
    fails++;
  }

  const model = getGeminiEnv().CLASSIFIER_MODEL;
  const gemini = createGeminiDeps();
  const stats = await judgePending(
    { db, clock, model, trust: dbTrust(db), callStructured: (req) => callStructured(req, gemini) },
    rules.config,
    rules.id,
    { limit },
  );
  const rows = stats.judgedNewsIds.length
    ? await db.select().from(judgements).where(inArray(judgements.newsItemId, stats.judgedNewsIds))
    : [];
  if (rows.length > 0) console.log(`PASS judgement-row n=${rows.length}`);
  else {
    console.log(`FAIL judgement-row n=0 llm_errors=${stats.llm_errors} circuit_open=${stats.circuit_open}`);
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
  console.log(
    `INFO stats considered=${stats.considered} judged=${stats.judged} buy_signals=${stats.buy_signals} invalid=${stats.invalid} llm_errors=${stats.llm_errors} guarded=${JSON.stringify(stats.guarded)}`,
  );
  return fails;
}

async function main() {
  const job = arg("--job");
  if (!job || !(ALLOWED_JOBS as readonly string[]).includes(job)) {
    console.log(`FAIL job: --job must be one of ${ALLOWED_JOBS.join(", ")}`);
    process.exit(2);
  }
  if (job !== "research") {
    console.log(`FAIL job: ${job} mode is added in a later plan`);
    process.exit(2);
  }
  const limit = Number(arg("--limit") ?? "2");
  let fails = 1;
  try {
    fails = await research(Number.isFinite(limit) && limit > 0 ? limit : 2);
  } catch (err) {
    console.log(`FAIL research reason=${safeErrorText(err)}`);
  } finally {
    await closeDb();
  }
  process.exit(fails === 0 ? 0 : 1);
}

void main();
