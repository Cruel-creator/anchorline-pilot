CREATE TABLE "job_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job" text NOT NULL,
	"schedule_name" text,
	"execution_id" text NOT NULL,
	"source" text NOT NULL,
	"scheduled_at" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text NOT NULL,
	"stats" jsonb,
	"error" text,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "job_runs_status_ck" CHECK ("job_runs"."status" in ('running','ok','error','skipped_locked','skipped_closed','skipped_stale')),
	CONSTRAINT "job_runs_source_ck" CHECK ("job_runs"."source" in ('schedule','manual'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "job_runs_job_execution_id_uq" ON "job_runs" USING btree ("job","execution_id");--> statement-breakpoint
CREATE INDEX "job_runs_job_started_at_idx" ON "job_runs" USING btree ("job","started_at" DESC NULLS LAST);