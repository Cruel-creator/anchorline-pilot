ALTER TABLE "reports" DROP CONSTRAINT "reports_status_ck";--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "send_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_status_ck" CHECK ("reports"."status" in ('building','ready','sending','sent','skipped_unconfigured','failed'));