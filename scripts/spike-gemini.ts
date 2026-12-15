// Gemini spike (D-10). Paid-tier key, store:false, thinking_level minimal. Prints counts, ids and
// reason codes only: never the key and never article text.
//
//   npm run spike:gemini -- --limit 1                one headline end to end (tracer)
//   npm run spike:gemini -- --limit 50               full 50-headline spike (metrics, verdict, access_checks row)
//   --source auto|alpaca|fixture                      default auto: Alpaca news, else the synthetic fixture
//   --reuse-articles                                  Alpaca source: reuse spike-data/gemini-articles.json (so labels match)
//   --model <id>                                      default CLASSIFIER_MODEL
//
// Alpaca source, full mode: the script saves the fetched articles to spike-data/gemini-articles.json and
// exits 4 (LABELS_NEEDED) until spike-data/gemini-labels.json holds a label per article id, authored
// from the headline and summary alone. Then re-run with --reuse-articles.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import pLimit from "p-limit";
import { closeDb, getDb } from "../src/db/client";
import { llmUsage } from "../src/db/schema/reporting";
import { recordAccessCheck } from "../src/lib/access/record";
import { getAlpaca } from "../src/lib/alpaca/client";
import { fetchNews, type NewsArticle } from "../src/lib/alpaca/news";
import { getGeminiEnv } from "../src/lib/env";
import { callStructured, createGeminiDeps, probeModel, type GeminiDeps } from "../src/lib/llm/client";
import {
  INSTRUCTIONS_VERSION,
  JUDGEMENT_INSTRUCTIONS,
  JudgementSchema,
  buildJudgementInput,
  checkJudgement,
} from "../src/lib/llm/judgement";
import { MODEL_PRICES, PRICE_SOURCE, THOUGHTS_IN_OUTPUT } from "../src/lib/llm/pricing";
import {
  GEMINI_SPIKE_THRESHOLDS,
  computeSpikeMetrics,
  detectThoughtAccounting,
  verdictFromMetrics,
  type SpikeLabel,
  type SpikeRow,
} from "../src/lib/llm/spikeMetrics";
import { safeErrorText } from "../src/lib/redact";

if (existsSync(".env.local")) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.log("note: .env.local could not be loaded");
  }
}

type SpikeSource = "alpaca" | "fixture";

interface FixtureArticle {
  id: number;
  symbols: string[];
  headline: string;
  summary: string;
  content?: string;
  label: SpikeLabel;
}

interface SpikeArticle extends NewsArticle {
  label?: SpikeLabel;
}

const SPIKE_DIR = "spike-data";
const LABELS_PATH = `${SPIKE_DIR}/gemini-labels.json`;
const ARTICLES_PATH = `${SPIKE_DIR}/gemini-articles.json`;
const CONCURRENCY = 8;
const TEMPERATURE_SAMPLE = 10;
const STALE_PRICE_DAYS = 7;

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function loadFixture(limit: number): SpikeArticle[] {
  const raw = JSON.parse(readFileSync("scripts/fixtures/gemini-headlines.json", "utf8")) as { articles: FixtureArticle[] };
  const now = new Date();
  return raw.articles.slice(0, limit).map((a) => ({
    id: a.id,
    headline: a.headline,
    summary: a.summary,
    author: "",
    source: "fixture",
    url: null,
    symbols: a.symbols,
    createdAt: now,
    updatedAt: now,
    content: a.content ?? "",
    label: a.label,
  }));
}

function loadSavedArticles(limit: number): SpikeArticle[] {
  const raw = JSON.parse(readFileSync(ARTICLES_PATH, "utf8")) as (Omit<NewsArticle, "createdAt" | "updatedAt"> & {
    createdAt: string;
    updatedAt: string;
  })[];
  return raw.slice(0, limit).map((a) => ({ ...a, createdAt: new Date(a.createdAt), updatedAt: new Date(a.updatedAt) }));
}

async function loadArticles(
  source: "auto" | SpikeSource,
  limit: number,
  reuse: boolean,
): Promise<{ articles: SpikeArticle[]; source: SpikeSource; note: string }> {
  if (reuse) return { articles: loadSavedArticles(limit), source: "alpaca", note: "saved alpaca articles" };
  if (source === "fixture") return { articles: loadFixture(limit), source: "fixture", note: "synthetic fixture (requested)" };
  try {
    const end = new Date();
    const start = new Date(end.getTime() - 7 * 24 * 3600 * 1000);
    const articles = await fetchNews(getAlpaca(), { start, end, limit, includeContent: true });
    if (articles.length > 0) return { articles, source: "alpaca", note: "alpaca news" };
    if (source === "alpaca") throw new Error("Alpaca returned no articles");
    return { articles: loadFixture(limit), source: "fixture", note: "alpaca news returned nothing; using synthetic fixture" };
  } catch (err) {
    if (source === "alpaca") throw err;
    // Reason only: safeErrorText redacts known secrets, and no article text is involved.
    return {
      articles: loadFixture(limit),
      source: "fixture",
      note: `alpaca news unavailable (${safeErrorText(err).slice(0, 120)}); using synthetic fixture`,
    };
  }
}

