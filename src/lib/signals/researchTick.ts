import Decimal from "decimal.js";
import { getDb } from "@/db/client";
import { getAlpaca } from "@/lib/alpaca/client";
import type { NewsSource, fetchNews } from "@/lib/alpaca/news";
import { systemClock, type Clock } from "@/lib/clock";
import { getGeminiEnv } from "@/lib/env";
import { callStructured as geminiCall, createGeminiDeps, type GeminiDeps } from "@/lib/llm/client";
import { ingestNews, type IngestResult } from "@/lib/news/ingest";
import { safeErrorText } from "@/lib/redact";
import { assessHeldNews, type HeldNewsStats } from "@/lib/research/heldNews";
import { defaultAssessPort, type AssessPort } from "@/lib/research/newsAssess";
import { loadActiveRules } from "@/lib/trading/rules";
import { dbTrust, judgePending, type CallStructured, type PendingStats, type TrustLookup } from "./judge";

// Research tick (D-04, D-13): ingest, judge, queue signals. Shadow only: this module imports no order
// code and no broker write path. Stats hold counts and a cost string, never article text, URLs or keys.

export interface ResearchCtx {
  now: Date;
  deadline: AbortSignal;
}

export interface ResearchOverrides {
  db?: ReturnType<typeof getDb>;
  alpaca?: NewsSource;
  fetch?: typeof fetchNews;
  callStructured?: CallStructured;
  trust?: TrustLookup;
  model?: string;
  clock?: Clock;
  cursorName?: string;
  /** Test only (D-24): judge only negative alpaca_news_id rows. */
  allowNegativeIds?: boolean;
  /** Overrides rules.max_judgements_per_tick. */
  limit?: number;
  concurrency?: number;
  maxArticles?: number;
  /** Direction reader for held-symbol news (defaults to Gemini). Null skips the thesis watch. */
  assess?: AssessPort | null;
}

export interface ResearchRun {
  stats: Record<string, unknown>;
  judged: PendingStats | null;
  ingest: IngestResult | null;
  /** Non-empty means the run is an error: the job row must say so. */
  errors: string[];
}

/** Runs one tick and reports; never throws for an ingest or LLM failure (those become `errors`). */
export async function executeResearchTick(ctx: ResearchCtx, o: ResearchOverrides = {}): Promise<ResearchRun> {
  const db = o.db ?? getDb();
  const clock = o.clock ?? systemClock;
  const errors: string[] = [];

  // No rule version means no tick: RULES_UNAVAILABLE or a Zod failure propagates (fail closed).
  const rules = await loadActiveRules(db, clock.now());

  let ingest: IngestResult | null = null;
  try {
    const alpaca = o.alpaca ?? (getAlpaca() as unknown as NewsSource);
    ingest = await ingestNews(
      { db, alpaca, clock, ...(o.fetch ? { fetch: o.fetch } : {}) },
      { maxArticles: o.maxArticles ?? 100, ...(o.cursorName ? { cursorName: o.cursorName } : {}) },
    );
  } catch (err) {
    // A bad Alpaca credential or outage must not stop judging what is already stored.
    errors.push(`ingest: ${safeErrorText(err)}`);
  }

  let judged: PendingStats | null = null;
  try {
    const model = o.model ?? getGeminiEnv().CLASSIFIER_MODEL;
    let gemini: GeminiDeps | undefined;
    const call: CallStructured = o.callStructured ?? ((req) => geminiCall(req, (gemini ??= createGeminiDeps())));
    judged = await judgePending(
      { db, clock, model, trust: o.trust ?? dbTrust(db), callStructured: call },
      rules.config,
      rules.id,
      {
        deadline: ctx.deadline,
        ...(o.allowNegativeIds ? { allowNegativeIds: true } : {}),
        ...(o.limit ? { limit: o.limit } : {}),
        ...(o.concurrency ? { concurrency: o.concurrency } : {}),
      },
    );
    if (judged.circuit_open) errors.push("llm: circuit_open");
    else if (judged.llm_errors > 0 && judged.judged === 0) errors.push(`llm: errors=${judged.llm_errors}`);
  } catch (err) {
    errors.push(`judge: ${safeErrorText(err)}`);
  }

  // Thesis watch: store the direction of new articles on held symbols. Not fatal: a failure only delays a reversal exit.
  let held: HeldNewsStats | null = null;
  try {
    const port = o.assess === undefined ? defaultAssessPort() : o.assess;
    if (port) held = await assessHeldNews(db, port, { now: clock.now(), ...(o.allowNegativeIds ? { negativeIds: true } : {}) });
  } catch {
    held = null;
  }

  const stats: Record<string, unknown> = {
    rule_version: rules.version,
    held_news: held,
    shadow: true,
    ingest: ingest
      ? { fetched: ingest.fetched, inserted: ingest.inserted, duplicates: ingest.duplicates, watermark: ingest.watermark }
      : null,
    judge: judged && {
      considered: judged.considered,
      judged: judged.judged,
      buy_signals: judged.buy_signals,
      below_min_score: judged.below_min_score,
      ai_skip: judged.ai_skip,
      invalid: judged.invalid,
      guarded: judged.guarded,
      llm_errors: judged.llm_errors,
      failed: judged.failed,
      not_started: judged.not_started,
      circuit_open: judged.circuit_open,
    },
    cost_usd: new Decimal(judged?.costUsd ?? "0").toFixed(9),
    error_count: errors.length,
  };
  return { stats, judged, ingest, errors };
}

/** Job handler body. A failed stage throws after the other stage ran, so job_runs records status error. */
export async function runResearchTick(ctx: ResearchCtx, overrides: ResearchOverrides = {}): Promise<Record<string, unknown>> {
  const run = await executeResearchTick(ctx, overrides);
  if (run.errors.length > 0) {
    throw new Error(`RESEARCH_TICK_ERRORS: ${run.errors.join(" | ")} stats=${JSON.stringify(run.stats)}`.slice(0, 900));
  }
  return run.stats;
}
