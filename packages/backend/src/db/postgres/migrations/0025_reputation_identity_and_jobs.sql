-- oxy:deploy-phase=pre
-- Two new tables, one index and one nullable column: the previous image reads none of
-- them, so they apply before the rollout. No existing constraint changes and no row
-- changes.
CREATE TABLE "reputation_account_links" (
	"user_id" text NOT NULL,
	"linked_user_id" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_account_links_user_id_linked_user_id_pk" PRIMARY KEY("user_id","linked_user_id"),
	CONSTRAINT "reputation_account_links_not_self_check" CHECK ("reputation_account_links"."user_id" <> "reputation_account_links"."linked_user_id"),
	CONSTRAINT "reputation_account_links_source_check" CHECK ("reputation_account_links"."source" in ('identity_signal'))
);
--> statement-breakpoint
CREATE TABLE "reputation_job_runs" (
	"job" text PRIMARY KEY NOT NULL,
	"last_run_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD COLUMN "identity_source_application_id" text;--> statement-breakpoint
CREATE INDEX "reputation_account_links_linked_idx" ON "reputation_account_links" USING btree ("linked_user_id");