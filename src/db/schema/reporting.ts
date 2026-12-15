import { boolean, index, integer, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
