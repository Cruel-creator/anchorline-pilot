// Gemini spike (D-10). Paid-tier key, store:false, thinking_level minimal. Prints counts, ids and
// reason codes only: never the key and never article text.
//
//   npm run spike:gemini -- --limit 1                one headline end to end (tracer)
//   npm run spike:gemini -- --limit 50               full 50-headline spike (adds metrics and the verdict)
//   --source auto|alpaca|fixture                      default auto: Alpaca news, else the synthetic fixture
//   --model <id>                                      default CLASSIFIER_MODEL
import { existsSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { llmUsage } from "../src/db/schema/reporting";
import { closeDb, getDb } from "../src/db/client";
import { getAlpaca } from "../src/lib/alpaca/client";
import { fetchNews, type NewsArticle } from "../src/lib/alpaca/news";
import { getGeminiEnv } from "../src/lib/env";
import { callStructured, createGeminiDeps, probeModel } from "../src/lib/llm/client";
import {
  INSTRUCTIONS_VERSION,
  JUDGEMENT_INSTRUCTIONS,
  JudgementSchema,
  buildJudgementInput,
  checkJudgement,
} from "../src/lib/llm/judgement";
import { PRICE_SOURCE } from "../src/lib/llm/pricing";
import { safeErrorText } from "../src/lib/redact";

if (existsSync(".env.local")) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.log("note: .env.local could not be loaded");
  }
}

export type SpikeSource = "alpaca" | "fixture";

interface FixtureArticle {
  id: number;
  symbols: string[];
  headline: string;
  summary: string;
  content?: string;
  label: { decision: "BUY" | "SKIP"; catalyst_type: string };
}

export interface SpikeArticle extends NewsArticle {
  label?: FixtureArticle["label"];
}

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

async function loadArticles(
  source: "auto" | SpikeSource,
  limit: number,
): Promise<{ articles: SpikeArticle[]; source: SpikeSource; note: string }> {
  if (source !== "fixture") {
    try {
      const end = new Date();
      const start = new Date(end.getTime() - 7 * 24 * 3600 * 1000);
      const articles = await fetchNews(getAlpaca(), { start, end, limit, includeContent: true });
      if (articles.length > 0) return { articles, source: "alpaca", note: "alpaca news" };
      if (source === "alpaca") throw new Error("Alpaca returned no articles");
    } catch (err) {
      if (source === "alpaca") throw err;
      // Reason only, no article text, never the key (safeErrorText redacts known secrets).
      return { articles: loadFixture(limit), source: "fixture", note: `alpaca news unavailable (${safeErrorText(err).slice(0, 120)}); using synthetic fixture` };
    }
    return { articles: loadFixture(limit), source: "fixture", note: "alpaca news returned nothing; using synthetic fixture" };
  }
  return { articles: loadFixture(limit), source: "fixture", note: "synthetic fixture (requested)" };
}

let failures = 0;
function pass(name: string, detail = "") {
  console.log(`PASS ${name}${detail ? ` ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  failures += 1;
  console.log(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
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
    fail("gemini-auth", "the Gemini API rejected GEMINI_API_KEY (401/403). Create an AI Studio key at https://aistudio.google.com/apikey and set it in .env.local and Vercel");
    return 1;
  }
  console.log(`priceSource checkedOn=${PRICE_SOURCE.checkedOn} instructions=${INSTRUCTIONS_VERSION}`);

  const { articles, source, note } = await loadArticles(sourceArg, limit);
  console.log(`source=${source} articles=${articles.length} note: ${note}`);

  if (limit === 1) {
    const article = articles[0];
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

  console.log("full mode not implemented yet");
  return 1;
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
