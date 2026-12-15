import { desc, lte } from "drizzle-orm";
import { z } from "zod";
import type { getDb } from "@/db/client";
import { ruleVersions } from "@/db/schema/rules";

// Tunable rules (D-14). Hard limits (paper only, cash >= 0, 10% cap, exit within 3 sessions) are
// NOT keys here: nothing an email or a config row says can move them.
type Db = Pick<ReturnType<typeof getDb>, "select">;

export const RuleConfigSchema = z
  .object({
    min_score: z.number().min(0.5).max(1),
    base_position_pct: z.number().min(0.01).max(0.09),
    target_position_pct: z.number().min(0.01).max(0.09),
    max_open_positions: z.number().int().min(1).max(20),
    hold_sessions: z.number().int().min(1).max(3),
    cash_buffer_usd: z.number().min(0).max(10000),
    limit_buffer_bps: z.number().int().min(5).max(200),
    max_spread_bps: z.number().int().min(5).max(300),
    min_price_usd: z.number().min(1).max(1000),
    entry_delay_minutes: z.number().int().min(0).max(60),
    no_entry_last_minutes: z.number().int().min(0).max(120),
    signal_max_age_minutes: z.number().int().min(30).max(4320),
    max_judgements_per_tick: z.number().int().min(1).max(200),
    max_symbols_per_article: z.number().int().min(1).max(10),
    exit_window_minutes: z.number().int().min(15).max(390),
    exit_extra_attempts_minutes: z.number().int().min(15).max(120),
  })
  .strict()
  .refine((c) => c.base_position_pct <= c.target_position_pct, {
    message: "base_position_pct must not exceed target_position_pct",
    path: ["base_position_pct"],
  });

export type RuleConfig = z.infer<typeof RuleConfigSchema>;

export const DEFAULT_RULES: RuleConfig = {
  min_score: 0.65,
  base_position_pct: 0.03,
  target_position_pct: 0.09,
  max_open_positions: 10,
  hold_sessions: 2,
  cash_buffer_usd: 500,
  limit_buffer_bps: 50,
  max_spread_bps: 75,
  min_price_usd: 5,
  entry_delay_minutes: 10,
  no_entry_last_minutes: 30,
  signal_max_age_minutes: 1200,
  max_judgements_per_tick: 40,
  max_symbols_per_article: 3,
  exit_window_minutes: 60,
  exit_extra_attempts_minutes: 45,
};

export interface ActiveRules {
  id: string;
  version: number;
  config: RuleConfig;
}

/** Newest rule_versions row whose effective_from has passed. Throws RULES_UNAVAILABLE when none. */
export async function loadActiveRules(db: Db, now: Date): Promise<ActiveRules> {
  const rows = await db
    .select()
    .from(ruleVersions)
    .where(lte(ruleVersions.effectiveFrom, now))
    .orderBy(desc(ruleVersions.version))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("RULES_UNAVAILABLE");
  return { id: row.id, version: row.version, config: RuleConfigSchema.parse(row.config) };
}
