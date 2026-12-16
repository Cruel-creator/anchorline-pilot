import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { judgements, newsItems } from "@/db/tables";
import { EXCHANGE_TZ } from "@/lib/calendar/sessions";
import { safeErrorText } from "@/lib/redact";
import type { BrokerPort } from "@/lib/trading/broker";
import { easternDate } from "@/lib/trading/exits";
import { computeInitialStop, isNewsReversal, type InitialStop } from "@/lib/trading/stops";
import { earningsBlocks, newsHeuristicEarnings, type EarningsCheck, type EarningsSource } from "./earnings";
import { priceStats, type DailyBar, type PriceStats } from "./indicators";
import { assessRecentNews, assessmentsSince, type AssessPort } from "./newsAssess";
import { scoreQuality, type Quality } from "./quality";
import { summariseReactions, type PastEvent, type ReactionSummary } from "./reactions";
import type { SecPort, SecResult } from "./secPort";
import { tz } from "@date-fns/tz";
import { format } from "date-fns";

// The company risk profile (spec 12.1): everything we check about a symbol before a BUY becomes an order.
// Each source is independent and degrades to "unavailable" on failure; optional data never blocks an entry.
// What does block: a fresh clearly negative article, earnings about to land, and (decided by the caller) no stop.

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert">;

export interface ProfileDeps {
  db: Db;
  broker: Pick<BrokerPort, "getDailyBars">;
  sec: SecPort;
  /** Null means no LLM is reachable: only stored assessments are used for the 48 hour recheck. */
  assess: AssessPort | null;
  earnings?: EarningsSource;
  now: Date;
  /** Tests only (D-24): look at negative alpaca_news_id rows instead of real ones. */
  negativeIds?: boolean;
}

export interface ProfileArgs {
  symbol: string;
  newsItemId: string;
  catalystType: string | null;
  headline: string;
  /** Worst-case entry price (the limit price): the stop is sized from it. */
  entryPrice: string;
}

export interface NegativeNews {
  headline: string;
  url: string | null;
  reason: string | null;
  conviction: number;
}

export interface RiskProfile {
  symbol: string;
  asOf: string;
  price: { status: "ok"; stats: PriceStats } | { status: "unavailable"; reason: string };
  reactions: { status: "ok"; summary: ReactionSummary } | { status: "unavailable"; reason: string };
  financials: SecResult;
  earnings: EarningsCheck;
  newsRecheck: { status: "ok" | "degraded"; assessed: number; failed: number; negative: NegativeNews[]; note: string | null };
  quality: Quality;
  stop: InitialStop | null;
  stopUnavailableReason: string | null;
  atr: string | null;
  blocks: { code: string; reason: string }[];
}

const HOUR = 3_600_000;
const BAR_DAYS = 400;
const REACTION_MIN_AGE_MS = 6 * 86_400_000;

function toEvent(at: Date): PastEvent {
  const hour = Number(format(at, "HH", { in: tz(EXCHANGE_TZ) }));
  return { newsDate: easternDate(at), afterClose: hour >= 16 };
}

async function loadBars(deps: ProfileDeps, symbol: string): Promise<{ bars: DailyBar[]; error: string | null }> {
  try {
    const bars = await deps.broker.getDailyBars(symbol, BAR_DAYS);
    return { bars, error: bars.length === 0 ? "no_bars" : null };
  } catch (err) {
    return { bars: [], error: `bars_error: ${safeErrorText(err).slice(0, 100)}` };
  }
}

