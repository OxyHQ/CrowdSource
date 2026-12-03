-- oxy:deploy-phase=pre
CREATE TABLE "reputation_civic_history" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"user_ids" text[] NOT NULL,
	"doc" jsonb NOT NULL,
	"import_batch" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_civic_history_kind_check" CHECK ("reputation_civic_history"."kind" in ('validation_request', 'validator_affinity'))
);
--> statement-breakpoint
CREATE TABLE "reputation_vouches" (
	"vouch_id" text PRIMARY KEY NOT NULL,
	"voucher_user_id" text NOT NULL,
	"subject_user_id" text NOT NULL,
	"stake" integer NOT NULL,
	"status" text NOT NULL,
	"vouched_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"origin" text DEFAULT 'crowdsource' NOT NULL,
	"import_batch" text,
	"legacy" jsonb,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_vouches_status_check" CHECK ("reputation_vouches"."status" in ('active', 'withdrawn', 'slashed')),
	CONSTRAINT "reputation_vouches_stake_check" CHECK ("reputation_vouches"."stake" >= 0),
	CONSTRAINT "reputation_vouches_not_self_check" CHECK ("reputation_vouches"."voucher_user_id" <> "reputation_vouches"."subject_user_id"),
	CONSTRAINT "reputation_vouches_import_batch_check" CHECK (("reputation_vouches"."origin" = 'oxy_import') = ("reputation_vouches"."import_batch" is not null))
);
--> statement-breakpoint
CREATE INDEX "reputation_civic_history_batch_idx" ON "reputation_civic_history" USING btree ("import_batch");--> statement-breakpoint
CREATE INDEX "reputation_vouches_subject_idx" ON "reputation_vouches" USING btree ("subject_user_id");--> statement-breakpoint
CREATE INDEX "reputation_vouches_voucher_idx" ON "reputation_vouches" USING btree ("voucher_user_id");