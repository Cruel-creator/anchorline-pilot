CREATE TABLE "fills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alpaca_activity_id" text NOT NULL,
	"order_id" uuid NOT NULL,
	"qty" numeric(20, 6) NOT NULL,
	"price" numeric(20, 6) NOT NULL,
	"transaction_time" timestamp with time zone,
	"raw" jsonb
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_order_id" text NOT NULL,
	"alpaca_order_id" text,
	"trade_id" uuid NOT NULL,
	"signal_id" uuid,
	"news_item_id" uuid NOT NULL,
	"side" text NOT NULL,
	"type" text DEFAULT 'market' NOT NULL,
	"tif" text DEFAULT 'day' NOT NULL,
	"qty" integer,
	"limit_price" numeric(20, 6),
	"status" text DEFAULT 'pending' NOT NULL,
	"alpaca_status" text,
	"filled_qty" numeric(20, 6),
	"filled_avg_price" numeric(20, 6),
	"submitted_at" timestamp with time zone,
	"risk_decision_id" uuid,
	"rule_version_id" uuid,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_client_order_id_len_ck" CHECK (char_length("orders"."client_order_id") <= 48),
	CONSTRAINT "orders_side_ck" CHECK ("orders"."side" in ('buy','sell'))
);
--> statement-breakpoint
CREATE TABLE "risk_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"signal_id" uuid,
	"exit_trade_id" uuid,
	"intent" jsonb NOT NULL,
	"snapshot_digest" jsonb,
	"checks" jsonb,
	"approved" boolean NOT NULL,
	"adjusted_qty" integer,
	"rule_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"news_item_id" uuid NOT NULL,
	"judgement_id" uuid NOT NULL,
	"symbol" text NOT NULL,
	"conviction" numeric(4, 3),
	"trust_multiplier_used" numeric(10, 6),
	"score" numeric(12, 6),
	"threshold_used" numeric(12, 6),
	"target_notional" numeric(20, 6),
	"ref_price" numeric(20, 6),
	"status" text DEFAULT 'queued' NOT NULL,
	"eligible_from" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"rationale" text,
	"rule_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signals_status_ck" CHECK ("signals"."status" in ('queued','approved','rejected','expired','consumed'))
);
--> statement-breakpoint
CREATE TABLE "trades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"signal_id" uuid NOT NULL,
	"news_item_id" uuid NOT NULL,
	"symbol" text NOT NULL,
	"status" text DEFAULT 'pending_entry' NOT NULL,
	"qty_open" integer DEFAULT 0 NOT NULL,
	"entry_at" timestamp with time zone,
	"avg_entry" numeric(20, 6),
	"exit_by_date" date,
	"exit_at" timestamp with time zone,
	"avg_exit" numeric(20, 6),
	"exit_reason" text,
	"realized_pnl" numeric(20, 6),
	"realized_pnl_pct" numeric(12, 6),
	"breach" boolean DEFAULT false NOT NULL,
	"rationale" text NOT NULL,
	"headline" text,
	"url" text,
	"rule_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trades_status_ck" CHECK ("trades"."status" in ('pending_entry','open','pending_exit','closed','failed_entry')),
	CONSTRAINT "trades_qty_open_ck" CHECK ("trades"."qty_open" >= 0)
);
--> statement-breakpoint
CREATE TABLE "llm_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"call_kind" text NOT NULL,
	"model" text NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"thinking_tokens" integer DEFAULT 0 NOT NULL,
	"cached_tokens" integer DEFAULT 0 NOT NULL,
	"price_in_per_mtok" numeric(12, 6),
	"price_out_per_mtok" numeric(12, 6),
	"cost_usd" numeric(18, 9),
	"ref_type" text,
	"ref_id" text,
	"ok" boolean NOT NULL,
	"finish_reason" text,
	"latency_ms" integer,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "judgements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"news_item_id" uuid NOT NULL,
	"ticker" text,
	"decision" text NOT NULL,
	"conviction" numeric(4, 3),
	"catalyst_type" text,
	"evidence_quote" text,
	"reason" text,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"llm_usage_id" uuid,
	"valid" boolean DEFAULT true NOT NULL,
	"invalid_reason" text,
	"raw_output" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "judgements_decision_ck" CHECK ("judgements"."decision" in ('BUY','SKIP')),
	CONSTRAINT "judgements_conviction_ck" CHECK ("judgements"."conviction" between 0 and 1)
);
--> statement-breakpoint
CREATE TABLE "news_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alpaca_news_id" bigint NOT NULL,
	"headline" text NOT NULL,
	"summary" text,
	"content_snapshot" text,
	"url" text,
	"url_status" text,
	"url_checked_at" timestamp with time zone,
	"source" text,
	"author" text,
	"symbols" text[] DEFAULT '{}'::text[] NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"source_updated_at" timestamp with time zone,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content_hash" text,
	"status" text DEFAULT 'new' NOT NULL,
	"reason_code" text,
	"raw" jsonb,
	CONSTRAINT "news_items_status_ck" CHECK ("news_items"."status" in ('new','filtered','judged','skipped','failed'))
);
--> statement-breakpoint
CREATE TABLE "rule_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer GENERATED ALWAYS AS IDENTITY (sequence name "rule_versions_version_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"parent_id" uuid,
	"config" jsonb NOT NULL,
	"diff" jsonb,
	"source_email_id" uuid,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_news_item_id_news_items_id_fk" FOREIGN KEY ("news_item_id") REFERENCES "public"."news_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_risk_decision_id_risk_decisions_id_fk" FOREIGN KEY ("risk_decision_id") REFERENCES "public"."risk_decisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_decisions" ADD CONSTRAINT "risk_decisions_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_decisions" ADD CONSTRAINT "risk_decisions_exit_trade_id_trades_id_fk" FOREIGN KEY ("exit_trade_id") REFERENCES "public"."trades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_decisions" ADD CONSTRAINT "risk_decisions_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_news_item_id_news_items_id_fk" FOREIGN KEY ("news_item_id") REFERENCES "public"."news_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_judgement_id_judgements_id_fk" FOREIGN KEY ("judgement_id") REFERENCES "public"."judgements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_news_item_id_news_items_id_fk" FOREIGN KEY ("news_item_id") REFERENCES "public"."news_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgements" ADD CONSTRAINT "judgements_news_item_id_news_items_id_fk" FOREIGN KEY ("news_item_id") REFERENCES "public"."news_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgements" ADD CONSTRAINT "judgements_llm_usage_id_llm_usage_id_fk" FOREIGN KEY ("llm_usage_id") REFERENCES "public"."llm_usage"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_parent_id_rule_versions_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fills_alpaca_activity_id_uq" ON "fills" USING btree ("alpaca_activity_id");--> statement-breakpoint
