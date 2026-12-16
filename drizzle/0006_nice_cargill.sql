CREATE TABLE "news_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"news_item_id" uuid NOT NULL,
	"symbol" text NOT NULL,
	"direction" text NOT NULL,
	"conviction" numeric(4, 3) NOT NULL,
	"reason" text,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "news_assessments_direction_ck" CHECK ("news_assessments"."direction" in ('negative','neutral','positive'))
);
--> statement-breakpoint
CREATE TABLE "sec_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"payload" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stop_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trade_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"old_stop" numeric(20, 6),
	"new_stop" numeric(20, 6) NOT NULL,
	"price" numeric(20, 6),
	"atr" numeric(20, 6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stop_history_kind_ck" CHECK ("stop_history"."kind" in ('initial','breakeven','trail'))
);
--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "atr" numeric(20, 6);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "initial_stop" numeric(20, 6);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "stop_price" numeric(20, 6);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "target_price" numeric(20, 6);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "highest_price" numeric(20, 6);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "trail_state" text;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "quality_score" numeric(5, 3);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "sector" text;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "risk_profile" jsonb;--> statement-breakpoint
ALTER TABLE "news_assessments" ADD CONSTRAINT "news_assessments_news_item_id_news_items_id_fk" FOREIGN KEY ("news_item_id") REFERENCES "public"."news_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stop_history" ADD CONSTRAINT "stop_history_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "news_assessments_item_symbol_prompt_uq" ON "news_assessments" USING btree ("news_item_id","symbol","prompt_version");--> statement-breakpoint
CREATE INDEX "news_assessments_symbol_idx" ON "news_assessments" USING btree ("symbol","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "stop_history_trade_id_idx" ON "stop_history" USING btree ("trade_id","created_at");