let failures = 0;
function pass(name: string, detail = "") {
  console.log(`PASS ${name}${detail ? ` ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  failures += 1;
  console.log(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

interface RunRecord {
  row: SpikeRow;
  ticker?: string;
  evidenceQuote?: string;
  reason?: string;
  conviction?: number;
  checkReasons: string[];
  invalidReason?: string;
  callError?: string;
  schemaTarget: string;
  latencyMs: number;
}

async function judge(article: SpikeArticle, model: string, deps: GeminiDeps, temperature?: number): Promise<RunRecord> {
  const zeroRow: SpikeRow = {
    id: String(article.id),
    schemaValid: false,
    codeOk: null,
    usage: { input: 0, output: 0, thought: 0, cached: 0, total: 0 },
    reported: { input: false, output: false, thought: false, total: false },
    costUsd: "0.000000000",
  };
  try {
    const res = await callStructured(
      {
        callKind: "spike.judgement",
        model,
        systemInstruction: JUDGEMENT_INSTRUCTIONS,
        input: buildJudgementInput(article),
        schema: JudgementSchema,
        refType: "spike_article",
        refId: String(article.id),
        ...(temperature !== undefined ? { temperature } : {}),
      },
      deps,
    );
    const row: SpikeRow = { ...zeroRow, usage: res.usage, reported: res.reported, costUsd: res.costUsd };
    if (!res.ok || !res.data) {
      return { row, checkReasons: [], invalidReason: res.invalidReason, schemaTarget: res.schemaTarget, latencyMs: res.latencyMs };
    }
    const check = checkJudgement(res.data, article);
    row.schemaValid = true;
    row.codeOk = check.ok;
    row.decision = res.data.decision;
    row.catalyst = res.data.catalyst_type;
    row.quoteOk = !check.reasons.includes("quote-not-in-article") && !check.reasons.includes("quote-empty-for-buy");
    return {
      row,
      ticker: res.data.ticker,
      evidenceQuote: res.data.evidence_quote,
      reason: res.data.reason,
      conviction: res.data.conviction,
      checkReasons: check.reasons,
      schemaTarget: res.schemaTarget,
      latencyMs: res.latencyMs,
    };
  } catch (err) {
    // The call itself failed (already logged in llm_usage by the wrapper). Counted as invalid.
    return { row: zeroRow, checkReasons: [], callError: safeErrorText(err), schemaTarget: "default", latencyMs: 0 };
  }
}

const pct = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(1)}%`);
const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function daysSince(isoDate: string, now: Date): number {
  return Math.floor((now.getTime() - Date.parse(`${isoDate}T00:00:00Z`)) / (24 * 3600 * 1000));
}

async function tracer(article: SpikeArticle, model: string, deps: GeminiDeps): Promise<number> {
  const res = await callStructured(
    {
      callKind: "spike.judgement",
      model,
      systemInstruction: JUDGEMENT_INSTRUCTIONS,
      input: buildJudgementInput(article),
      schema: JudgementSchema,
      refType: "spike_article",
      refId: String(article.id),
    },
    deps,
  );
  if (res.ok && res.data) pass("schema-valid");
  else fail("schema-valid", res.invalidReason ?? "unknown");
  if (res.data) {
    const check = checkJudgement(res.data, article);
    if (check.ok) pass("code-checks");
    else fail("code-checks", check.reasons.join(","));
  }
  const rows = await getDb().select().from(llmUsage).where(eq(llmUsage.id, res.usageRowId));
  if (rows.length === 1 && rows[0].model === model) pass("llm-usage-row");
  else fail("llm-usage-row");
  console.log(
    `model=${model} input=${res.usage.input} output=${res.usage.output} thought=${res.usage.thought} costUsd=${res.costUsd} schemaTarget=${res.schemaTarget}`,
  );
  return failures === 0 ? 0 : 1;
}

async function fullRun(
  articles: SpikeArticle[],
  source: SpikeSource,
  model: string,
  deps: GeminiDeps,
): Promise<number> {
  mkdirSync(SPIKE_DIR, { recursive: true });

  // Labels are fixed BEFORE any model call: authored from headline and summary alone.
  let labels: Record<string, SpikeLabel> = {};
  if (source === "fixture") {
    for (const a of articles) if (a.label) labels[String(a.id)] = a.label;
    writeFileSync(LABELS_PATH, JSON.stringify(labels, null, 1));
  } else {
    if (existsSync(LABELS_PATH)) labels = JSON.parse(readFileSync(LABELS_PATH, "utf8")) as Record<string, SpikeLabel>;
    writeFileSync(ARTICLES_PATH, JSON.stringify(articles, null, 1));
    const missing = articles.filter((a) => labels[String(a.id)] === undefined).length;
    if (missing > 0) {
      console.log(
        `LABELS_NEEDED ${missing} of ${articles.length} articles have no label. Articles saved to ${ARTICLES_PATH} (gitignored). Write ${LABELS_PATH} as {"<id>": {"decision": "BUY"|"SKIP", "catalyst_type": "<type>"}} from headline and summary only, then re-run with --reuse-articles.`,
      );
      return 4;
    }
  }
  console.log(`labels=${Object.keys(labels).length} written before any model call`);

  const limit = pLimit(CONCURRENCY);
  const defaults = await Promise.all(articles.map((a) => limit(() => judge(a, model, deps))));
  const rows = defaults.map((r) => r.row);
  const metrics = computeSpikeMetrics(rows, labels);

  // A5: default temperature versus temperature 0 on the first 10 headlines.
  const sample = articles.slice(0, TEMPERATURE_SAMPLE);
  const zero = await Promise.all(sample.map((a) => limit(() => judge(a, model, deps, 0))));
  const defaultSample = defaults.slice(0, sample.length);
  const sameDecision = zero.filter((z, i) => z.row.schemaValid && defaultSample[i].row.schemaValid && z.row.decision === defaultSample[i].row.decision).length;
  const zeroMetrics = computeSpikeMetrics(
    zero.map((z) => z.row),
    labels,
  );
  const defaultSampleMetrics = computeSpikeMetrics(
    defaultSample.map((d) => d.row),
    labels,
  );

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runPath = `${SPIKE_DIR}/gemini-run-${timestamp}.json`;
  writeFileSync(
    runPath,
    JSON.stringify(
      {
        model,
        source,
        instructionsVersion: INSTRUCTIONS_VERSION,
        priceSource: PRICE_SOURCE,
        rows: articles.map((a, i) => ({
          id: a.id,
          headline: a.headline,
          symbols: a.symbols,
          label: labels[String(a.id)] ?? null,
          decision: defaults[i].row.decision ?? null,
          ticker: defaults[i].ticker ?? null,
          conviction: defaults[i].conviction ?? null,
          catalyst: defaults[i].row.catalyst ?? null,
          evidenceQuote: defaults[i].evidenceQuote ?? null,
          reason: defaults[i].reason ?? null,
          schemaValid: defaults[i].row.schemaValid,
          codeChecks: defaults[i].checkReasons,
          invalidReason: defaults[i].invalidReason ?? null,
          callError: defaults[i].callError ?? null,
          usage: defaults[i].row.usage,
          costUsd: defaults[i].row.costUsd,
          latencyMs: defaults[i].latencyMs,
        })),
        temperature0: zero.map((z, i) => ({ id: sample[i].id, decision: z.row.decision ?? null, schemaValid: z.row.schemaValid })),
      },
      null,
      1,
    ),
  );

  const accounting = detectThoughtAccounting([...rows, ...zero.map((z) => z.row)]);
  const schemaTargets = [...new Set(defaults.map((d) => d.schemaTarget))].join(",");
  const price = MODEL_PRICES[model];
  const callErrors = defaults.filter((d) => d.callError).length;

  console.log("--- spike summary ---");
  console.log(`model=${model} source=${source} instructions=${INSTRUCTIONS_VERSION}`);
  console.log(`price in=${price.inPerMTok} out=${price.outPerMTok} USD/1M checkedOn=${PRICE_SOURCE.checkedOn}`);
  console.log(`priceUrls pricing=${PRICE_SOURCE.pricingUrl} models=${PRICE_SOURCE.modelsUrl}`);
  console.log(`valid=${metrics.valid}/${metrics.total} codeChecksPassed=${metrics.codeChecksPassed} callErrors=${callErrors}`);
  console.log(`buyRows=${metrics.buyRows} buyQuoteOk=${metrics.buyQuoteOk} buyQuoteRate=${pct(metrics.buyQuoteRate)}`);
  console.log(
    `labelled=${metrics.labelled} decisionAgreement=${metrics.decisionAgreement} (${pct(metrics.decisionAgreementRate)}) catalystAgreement=${metrics.catalystAgreement}`,
  );
  console.log(`tokenFieldsPresent=${metrics.tokenFieldsPresent}/${metrics.total} thoughtReported=${metrics.thoughtReported}`);
  for (const k of ["input", "output", "thought", "total"] as const) {
    console.log(`tokens.${k} mean=${num(metrics.tokens[k].mean)} p95=${num(metrics.tokens[k].p95)}`);
  }
  console.log(`meanCostUsd=${metrics.meanCostUsd} schemaTarget=${schemaTargets}`);
  console.log(`thoughtsDisjoint=${accounting.thoughtsDisjoint === null ? "unknown" : accounting.thoughtsDisjoint} (THOUGHTS_IN_OUTPUT is ${THOUGHTS_IN_OUTPUT})`);
  if (accounting.thoughtsDisjoint !== null && accounting.thoughtsDisjoint === THOUGHTS_IN_OUTPUT) {
    console.log(`note: A4 settled. Set THOUGHTS_IN_OUTPUT = ${!accounting.thoughtsDisjoint} in src/lib/llm/pricing.ts`);
  }
  console.log(
    `temperature default valid=${defaultSampleMetrics.valid}/${sample.length} decisionAgreement=${defaultSampleMetrics.decisionAgreement}/${defaultSampleMetrics.labelled}; temperature0 valid=${zeroMetrics.valid}/${sample.length} decisionAgreement=${zeroMetrics.decisionAgreement}/${zeroMetrics.labelled}; sameDecision=${sameDecision}/${sample.length}`,
  );
  console.log(`runFile=${runPath} (gitignored)`);

  const { verdict, reasons } = verdictFromMetrics(metrics, GEMINI_SPIKE_THRESHOLDS);
  await recordAccessCheck(getDb(), {
    kind: "gemini",
    verdict,
    details: {
      model,
      source,
      valid: metrics.valid,
      total: metrics.total,
      buyQuoteRate: metrics.buyQuoteRate === null ? null : Number(metrics.buyQuoteRate.toFixed(3)),
      decisionAgreement: metrics.decisionAgreementRate === null ? null : Number(metrics.decisionAgreementRate.toFixed(3)),
      meanCostUsd: metrics.meanCostUsd,
      thoughtsDisjoint: accounting.thoughtsDisjoint,
      schemaTarget: schemaTargets,
      priceCheckedOn: PRICE_SOURCE.checkedOn,
      reasons: reasons.join(","),
    },
  });
  if (verdict === "go") {
    pass("gemini-verdict", "go");
    return failures === 0 ? 0 : 1;
  }
  fail("gemini-verdict", `${verdict} ${reasons.join(",")}`);
  return 1;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const limit = Number(argValue(args, "--limit") ?? "50");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    console.log("FAIL args --limit must be an integer from 1 to 100");
    return 2;
  }
  const sourceArg = (argValue(args, "--source") ?? "auto") as "auto" | SpikeSource;
  const env = getGeminiEnv();
  const model = argValue(args, "--model") ?? env.CLASSIFIER_MODEL;
  const deps = createGeminiDeps();

  let authRejected = false;
  for (const id of new Set([env.CLASSIFIER_MODEL, env.WRITER_MODEL])) {
    const probe = await probeModel(id, deps);
    if (probe.available) pass(`model-available:${id}`);
    else {
      fail(`model-available:${id}`, `reason=${probe.reason}`);
      if (probe.reason === "auth") authRejected = true;
    }
  }
  if (authRejected) {
    // A rejected key cannot tell us anything about the model: stop before spending a call or writing a verdict.
    fail(
      "gemini-auth",
      "the Gemini API rejected GEMINI_API_KEY (401/403). Create an AI Studio key at https://aistudio.google.com/apikey and set it in .env.local and Vercel",
    );
    return 1;
  }
  console.log(`priceSource checkedOn=${PRICE_SOURCE.checkedOn} instructions=${INSTRUCTIONS_VERSION}`);
  if (!MODEL_PRICES[model]) {
    fail("model-priced", model);
    return 1;
  }
  const age = daysSince(PRICE_SOURCE.checkedOn, new Date());
  if (age > STALE_PRICE_DAYS) {
    fail("price-check-stale", `checkedOn=${PRICE_SOURCE.checkedOn} is ${age} days old; redo the pricing and models page check first`);
    return 1;
  }

  const { articles, source, note } = await loadArticles(sourceArg, limit, args.includes("--reuse-articles"));
  console.log(`source=${source} articles=${articles.length} note: ${note}`);
  if (articles.length === 0) {
    fail("articles", "none loaded");
    return 1;
  }

  if (limit === 1) return tracer(articles[0], model, deps);
  return fullRun(articles, source, model, deps);
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.log(`FAIL spike-gemini ${safeErrorText(err)}`);
    await closeDb().catch(() => undefined);
    process.exit(1);
  });
