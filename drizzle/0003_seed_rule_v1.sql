-- Rule version 1 = the code defaults (D-10, D-14). The JSON literal is DEFAULT_RULES, printed by script.
-- Guarded: a database that already has any rule version is left untouched. rule_versions is append-only.
INSERT INTO "rule_versions" ("config", "diff", "effective_from", "created_by")
SELECT '{"min_score":0.65,"base_position_pct":0.03,"target_position_pct":0.09,"max_open_positions":10,"hold_sessions":2,"cash_buffer_usd":500,"limit_buffer_bps":50,"max_spread_bps":75,"min_price_usd":5,"entry_delay_minutes":10,"no_entry_last_minutes":30,"signal_max_age_minutes":1200,"max_judgements_per_tick":40,"max_symbols_per_article":3,"exit_window_minutes":60,"exit_extra_attempts_minutes":45}'::jsonb,
       '{}'::jsonb,
       now(),
       'seed:v1'
WHERE NOT EXISTS (SELECT 1 FROM "rule_versions");
