ALTER TABLE "trades" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "score_components" jsonb;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "gate_results" jsonb;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "planned_exit_date" date;