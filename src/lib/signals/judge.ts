import Decimal from "decimal.js";
import { and, desc, eq, gt, lt, or, sql } from "drizzle-orm";
import pLimit from "p-limit";
import type { getDb } from "@/db/client";
import { judgements, llmUsage, newsItems, signals, sourceTrust } from "@/db/tables";
import type { Clock } from "@/lib/clock";
import type { StructuredRequest, StructuredResult } from "@/lib/llm/client";
import {
  INSTRUCTIONS_VERSION,
  JUDGEMENT_INSTRUCTIONS,
  JudgementSchema,
  buildJudgementInput,
  checkJudgement,
  type ArticleForJudgement,
  type Judgement,
} from "@/lib/llm/judgement";
import type { RuleConfig } from "@/lib/trading/rules";

// Research plane, judging half (NEWS-03, NEWS-05, D-02, D-15, D-23). Gemini proposes BUY or SKIP;
// code may only veto. Anything invalid becomes a stored SKIP and creates no signal.

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "transaction">;
export type NewsRow = typeof newsItems.$inferSelect;
export type JudgementRow = typeof judgements.$inferSelect;

export type CallStructured = (req: StructuredRequest<typeof JudgementSchema>) => Promise<StructuredResult<Judgement>>;
export type TrustLookup = (input: { catalystType: string; author: string | null; source: string | null }) => Promise<Decimal>;

export interface JudgeDeps {
  db: Db;
  callStructured: CallStructured;
  model: string;
  clock: Clock;
  trust: TrustLookup;
}

export const TRUST_MIN = new Decimal("0.7");
export const TRUST_MAX = new Decimal("1.2");
export const MIN_REASON_CHARS = 10;
export const CONCURRENCY = 8;
export const MAX_CALL_ATTEMPTS = 3;
const BREAKER_CONSECUTIVE_ERRORS = 3;

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit tested offline)
// ---------------------------------------------------------------------------------------------

export type GuardReason = "no_url" | "no_symbols" | "too_many_symbols" | "stale";

/** D-23 coarse guards, applied before any Gemini spend. */
export function preJudgeGuard(
  row: Pick<NewsRow, "url" | "symbols" | "publishedAt">,
  rules: Pick<RuleConfig, "max_symbols_per_article" | "signal_max_age_minutes">,
  now: Date,
): GuardReason | null {
  if (!row.url || row.url.trim() === "") return "no_url";
  if (row.symbols.length === 0) return "no_symbols";
  if (row.symbols.length > rules.max_symbols_per_article) return "too_many_symbols";
  if (now.getTime() - row.publishedAt.getTime() > rules.signal_max_age_minutes * 60_000) return "stale";
  return null;
}

/** Product of the available weights, clamped to 0.7..1.2; exactly 1 when there are none. */
export function trustFromWeights(weights: Array<string | number | Decimal>): Decimal {
  if (weights.length === 0) return new Decimal(1);
  const product = weights.reduce<Decimal>((acc, w) => acc.mul(new Decimal(w)), new Decimal(1));
  return Decimal.min(Decimal.max(product, TRUST_MIN), TRUST_MAX);
}

/** score = conviction x trust, in Decimal (never a float product). Conviction is rounded to the stored 3 places. */
export function scoreBuy(conviction: number | string, trust: Decimal.Value): { score: Decimal } {
  const c = new Decimal(typeof conviction === "number" ? conviction.toFixed(3) : conviction);
  return { score: c.mul(new Decimal(trust)) };
}

export interface Evaluation {
  valid: boolean;
  invalidReason: string | null;
  /** The decision code is allowed to act on: SKIP whenever anything failed. */
  decision: "BUY" | "SKIP";
}

/** Fail-closed validation of one model result (D-02). Reasons are codes, never article text. */
export function evaluateJudgement(
  res: Pick<StructuredResult<Judgement>, "ok" | "data" | "invalidReason">,
  article: ArticleForJudgement,
): Evaluation {
  if (!res.ok || !res.data) return { valid: false, invalidReason: res.invalidReason ?? "call-not-ok", decision: "SKIP" };
  const reasons: string[] = [];
  const check = checkJudgement(res.data, article);
  reasons.push(...check.reasons);
  if (res.data.reason.trim().length < MIN_REASON_CHARS) reasons.push("reason-too-short");
  if (reasons.length > 0) return { valid: false, invalidReason: reasons.join(","), decision: "SKIP" };
  return { valid: true, invalidReason: null, decision: res.data.decision };
}

export type Outcome = "invalid" | "ai_skip" | "below_min_score" | "buy_signal";

export function classifyOutcome(ev: Evaluation, score: Decimal | null, minScore: number): Outcome {
  if (!ev.valid) return "invalid";
  if (ev.decision !== "BUY") return "ai_skip";
  if (!score || score.lt(new Decimal(String(minScore)))) return "below_min_score";
  return "buy_signal";
}

