import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { judgements, newsItems } from "./research";
import { ruleVersions } from "./rules";

// Execution plane: the traceability chain news_item -> judgement -> signal -> trade -> order -> fill.
// Core Value: no trade or order can exist without a news_item and (for trades) a written rationale.
const money = (name: string) => numeric(name, { precision: 20, scale: 6 });

export const signals = pgTable(
  "signals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    newsItemId: uuid("news_item_id")
      .notNull()
      .references(() => newsItems.id),
    judgementId: uuid("judgement_id")
      .notNull()
      .references(() => judgements.id),
    symbol: text("symbol").notNull(),
    conviction: numeric("conviction", { precision: 4, scale: 3 }),
    trustMultiplierUsed: numeric("trust_multiplier_used", { precision: 10, scale: 6 }),
    score: numeric("score", { precision: 12, scale: 6 }),
    thresholdUsed: numeric("threshold_used", { precision: 12, scale: 6 }),
    targetNotional: money("target_notional"),
    refPrice: money("ref_price"),
    status: text("status").notNull().default("queued"),
    eligibleFrom: timestamp("eligible_from", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    rationale: text("rationale"),
    ruleVersionId: uuid("rule_version_id").references(() => ruleVersions.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("signals_news_item_symbol_uq").on(t.newsItemId, t.symbol),
    index("signals_news_item_id_idx").on(t.newsItemId),
    index("signals_judgement_id_idx").on(t.judgementId),
    index("signals_rule_version_id_idx").on(t.ruleVersionId),
    index("signals_status_idx").on(t.status, t.eligibleFrom),
    check("signals_status_ck", sql`${t.status} in ('queued','approved','rejected','expired','consumed')`),
  ],
);

export const trades = pgTable(
  "trades",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    signalId: uuid("signal_id")
      .notNull()
      .references(() => signals.id),
    newsItemId: uuid("news_item_id")
      .notNull()
      .references(() => newsItems.id),
    symbol: text("symbol").notNull(),
    status: text("status").notNull().default("pending_entry"),
    qtyOpen: integer("qty_open").notNull().default(0),
    entryAt: timestamp("entry_at", { withTimezone: true }),
    avgEntry: money("avg_entry"),
    exitByDate: date("exit_by_date"),
    exitAt: timestamp("exit_at", { withTimezone: true }),
    avgExit: money("avg_exit"),
    exitReason: text("exit_reason"),
    realizedPnl: money("realized_pnl"),
    realizedPnlPct: numeric("realized_pnl_pct", { precision: 12, scale: 6 }),
    breach: boolean("breach").notNull().default(false),
    rationale: text("rationale").notNull(),
    headline: text("headline"),
    url: text("url"),
    // Trace columns (D-26). Nullable so the Phase 1 db-verify probes that insert minimal trades keep
    // passing; the application always fills them and plan 02-04 asserts it.
    source: text("source"),
    scoreComponents: jsonb("score_components"),
    gateResults: jsonb("gate_results"),
    plannedExitDate: date("planned_exit_date"),
    ruleVersionId: uuid("rule_version_id").references(() => ruleVersions.id),
    // Risk columns (spec 12.1/12.2), all nullable: legacy and test trades have none.
    atr: money("atr"),
    initialStop: money("initial_stop"),
    stopPrice: money("stop_price"),
    targetPrice: money("target_price"),
    highestPrice: money("highest_price"),
    trailState: text("trail_state"),
    qualityScore: numeric("quality_score", { precision: 5, scale: 3 }),
    sector: text("sector"),
    riskProfile: jsonb("risk_profile"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("trades_signal_id_uq").on(t.signalId),
    index("trades_news_item_id_idx").on(t.newsItemId),
    index("trades_rule_version_id_idx").on(t.ruleVersionId),
    index("trades_status_idx").on(t.status),
    check(
      "trades_status_ck",
      sql`${t.status} in ('pending_entry','open','pending_exit','closed','failed_entry')`,
    ),
    check("trades_qty_open_ck", sql`${t.qtyOpen} >= 0`),
  ],
);

export const riskDecisions = pgTable(
  "risk_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // No FK to a not-yet-existing trade for entries (avoids a cycle); exits reference the trade.
    signalId: uuid("signal_id").references(() => signals.id),
    exitTradeId: uuid("exit_trade_id").references(() => trades.id),
    intent: jsonb("intent").notNull(),
    snapshotDigest: jsonb("snapshot_digest"),
    checks: jsonb("checks"),
    approved: boolean("approved").notNull(),
    adjustedQty: integer("adjusted_qty"),
    ruleVersionId: uuid("rule_version_id").references(() => ruleVersions.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("risk_decisions_signal_id_idx").on(t.signalId),
    index("risk_decisions_exit_trade_id_idx").on(t.exitTradeId),
    index("risk_decisions_rule_version_id_idx").on(t.ruleVersionId),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientOrderId: text("client_order_id").notNull(),
    alpacaOrderId: text("alpaca_order_id"),
    tradeId: uuid("trade_id")
      .notNull()
      .references(() => trades.id),
    signalId: uuid("signal_id").references(() => signals.id),
    newsItemId: uuid("news_item_id")
      .notNull()
      .references(() => newsItems.id),
    side: text("side").notNull(),
    type: text("type").notNull().default("market"),
    tif: text("tif").notNull().default("day"),
    qty: integer("qty"),
    limitPrice: money("limit_price"),
    status: text("status").notNull().default("pending"),
    alpacaStatus: text("alpaca_status"),
    filledQty: numeric("filled_qty", { precision: 20, scale: 6 }),
    filledAvgPrice: money("filled_avg_price"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    riskDecisionId: uuid("risk_decision_id").references(() => riskDecisions.id),
    ruleVersionId: uuid("rule_version_id").references(() => ruleVersions.id),
    raw: jsonb("raw"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("orders_client_order_id_uq").on(t.clientOrderId),
    uniqueIndex("orders_alpaca_order_id_uq").on(t.alpacaOrderId),
    index("orders_trade_id_idx").on(t.tradeId),
    index("orders_signal_id_idx").on(t.signalId),
    index("orders_news_item_id_idx").on(t.newsItemId),
    index("orders_risk_decision_id_idx").on(t.riskDecisionId),
    index("orders_rule_version_id_idx").on(t.ruleVersionId),
    check("orders_client_order_id_len_ck", sql`char_length(${t.clientOrderId}) <= 48`),
    check("orders_side_ck", sql`${t.side} in ('buy','sell')`),
  ],
);

export const fills = pgTable(
  "fills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    alpacaActivityId: text("alpaca_activity_id").notNull(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    qty: numeric("qty", { precision: 20, scale: 6 }).notNull(),
    price: money("price").notNull(),
    transactionTime: timestamp("transaction_time", { withTimezone: true }),
    raw: jsonb("raw"),
  },
  (t) => [
    uniqueIndex("fills_alpaca_activity_id_uq").on(t.alpacaActivityId),
    index("fills_order_id_idx").on(t.orderId),
  ],
);

// Every change to a trade's stop (initial, breakeven, trail), so the trade page can show how it moved.
export const stopHistory = pgTable(
  "stop_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tradeId: uuid("trade_id")
      .notNull()
      .references(() => trades.id),
    kind: text("kind").notNull(),
    oldStop: money("old_stop"),
    newStop: money("new_stop").notNull(),
    /** The trade price that triggered the change. */
    price: money("price"),
    atr: money("atr"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("stop_history_trade_id_idx").on(t.tradeId, t.createdAt),
    check("stop_history_kind_ck", sql`${t.kind} in ('initial','breakeven','trail')`),
  ],
);

// Gemini's read of one article for one held or candidate symbol (negative / neutral / positive). Feeds the
// news-reversal exit and the 48-hour entry recheck. One row per (article, symbol, prompt version).
export const newsAssessments = pgTable(
  "news_assessments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    newsItemId: uuid("news_item_id")
      .notNull()
      .references(() => newsItems.id),
    symbol: text("symbol").notNull(),
    direction: text("direction").notNull(),
    conviction: numeric("conviction", { precision: 4, scale: 3 }).notNull(),
    reason: text("reason"),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("news_assessments_item_symbol_prompt_uq").on(t.newsItemId, t.symbol, t.promptVersion),
    index("news_assessments_symbol_idx").on(t.symbol, t.createdAt.desc()),
    check("news_assessments_direction_ck", sql`${t.direction} in ('negative','neutral','positive')`),
  ],
);

// Per-key cache of SEC EDGAR data: 'tickers' (ticker to CIK map) and 'cik:<n>' (derived summary). 24 hour TTL.
export const secCache = pgTable("sec_cache", {
  key: text("key").primaryKey(),
  payload: jsonb("payload").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});