CREATE INDEX "fills_order_id_idx" ON "fills" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_client_order_id_uq" ON "orders" USING btree ("client_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_alpaca_order_id_uq" ON "orders" USING btree ("alpaca_order_id");--> statement-breakpoint
CREATE INDEX "orders_trade_id_idx" ON "orders" USING btree ("trade_id");--> statement-breakpoint
CREATE INDEX "orders_signal_id_idx" ON "orders" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "orders_news_item_id_idx" ON "orders" USING btree ("news_item_id");--> statement-breakpoint
CREATE INDEX "orders_risk_decision_id_idx" ON "orders" USING btree ("risk_decision_id");--> statement-breakpoint
CREATE INDEX "orders_rule_version_id_idx" ON "orders" USING btree ("rule_version_id");--> statement-breakpoint
CREATE INDEX "risk_decisions_signal_id_idx" ON "risk_decisions" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "risk_decisions_exit_trade_id_idx" ON "risk_decisions" USING btree ("exit_trade_id");--> statement-breakpoint
CREATE INDEX "risk_decisions_rule_version_id_idx" ON "risk_decisions" USING btree ("rule_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "signals_news_item_symbol_uq" ON "signals" USING btree ("news_item_id","symbol");--> statement-breakpoint
CREATE INDEX "signals_news_item_id_idx" ON "signals" USING btree ("news_item_id");--> statement-breakpoint
CREATE INDEX "signals_judgement_id_idx" ON "signals" USING btree ("judgement_id");--> statement-breakpoint
CREATE INDEX "signals_rule_version_id_idx" ON "signals" USING btree ("rule_version_id");--> statement-breakpoint
CREATE INDEX "signals_status_idx" ON "signals" USING btree ("status","eligible_from");--> statement-breakpoint
CREATE UNIQUE INDEX "trades_signal_id_uq" ON "trades" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "trades_news_item_id_idx" ON "trades" USING btree ("news_item_id");--> statement-breakpoint
CREATE INDEX "trades_rule_version_id_idx" ON "trades" USING btree ("rule_version_id");--> statement-breakpoint
CREATE INDEX "trades_status_idx" ON "trades" USING btree ("status");--> statement-breakpoint
CREATE INDEX "llm_usage_ts_idx" ON "llm_usage" USING btree ("ts" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "llm_usage_call_kind_idx" ON "llm_usage" USING btree ("call_kind","ts" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "judgements_news_prompt_model_uq" ON "judgements" USING btree ("news_item_id","prompt_version","model");--> statement-breakpoint
CREATE INDEX "judgements_news_item_id_idx" ON "judgements" USING btree ("news_item_id");--> statement-breakpoint
CREATE INDEX "judgements_llm_usage_id_idx" ON "judgements" USING btree ("llm_usage_id");--> statement-breakpoint
CREATE UNIQUE INDEX "news_items_alpaca_news_id_uq" ON "news_items" USING btree ("alpaca_news_id");--> statement-breakpoint
CREATE INDEX "news_items_content_hash_idx" ON "news_items" USING btree ("content_hash");--> statement-breakpoint
CREATE INDEX "news_items_status_idx" ON "news_items" USING btree ("status","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "rule_versions_version_uq" ON "rule_versions" USING btree ("version");--> statement-breakpoint
CREATE INDEX "rule_versions_parent_id_idx" ON "rule_versions" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "rule_versions_source_email_id_idx" ON "rule_versions" USING btree ("source_email_id");
--> statement-breakpoint
CREATE FUNCTION "rule_versions_block_mutation"() RETURNS trigger AS $fn$
BEGIN
	RAISE EXCEPTION 'rule_versions is append-only';
END;
$fn$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "rule_versions_append_only" BEFORE UPDATE OR DELETE ON "rule_versions" FOR EACH ROW EXECUTE FUNCTION "rule_versions_block_mutation"();