export const OUTCOME_STATUS: Record<Outcome, { status: "judged" | "skipped"; reasonCode: string }> = {
  invalid: { status: "skipped", reasonCode: "invalid_judgement" },
  ai_skip: { status: "skipped", reasonCode: "ai_skip" },
  below_min_score: { status: "skipped", reasonCode: "below_min_score" },
  buy_signal: { status: "judged", reasonCode: "signal_queued" },
};

export function buildSignalValues(input: {
  row: Pick<NewsRow, "id" | "publishedAt">;
  judgement: Pick<JudgementRow, "id" | "ticker" | "reason" | "evidenceQuote">;
  conviction: string;
  trust: Decimal;
  score: Decimal;
  rules: Pick<RuleConfig, "min_score" | "signal_max_age_minutes">;
  ruleVersionId: string;
  now: Date;
}): typeof signals.$inferInsert {
  const { row, judgement, rules } = input;
  return {
    newsItemId: row.id,
    judgementId: judgement.id,
    symbol: (judgement.ticker ?? "").toUpperCase(),
    conviction: input.conviction,
    trustMultiplierUsed: input.trust.toDecimalPlaces(6).toFixed(6),
    score: input.score.toDecimalPlaces(6).toFixed(6),
    thresholdUsed: new Decimal(String(rules.min_score)).toFixed(6),
    status: "queued",
    eligibleFrom: input.now,
    expiresAt: new Date(row.publishedAt.getTime() + rules.signal_max_age_minutes * 60_000),
    rationale: `${judgement.reason ?? ""}\n\nEvidence: "${judgement.evidenceQuote ?? ""}"`,
    ruleVersionId: input.ruleVersionId,
    // target_notional and ref_price stay null: sizing is the gate's job (plan 02-02).
  };
}

export interface BatchResult<T, R> {
  done: Array<{ item: T; value?: R; error?: unknown }>;
  /** Items whose call was never started (deadline aborted or breaker open). */
  notStarted: T[];
}

/** Runs fn over items with bounded concurrency; stops starting calls when stop() is true. */
export async function runBatch<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  opts: { concurrency: number; stop: () => boolean },
): Promise<BatchResult<T, R>> {
  const limit = pLimit(opts.concurrency);
  const out: BatchResult<T, R> = { done: [], notStarted: [] };
  await Promise.all(
    items.map((item) =>
      limit(async () => {
        if (opts.stop()) {
          out.notStarted.push(item);
          return;
        }
        try {
          out.done.push({ item, value: await fn(item) });
        } catch (error) {
          out.done.push({ item, error });
        }
      }),
    ),
  );
  return out;
}

// ---------------------------------------------------------------------------------------------
// Database-touching functions
// ---------------------------------------------------------------------------------------------

/** source_trust weights for catalyst_type, author and source x catalyst; 1 when nothing is stored (Phase 8 writes them). */
export async function getTrustMultiplier(
  db: Pick<Db, "select">,
  input: { catalystType: string; author: string | null; source: string | null },
): Promise<Decimal> {
  const conds = [and(eq(sourceTrust.dimension, "catalyst_type"), eq(sourceTrust.key, input.catalystType))];
  if (input.author && input.author.trim() !== "") {
    conds.push(and(eq(sourceTrust.dimension, "author"), eq(sourceTrust.key, input.author.trim())));
  }
  if (input.source && input.source.trim() !== "") {
    conds.push(
      and(eq(sourceTrust.dimension, "source_x_catalyst"), eq(sourceTrust.key, `${input.source.trim()}|${input.catalystType}`)),
    );
  }
  const rows = await db.select({ weight: sourceTrust.weight }).from(sourceTrust).where(or(...conds));
  return trustFromWeights(rows.map((r) => r.weight));
}

export interface JudgeResult {
  outcome: Outcome;
  valid: boolean;
  decision: "BUY" | "SKIP";
  judgementId: string;
  signalId: string | null;
  /** The llm_usage row of the call, or null when the judgement already existed (no new call). */
  usageId: string | null;
  costUsd: string;
  reused: boolean;
}

function articleOf(row: NewsRow): ArticleForJudgement {
  return { symbols: row.symbols, headline: row.headline, summary: row.summary, content: row.contentSnapshot };
}

