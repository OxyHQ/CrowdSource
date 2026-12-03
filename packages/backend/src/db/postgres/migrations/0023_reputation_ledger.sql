-- oxy:deploy-phase=pre
-- Four new tables and their indexes, nothing else: the previous image never reads
-- them, so they apply before the rollout. No existing table is touched and no row
-- changes. The ledger is filled by the reviewed cutover (`reputation-cutover`),
-- never by this migration, and no settings row is seeded: no row means OFF.
CREATE TABLE "reputation_balances" (
	"user_id" text PRIMARY KEY NOT NULL,
	"total" numeric(12, 2) DEFAULT 0 NOT NULL,
	"positive" numeric(12, 2) DEFAULT 0 NOT NULL,
	"negative" numeric(12, 2) DEFAULT 0 NOT NULL,
	"breakdown_content" numeric(12, 2) DEFAULT 0 NOT NULL,
	"breakdown_social" numeric(12, 2) DEFAULT 0 NOT NULL,
	"breakdown_trust" numeric(12, 2) DEFAULT 0 NOT NULL,
	"breakdown_moderation" numeric(12, 2) DEFAULT 0 NOT NULL,
	"breakdown_physical" numeric(12, 2) DEFAULT 0 NOT NULL,
	"breakdown_penalties" numeric(12, 2) DEFAULT 0 NOT NULL,
	"trust_tier" text DEFAULT 'new' NOT NULL,
	"influence_default_weight" double precision DEFAULT 0 NOT NULL,
	"influence_report_weight" double precision DEFAULT 0 NOT NULL,
	"influence_moderation_weight" double precision DEFAULT 0 NOT NULL,
	"influence_ranking_feedback_weight" double precision DEFAULT 0 NOT NULL,
	"reliability_accurate_reports" integer DEFAULT 0 NOT NULL,
	"reliability_rejected_reports" integer DEFAULT 0 NOT NULL,
	"reliability_report_accuracy_score" double precision DEFAULT 0.5 NOT NULL,
	"reliability_abuse_score" double precision DEFAULT 0 NOT NULL,
	"last_transaction_id" text,
	"recalculated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_balances_trust_tier_check" CHECK ("reputation_balances"."trust_tier" in ('restricted', 'new', 'trusted', 'high_trust', 'verified'))
);
--> statement-breakpoint
CREATE TABLE "reputation_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"ledger_enabled" boolean DEFAULT false NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_settings_singleton_check" CHECK ("reputation_settings"."id" = 'reputation')
);
--> statement-breakpoint
CREATE TABLE "reputation_subjects" (
	"user_id" text PRIMARY KEY NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"verified_source" text,
	"import_batch" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_subjects_verified_source_check" CHECK (("reputation_subjects"."verified" = false) or ("reputation_subjects"."verified_source" is not null))
);
--> statement-breakpoint
CREATE TABLE "reputation_transactions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"points" numeric(12, 2) NOT NULL,
	"rule_id" text NOT NULL,
	"rules_version" integer NOT NULL,
	"source_weight" double precision DEFAULT 1 NOT NULL,
	"source_weight_version" integer DEFAULT 0 NOT NULL,
	"daily_decay" double precision DEFAULT 1 NOT NULL,
	"per_source_decay" double precision DEFAULT 1 NOT NULL,
	"source_group_id" text,
	"source_context" text,
	"category" text NOT NULL,
	"application_id" text,
	"credential_id" text,
	"source_event_id" text,
	"source_action_type" text,
	"target_entity_id" text,
	"target_entity_type" text,
	"status" text DEFAULT 'active' NOT NULL,
	"reversed_transaction_id" text,
	"reason" text NOT NULL,
	"decision_id" text,
	"evidence_kind" text,
	"evidence_reference" text,
	"evidence_digest" text,
	"appealable_until" timestamp with time zone,
	"metadata" jsonb,
	"created_by_user_id" text,
	"reviewed_by_user_id" text,
	"reviewed_at" timestamp with time zone,
	"caused_by" text,
	"depth" smallint,
	"origin" text DEFAULT 'crowdsource' NOT NULL,
	"import_batch" text,
	"legacy_application_id" text,
	"legacy_credential_id" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_transactions_category_check" CHECK ("reputation_transactions"."category" in ('content', 'social', 'trust', 'moderation', 'physical', 'penalty', 'other')),
	CONSTRAINT "reputation_transactions_status_check" CHECK ("reputation_transactions"."status" in ('active', 'reversed')),
	CONSTRAINT "reputation_transactions_target_entity_type_check" CHECK ("reputation_transactions"."target_entity_type" is null or "reputation_transactions"."target_entity_type" in ('post', 'comment', 'report', 'purchase', 'event', 'check_in', 'manual_review', 'user', 'other')),
	CONSTRAINT "reputation_transactions_evidence_kind_check" CHECK ("reputation_transactions"."evidence_kind" is null or "reputation_transactions"."evidence_kind" in ('signed_event', 'counterparty_attestation', 'document_digest', 'jury_decision')),
	CONSTRAINT "reputation_transactions_origin_check" CHECK ("reputation_transactions"."origin" in ('crowdsource', 'oxy_import')),
	CONSTRAINT "reputation_transactions_depth_check" CHECK ("reputation_transactions"."depth" is null or "reputation_transactions"."depth" between 1 and 3),
	CONSTRAINT "reputation_transactions_rules_version_check" CHECK ("reputation_transactions"."rules_version" > 0),
	CONSTRAINT "reputation_transactions_factors_check" CHECK ("reputation_transactions"."source_weight" >= 0 and "reputation_transactions"."source_weight" <= 1.5 and "reputation_transactions"."daily_decay" > 0 and "reputation_transactions"."daily_decay" <= 1 and "reputation_transactions"."per_source_decay" > 0 and "reputation_transactions"."per_source_decay" <= 1 and "reputation_transactions"."source_weight_version" >= 0),
	CONSTRAINT "reputation_transactions_reversal_not_self_check" CHECK ("reputation_transactions"."reversed_transaction_id" is null or "reputation_transactions"."reversed_transaction_id" <> "reputation_transactions"."id"),
	CONSTRAINT "reputation_transactions_import_batch_check" CHECK (("reputation_transactions"."origin" = 'oxy_import') = ("reputation_transactions"."import_batch" is not null)),
	CONSTRAINT "reputation_transactions_deduction_decision_check" CHECK ("reputation_transactions"."points" >= 0 or "reputation_transactions"."decision_id" is not null or "reputation_transactions"."origin" = 'oxy_import'),
	CONSTRAINT "reputation_transactions_single_event_cap_check" CHECK ("reputation_transactions"."origin" = 'oxy_import' or abs("reputation_transactions"."points") <= 50),
	CONSTRAINT "reputation_transactions_evidence_pair_check" CHECK (("reputation_transactions"."evidence_kind" is null) = ("reputation_transactions"."evidence_reference" is null) and ("reputation_transactions"."evidence_digest" is null or "reputation_transactions"."evidence_kind" is not null)),
	CONSTRAINT "reputation_transactions_evidence_required_check" CHECK ("reputation_transactions"."origin" = 'oxy_import' or "reputation_transactions"."reversed_transaction_id" is not null or "reputation_transactions"."evidence_kind" is not null)
);
--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD CONSTRAINT "reputation_transactions_reversed_transaction_id_reputation_transactions_id_fk" FOREIGN KEY ("reversed_transaction_id") REFERENCES "public"."reputation_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reputation_balances_trust_tier_idx" ON "reputation_balances" USING btree ("trust_tier");--> statement-breakpoint
CREATE INDEX "reputation_transactions_user_id_status_idx" ON "reputation_transactions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "reputation_transactions_user_id_created_at_idx" ON "reputation_transactions" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "reputation_transactions_application_id_created_at_idx" ON "reputation_transactions" USING btree ("application_id","created_at" DESC NULLS LAST) WHERE "reputation_transactions"."application_id" is not null;--> statement-breakpoint
CREATE INDEX "reputation_transactions_actor_rule_created_at_idx" ON "reputation_transactions" USING btree ("created_by_user_id","rule_id","created_at" DESC NULLS LAST) WHERE "reputation_transactions"."created_by_user_id" is not null;--> statement-breakpoint
CREATE INDEX "reputation_transactions_user_source_created_at_idx" ON "reputation_transactions" USING btree ("user_id","source_group_id","created_at" DESC NULLS LAST) WHERE "reputation_transactions"."source_group_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "reputation_transactions_source_event_key" ON "reputation_transactions" USING btree ("application_id","source_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reputation_transactions_decision_user_rule_key" ON "reputation_transactions" USING btree ("decision_id","user_id","rule_id") WHERE "reputation_transactions"."decision_id" is not null and "reputation_transactions"."reversed_transaction_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "reputation_transactions_caused_by_user_key" ON "reputation_transactions" USING btree ("caused_by","user_id") WHERE "reputation_transactions"."caused_by" is not null and "reputation_transactions"."reversed_transaction_id" is null;--> statement-breakpoint
CREATE INDEX "reputation_transactions_import_batch_idx" ON "reputation_transactions" USING btree ("import_batch") WHERE "reputation_transactions"."import_batch" is not null;