import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { llmUsage } from "./reporting";

// Research plane: ingested news and Gemini's BUY/SKIP judgement per article (FND-07 "classifications").
export const newsItems = pgTable(
  "news_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    alpacaNewsId: bigint("alpaca_news_id", { mode: "number" }).notNull(),
    headline: text("headline").notNull(),
    summary: text("summary"),
    contentSnapshot: text("content_snapshot"),
    url: text("url"),
    urlStatus: text("url_status"),
    urlCheckedAt: timestamp("url_checked_at", { withTimezone: true }),
    source: text("source"),
    author: text("author"),
    symbols: text("symbols").array().notNull().default(sql`'{}'::text[]`),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    contentHash: text("content_hash"),
    status: text("status").notNull().default("new"),
    reasonCode: text("reason_code"),
    raw: jsonb("raw"),
  },
  (t) => [
    uniqueIndex("news_items_alpaca_news_id_uq").on(t.alpacaNewsId),
    index("news_items_content_hash_idx").on(t.contentHash),
    index("news_items_status_idx").on(t.status, t.publishedAt.desc()),
    check("news_items_status_ck", sql`${t.status} in ('new','filtered','judged','skipped','failed')`),
  ],
);

export const judgements = pgTable(
  "judgements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    newsItemId: uuid("news_item_id")
      .notNull()
      .references(() => newsItems.id),
    ticker: text("ticker"),
    decision: text("decision").notNull(),
    conviction: numeric("conviction", { precision: 4, scale: 3 }),
    catalystType: text("catalyst_type"),
    evidenceQuote: text("evidence_quote"),
    reason: text("reason"),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    llmUsageId: uuid("llm_usage_id").references(() => llmUsage.id),
    valid: boolean("valid").notNull().default(true),
    invalidReason: text("invalid_reason"),
    rawOutput: jsonb("raw_output"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("judgements_news_prompt_model_uq").on(t.newsItemId, t.promptVersion, t.model),
    index("judgements_news_item_id_idx").on(t.newsItemId),
    index("judgements_llm_usage_id_idx").on(t.llmUsageId),
    check("judgements_decision_ck", sql`${t.decision} in ('BUY','SKIP')`),
    check("judgements_conviction_ck", sql`${t.conviction} between 0 and 1`),
  ],
);