/** Writes the news status and, for a valid BUY at or above the bar, the one queued signal. Idempotent. */
async function finalize(
  deps: JudgeDeps,
  row: NewsRow,
  j: JudgementRow,
  rules: RuleConfig,
  ruleVersionId: string,
): Promise<{ outcome: Outcome; signalId: string | null }> {
  const ev: Evaluation = {
    valid: j.valid,
    invalidReason: j.invalidReason,
    decision: j.valid && j.decision === "BUY" ? "BUY" : "SKIP",
  };
  let score: Decimal | null = null;
  let trust: Decimal | null = null;
  if (ev.valid && ev.decision === "BUY") {
    trust = await deps.trust({ catalystType: j.catalystType ?? "other", author: row.author, source: row.source });
    score = scoreBuy(j.conviction ?? "0", trust).score.toDecimalPlaces(6);
  }
  const outcome = classifyOutcome(ev, score, rules.min_score);
  const { status, reasonCode } = OUTCOME_STATUS[outcome];
  let signalId: string | null = null;
  await deps.db.transaction(async (tx) => {
    if (outcome === "buy_signal" && score && trust) {
      const values = buildSignalValues({
        row,
        judgement: j,
        conviction: j.conviction ?? "0",
        trust,
        score,
        rules,
        ruleVersionId,
        now: deps.clock.now(),
      });
      const ins = await tx
        .insert(signals)
        .values(values)
        .onConflictDoNothing({ target: [signals.newsItemId, signals.symbol] })
        .returning({ id: signals.id });
      signalId =
        ins[0]?.id ??
        (await tx.select({ id: signals.id }).from(signals).where(and(eq(signals.newsItemId, row.id), eq(signals.symbol, values.symbol))).limit(1))[0]?.id ??
        null;
    }
    await tx.update(newsItems).set({ status, reasonCode }).where(eq(newsItems.id, row.id));
  });
  return { outcome, signalId };
}

/** One article: call Gemini through the wrapper, validate fail closed, store the judgement, score, queue a signal. */
export async function judgeArticle(
  deps: JudgeDeps,
  row: NewsRow,
  rules: RuleConfig,
  ruleVersionId: string,
): Promise<JudgeResult> {
  const article = articleOf(row);

  // Re-delivery: a judgement for this (article, prompt version, model) means no second call (NEWS-01, NEWS-05).
  const existing = await deps.db
    .select()
    .from(judgements)
    .where(and(eq(judgements.newsItemId, row.id), eq(judgements.promptVersion, INSTRUCTIONS_VERSION), eq(judgements.model, deps.model)))
    .limit(1);
  if (existing[0]) {
    const f = await finalize(deps, row, existing[0], rules, ruleVersionId);
    return {
      outcome: f.outcome,
      valid: existing[0].valid,
      decision: existing[0].decision === "BUY" && existing[0].valid ? "BUY" : "SKIP",
      judgementId: existing[0].id,
      signalId: f.signalId,
      usageId: null,
      costUsd: "0",
      reused: true,
    };
  }

  const res = await deps.callStructured({
    callKind: "judge",
    model: deps.model,
    systemInstruction: JUDGEMENT_INSTRUCTIONS,
    input: buildJudgementInput(article),
    schema: JudgementSchema,
    refType: "news_item",
    refId: row.id,
  });

  const ev = evaluateJudgement(res, article);
  const data = res.data;
  const inserted = await deps.db
    .insert(judgements)
    .values({
      newsItemId: row.id,
      ticker: data ? data.ticker.trim().toUpperCase() : null,
      decision: ev.decision,
      conviction: data ? data.conviction.toFixed(3) : null,
      catalystType: data ? data.catalyst_type : null,
      evidenceQuote: data ? data.evidence_quote : null,
      reason: data ? data.reason : null,
      model: deps.model,
      promptVersion: INSTRUCTIONS_VERSION,
      llmUsageId: res.usageRowId === "" ? null : res.usageRowId,
      valid: ev.valid,
      invalidReason: ev.invalidReason,
      rawOutput: data ?? null,
    })
    .onConflictDoNothing({ target: [judgements.newsItemId, judgements.promptVersion, judgements.model] })
    .returning();
  const j =
    inserted[0] ??
    (
      await deps.db
        .select()
        .from(judgements)
        .where(and(eq(judgements.newsItemId, row.id), eq(judgements.promptVersion, INSTRUCTIONS_VERSION), eq(judgements.model, deps.model)))
        .limit(1)
    )[0];
  if (!j) throw new Error("JUDGEMENT_ROW_MISSING");

  const f = await finalize(deps, row, j, rules, ruleVersionId);
  return {
    outcome: f.outcome,
    valid: j.valid,
    decision: j.valid && j.decision === "BUY" ? "BUY" : "SKIP",
    judgementId: j.id,
    signalId: f.signalId,
    usageId: res.usageRowId === "" ? null : res.usageRowId,
    costUsd: res.costUsd,
    reused: inserted[0] === undefined,
  };
}