export async function buildRiskProfile(deps: ProfileDeps, args: ProfileArgs): Promise<RiskProfile> {
  const symbol = args.symbol.toUpperCase();
  const { now } = deps;
  const idScope = deps.negativeIds ? sql`${newsItems.alpacaNewsId} < 0` : sql`${newsItems.alpacaNewsId} > 0`;

  const [{ bars, error: barsError }, financials] = await Promise.all([loadBars(deps, symbol), deps.sec.getSummary(symbol).catch((e): SecResult => ({ status: "unavailable", reason: `sec_error: ${safeErrorText(e).slice(0, 80)}` }))]);

  const entry = Number(args.entryPrice);
  const stats = bars.length > 0 ? priceStats(bars, entry) : null;
  const price: RiskProfile["price"] = stats ? { status: "ok", stats } : { status: "unavailable", reason: barsError ?? "not_enough_history" };

  // Past reactions to the same catalyst type, from our own stored judgements.
  let reactions: RiskProfile["reactions"] = { status: "unavailable", reason: "no_catalyst_type_or_bars" };
  if (args.catalystType && bars.length > 0) {
    try {
      const rows = await deps.db
        .select({ publishedAt: newsItems.publishedAt })
        .from(judgements)
        .innerJoin(newsItems, eq(judgements.newsItemId, newsItems.id))
        .where(
          and(
            eq(judgements.ticker, symbol),
            eq(judgements.catalystType, args.catalystType),
            eq(judgements.decision, "BUY"),
            eq(judgements.valid, true),
            lt(newsItems.publishedAt, new Date(now.getTime() - REACTION_MIN_AGE_MS)),
            sql`${newsItems.id} <> ${args.newsItemId}`,
            idScope,
          ),
        )
        .orderBy(desc(newsItems.publishedAt))
        .limit(30);
      reactions = { status: "ok", summary: summariseReactions(bars, rows.map((r) => toEvent(r.publishedAt))) };
    } catch (err) {
      reactions = { status: "unavailable", reason: `reactions_error: ${safeErrorText(err).slice(0, 80)}` };
    }
  }

  // Earnings proximity from stored headlines (see earnings.ts for the limits).
  let earnings: EarningsCheck = { status: "unavailable", soon: false, source: "none", evidence: null };
  try {
    const recent = await deps.db
      .select({ headline: newsItems.headline, summary: newsItems.summary, publishedAt: newsItems.publishedAt })
      .from(newsItems)
      .where(and(gte(newsItems.publishedAt, new Date(now.getTime() - 5 * 86_400_000)), sql`${newsItems.symbols} @> ARRAY[${symbol}]::text[]`, idScope))
      .orderBy(desc(newsItems.publishedAt))
      .limit(60);
    earnings = await (deps.earnings ?? newsHeuristicEarnings).check({ symbol, now, news: recent });
  } catch (err) {
    earnings = { status: "unavailable", soon: false, source: "error", evidence: safeErrorText(err).slice(0, 80) };
  }

  // 48 hour live news recheck: assess unassessed items (bounded), then read every stored assessment.
  let assessed = 0;
  let failed = 0;
  let note: string | null = null;
  const since = new Date(now.getTime() - 48 * HOUR);
  if (deps.assess) {
    try {
      const r = await assessRecentNews(deps.db, deps.assess, { symbol, since, limit: 5, exclude: [args.newsItemId], negativeIds: deps.negativeIds === true });
      assessed = r.attempted;
      failed = r.failed;
    } catch (err) {
      failed += 1;
      note = `assess_error: ${safeErrorText(err).slice(0, 80)}`;
    }
  } else note = "no_llm: only stored assessments were used";
  let negative: NegativeNews[] = [];
  try {
    const rows = await assessmentsSince(deps.db, symbol, since, { negativeIds: deps.negativeIds === true });
    negative = rows
      .filter((r) => r.newsItemId !== args.newsItemId && isNewsReversal({ direction: r.direction, conviction: r.conviction }))
      .map((r) => ({ headline: r.headline, url: r.url, reason: r.reason, conviction: Number(r.conviction) }));
  } catch (err) {
    failed += 1;
    note = `recheck_read_error: ${safeErrorText(err).slice(0, 80)}`;
  }
  const newsRecheck: RiskProfile["newsRecheck"] = { status: failed > 0 || note ? "degraded" : "ok", assessed, failed, negative, note };

  const quality = scoreQuality({
    price: stats,
    reactions: reactions.status === "ok" ? reactions.summary : null,
    financials: financials.status === "ok" ? { flags: financials.summary.flags, lossQuarters: financials.summary.lossQuarters, quartersSeen: Math.min(4, financials.summary.netIncome.length) } : null,
  });

  const atrStr = stats?.atr14 != null ? String(stats.atr14) : null;
  const stop = computeInitialStop({ entry: args.entryPrice, atr: atrStr, quality: String(quality.score) });
  const stopUnavailableReason = stop ? null : price.status === "unavailable" ? `no_price_history (${price.reason})` : "atr_unavailable";

  const blocks: RiskProfile["blocks"] = [];
  if (negative.length > 0) {
    blocks.push({ code: "conflicting_news", reason: `A clearly negative article in the last 48 hours: ${negative[0].headline.slice(0, 120)}` });
  }
  if (earningsBlocks(earnings, args.catalystType, args.headline)) {
    blocks.push({ code: "earnings_soon", reason: `Earnings look imminent (${earnings.evidence ?? "news mention"}) and this catalyst is not the result` });
  }

  return {
    symbol,
    asOf: now.toISOString(),
    price,
    reactions,
    financials,
    earnings,
    newsRecheck,
    quality,
    stop,
    stopUnavailableReason,
    atr: atrStr,
    blocks,
  };
}
