CREATE TABLE "access_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"verdict" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_checks_kind_ck" CHECK ("access_checks"."kind" in ('alpaca','alpaca-news','gmail','gemini','schedules')),
	CONSTRAINT "access_checks_verdict_ck" CHECK ("access_checks"."verdict" in ('go','no-go','partial'))
);
--> statement-breakpoint
CREATE TABLE "cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "locks" (
	"name" text PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_flags" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "trading_calendar" (
	"date" date PRIMARY KEY NOT NULL,
	"open_utc" timestamp with time zone NOT NULL,
	"close_utc" timestamp with time zone NOT NULL,
	"open_local" text NOT NULL,
	"close_local" text NOT NULL,
	"early_close" boolean NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_snapshots" (
	"date" date PRIMARY KEY NOT NULL,
	"equity_open" numeric(20, 6),
	"equity_close" numeric(20, 6),
	"day_pnl" numeric(20, 6),
	"cum_pnl" numeric(20, 6),
	"return_pct" numeric(14, 6),
	"trades_opened" integer DEFAULT 0 NOT NULL,
	"trades_closed" integer DEFAULT 0 NOT NULL,
	"wins" integer DEFAULT 0 NOT NULL,
	"losses" integer DEFAULT 0 NOT NULL,
	"llm_cost_usd" numeric(18, 9),
	"infra_cost_est_usd" numeric(18, 9),
	"rule_version_id" uuid,
	"news_seen" integer DEFAULT 0 NOT NULL,
	"signals_created" integer DEFAULT 0 NOT NULL,
	"signals_rejected" integer DEFAULT 0 NOT NULL,
	"breaches" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "equity_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"equity" numeric(20, 6) NOT NULL,
	"cash" numeric(20, 6) NOT NULL,
	"long_market_value" numeric(20, 6),
	"positions" jsonb,
	"source" text,
	CONSTRAINT "equity_snapshots_kind_ck" CHECK ("equity_snapshots"."kind" in ('intraday','open','close'))
);
--> statement-breakpoint
CREATE TABLE "families" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"display_name" text NOT NULL,
	"share_numerator" integer NOT NULL,
	"share_denominator" integer DEFAULT 14 NOT NULL,
	"is_representative" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_trust" (
	"dimension" text NOT NULL,
	"key" text NOT NULL,
	"weight" numeric(12, 6) DEFAULT '1' NOT NULL,
	"alpha" numeric(12, 6) DEFAULT '1' NOT NULL,
	"beta" numeric(12, 6) DEFAULT '1' NOT NULL,
	"n_trades" integer DEFAULT 0 NOT NULL,
	"wins" integer DEFAULT 0 NOT NULL,
	"sum_pnl_pct" numeric(14, 6) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_trust_pk" PRIMARY KEY("dimension","key"),
	CONSTRAINT "source_trust_dimension_ck" CHECK ("source_trust"."dimension" in ('source','author','catalyst_type','source_x_catalyst'))
);
--> statement-breakpoint
CREATE TABLE "trust_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trade_id" uuid NOT NULL,
	"dimension" text NOT NULL,
	"key" text NOT NULL,
	"before" numeric(12, 6),
	"after" numeric(12, 6),
	"pnl_pct" numeric(14, 6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trust_events_dimension_ck" CHECK ("trust_events"."dimension" in ('source','author','catalyst_type','source_x_catalyst'))
);
--> statement-breakpoint
CREATE TABLE "emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"gmail_message_id" text NOT NULL,
	"rfc_message_id" text,
	"direction" text NOT NULL,
	"from_addr" text,
	"subject" text,
	"body_text" text,
	"received_at" timestamp with time zone,
	"status" text DEFAULT 'received' NOT NULL,
	"parsed" jsonb,
	"auth_results" jsonb,
	"reject_reason" text,
	"rule_version_id" uuid,
	"llm_usage_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "emails_direction_ck" CHECK ("emails"."direction" in ('in','out'))
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_date" date NOT NULL,
	"kind" text NOT NULL,
	"fact_pack" jsonb,
	"body_html" text,
	"body_text" text,
	"status" text DEFAULT 'building' NOT NULL,
	"gmail_message_id" text,
	"llm_usage_id" uuid,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_kind_ck" CHECK ("reports"."kind" in ('pre_open','post_close_wrap')),
	CONSTRAINT "reports_status_ck" CHECK ("reports"."status" in ('building','sending','sent','failed'))
);
--> statement-breakpoint
ALTER TABLE "daily_snapshots" ADD CONSTRAINT "daily_snapshots_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_events" ADD CONSTRAINT "trust_events_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_llm_usage_id_llm_usage_id_fk" FOREIGN KEY ("llm_usage_id") REFERENCES "public"."llm_usage"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_llm_usage_id_llm_usage_id_fk" FOREIGN KEY ("llm_usage_id") REFERENCES "public"."llm_usage"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_checks_kind_created_at_idx" ON "access_checks" USING btree ("kind","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "daily_snapshots_rule_version_id_idx" ON "daily_snapshots" USING btree ("rule_version_id");--> statement-breakpoint
CREATE INDEX "equity_snapshots_ts_idx" ON "equity_snapshots" USING btree ("ts" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "families_slug_uq" ON "families" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "trust_events_trade_dimension_key_uq" ON "trust_events" USING btree ("trade_id","dimension","key");--> statement-breakpoint
CREATE INDEX "trust_events_trade_id_idx" ON "trust_events" USING btree ("trade_id");--> statement-breakpoint
CREATE UNIQUE INDEX "emails_gmail_message_id_uq" ON "emails" USING btree ("gmail_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "emails_rfc_message_id_in_uq" ON "emails" USING btree ("rfc_message_id") WHERE "emails"."direction" = 'in';--> statement-breakpoint
CREATE INDEX "emails_rule_version_id_idx" ON "emails" USING btree ("rule_version_id");--> statement-breakpoint
CREATE INDEX "emails_llm_usage_id_idx" ON "emails" USING btree ("llm_usage_id");--> statement-breakpoint
CREATE INDEX "emails_received_at_idx" ON "emails" USING btree ("received_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "reports_report_date_kind_uq" ON "reports" USING btree ("report_date","kind");--> statement-breakpoint
CREATE INDEX "reports_llm_usage_id_idx" ON "reports" USING btree ("llm_usage_id");--> statement-breakpoint
ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_source_email_id_emails_id_fk" FOREIGN KEY ("source_email_id") REFERENCES "public"."emails"("id") ON DELETE no action ON UPDATE no action;