export interface JudgePendingOpts {
  deadline?: AbortSignal;
  /** Test only (D-24): judge ONLY rows with a negative alpaca_news_id. Production judges only positive ids. */
  allowNegativeIds?: boolean;
  /** Override rules.max_judgements_per_tick (the script's --limit). */
  limit?: number;
  /** Default 8. The rolled-back integration test uses 1 because it shares one connection. */
  concurrency?: number;
}

export interface PendingStats {
  considered: number;
  judged: number;
  buy_signals: number;
  below_min_score: number;
  ai_skip: number;
  invalid: number;
  guarded: Record<string, number>;
  llm_errors: number;
  failed: number;
  not_started: number;
  circuit_open: boolean;
  costUsd: string;
  judgedNewsIds: string[];
  usageIds: string[];
}

/**
 * Expires stale items, then judges up to max_judgements_per_tick of the newest items in status new.
 * Never writes a judgement for a call that threw; the article stays new until three failed calls.
 */
export async function judgePending(
  deps: JudgeDeps,
  rules: RuleConfig,
  ruleVersionId: string,
  opts: JudgePendingOpts = {},
): Promise<PendingStats> {
  const now = deps.clock.now();
  const idScope = opts.allowNegativeIds ? lt(newsItems.alpacaNewsId, 0) : gt(newsItems.alpacaNewsId, 0);
  const staleBefore = new Date(now.getTime() - rules.signal_max_age_minutes * 60_000);

  await deps.db
    .update(newsItems)
    .set({ status: "skipped", reasonCode: "stale" })
    .where(and(eq(newsItems.status, "new"), lt(newsItems.publishedAt, staleBefore), idScope));

  const batch = await deps.db
    .select()
    .from(newsItems)
    .where(and(eq(newsItems.status, "new"), idScope))
    .orderBy(desc(newsItems.publishedAt))
    .limit(opts.limit ?? rules.max_judgements_per_tick);

  const stats: PendingStats = {
    considered: batch.length,
    judged: 0,
    buy_signals: 0,
    below_min_score: 0,
    ai_skip: 0,
    invalid: 0,
    guarded: {},
    llm_errors: 0,
    failed: 0,
    not_started: 0,
    circuit_open: false,
    costUsd: "0",
    judgedNewsIds: [],
    usageIds: [],
  };

  const toJudge: NewsRow[] = [];
  for (const row of batch) {
    const reason = preJudgeGuard(row, rules, now);
    if (reason) {
      await deps.db.update(newsItems).set({ status: "skipped", reasonCode: reason }).where(eq(newsItems.id, row.id));
      stats.guarded[reason] = (stats.guarded[reason] ?? 0) + 1;
    } else {
      toJudge.push(row);
    }
  }

  let consecutiveErrors = 0;
  let successes = 0;
  const stop = () => {
    if (opts.deadline?.aborted) return true;
    if (successes === 0 && consecutiveErrors >= BREAKER_CONSECUTIVE_ERRORS) {
      stats.circuit_open = true;
      return true;
    }
    return false;
  };

  const batchRes = await runBatch(
    toJudge,
    async (row) => {
      try {
        const r = await judgeArticle(deps, row, rules, ruleVersionId);
        successes++;
        consecutiveErrors = 0;
        return r;
      } catch (err) {
        consecutiveErrors++;
        throw err;
      }
    },
    { concurrency: opts.concurrency ?? CONCURRENCY, stop },
  );
  stats.not_started = batchRes.notStarted.length;

  let cost = new Decimal(0);
  for (const d of batchRes.done) {
    if (d.error !== undefined) {
      stats.llm_errors++;
      const failedCalls = await deps.db
        .select({ n: sql<number>`count(*)::int` })
        .from(llmUsage)
        .where(
          and(eq(llmUsage.callKind, "judge"), eq(llmUsage.refType, "news_item"), eq(llmUsage.refId, d.item.id), eq(llmUsage.ok, false)),
        );
      if ((failedCalls[0]?.n ?? 0) >= MAX_CALL_ATTEMPTS) {
        await deps.db.update(newsItems).set({ status: "failed", reasonCode: "llm_error" }).where(eq(newsItems.id, d.item.id));
        stats.failed++;
      }
      continue;
    }
    const r = d.value as JudgeResult;
    stats.judged++;
    stats.judgedNewsIds.push(d.item.id);
    if (r.usageId) stats.usageIds.push(r.usageId);
    cost = cost.plus(r.costUsd);
    if (r.outcome === "buy_signal") stats.buy_signals++;
    else if (r.outcome === "below_min_score") stats.below_min_score++;
    else if (r.outcome === "ai_skip") stats.ai_skip++;
    else stats.invalid++;
  }
  stats.costUsd = cost.toFixed(9);
  return stats;
}

/** Default trust lookup over the database. */
export function dbTrust(db: Pick<Db, "select">): TrustLookup {
  return (input) => getTrustMultiplier(db, input);
}
