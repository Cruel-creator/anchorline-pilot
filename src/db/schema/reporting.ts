import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { ruleVersions } from "./rules";

// Reporting plane: LLM cost ledger (COST-01). Money is numeric, never a float.
export const llmUsage = pgTable(
  "llm_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    callKind: text("call_kind").notNull(),
    model: text("model").notNull(),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    thinkingTokens: integer("thinking_tokens").notNull().default(0),
    cachedTokens: integer("cached_tokens").notNull().default(0),
    priceInPerMtok: numeric("price_in_per_mtok", { precision: 12, scale: 6 }),
    priceOutPerMtok: numeric("price_out_per_mtok", { precision: 12, scale: 6 }),
    costUsd: numeric("cost_usd", { precision: 18, scale: 9 }),
    refType: text("ref_type"),
    refId: text("ref_id"),
    ok: boolean("ok").notNull(),
    finishReason: text("finish_reason"),
    latencyMs: integer("latency_ms"),
    error: text("error"),
  },
  (t) => [index("llm_usage_ts_idx").on(t.ts.desc()), index("llm_usage_call_kind_idx").on(t.callKind, t.ts.desc())],
);

const money = (name: string) => numeric(name, { precision: 20, scale: 6 });

export const equitySnapshots = pgTable(
  "equity_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    kind: text("kind").notNull(),
    equity: money("equity").notNull(),
    cash: money("cash").notNull(),
    longMarketValue: money("long_market_value"),
    positions: jsonb("positions"),
    source: text("source"),
  },
  (t) => [
    index("equity_snapshots_ts_idx").on(t.ts.desc()),
    check("equity_snapshots_kind_ck", sql`${t.kind} in ('intraday','open','close')`),
  ],
);

// One row per trading day, upserted idempotently at close.
export const dailySnapshots = pgTable(
  "daily_snapshots",
  {
    date: date("date").primaryKey(),
    equityOpen: money("equity_open"),
    equityClose: money("equity_close"),
    dayPnl: money("day_pnl"),
    cumPnl: money("cum_pnl"),
    returnPct: numeric("return_pct", { precision: 14, scale: 6 }),
    tradesOpened: integer("trades_opened").notNull().default(0),
    tradesClosed: integer("trades_closed").notNull().default(0),
    wins: integer("wins").notNull().default(0),
    losses: integer("losses").notNull().default(0),
    llmCostUsd: numeric("llm_cost_usd", { precision: 18, scale: 9 }),
    infraCostEstUsd: numeric("infra_cost_est_usd", { precision: 18, scale: 9 }),
    ruleVersionId: uuid("rule_version_id").references(() => ruleVersions.id),
    newsSeen: integer("news_seen").notNull().default(0),
    signalsCreated: integer("signals_created").notNull().default(0),
    signalsRejected: integer("signals_rejected").notNull().default(0),
    breaches: integer("breaches").notNull().default(0),
  },
  (t) => [index("daily_snapshots_rule_version_id_idx").on(t.ruleVersionId)],
);

// Overlay only (DASH-03): a family's share of the pilot book, share_numerator / share_denominator.
export const families = pgTable(
  "families",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    displayName: text("display_name").notNull(),
    shareNumerator: integer("share_numerator").notNull(),
    shareDenominator: integer("share_denominator").notNull().default(14),
    isRepresentative: boolean("is_representative").notNull().default(false),
  },
  (t) => [uniqueIndex("families_slug_uq").on(t.slug)],
);
