-- oxy:deploy-phase=pre
-- New nullable or defaulted columns, four new tables and their indexes. The changes to
-- existing constraints only WIDEN or add guards no existing row can fail: the deduction
-- check gains the collusion and fraud reversals, the staff-audit actions gain three
-- values, and the settings gate check binds a column that is new and false everywhere.
-- The previous image's writes satisfy all of them. No row changes.
CREATE TABLE "reputation_consents" (
	"user_id" text NOT NULL,
	"application_id" text NOT NULL,
	"purposes" text[] NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_consents_user_id_application_id_pk" PRIMARY KEY("user_id","application_id")
);
--> statement-breakpoint
CREATE TABLE "reputation_flags" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"subject_user_id" text,
	"source_group_id" text,
	"detail" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_flags_kind_check" CHECK ("reputation_flags"."kind" in ('reciprocity', 'tenant_fraud')),
	CONSTRAINT "reputation_flags_status_check" CHECK ("reputation_flags"."status" in ('open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "reputation_source_weights" (
	"source_group_id" text NOT NULL,
	"context" text NOT NULL,
	"weight" double precision NOT NULL,
	"weight_version" integer NOT NULL,
	"upheld" integer NOT NULL,
	"reviewed" integer NOT NULL,
	"verified_users" integer NOT NULL,
	"age_months" integer NOT NULL,
	"fraud_at" timestamp with time zone,
	"computed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_source_weights_source_group_id_context_pk" PRIMARY KEY("source_group_id","context"),
	CONSTRAINT "reputation_source_weights_context_check" CHECK ("reputation_source_weights"."context" in ('content', 'community', 'dealings', 'in_person', 'moderation')),
	CONSTRAINT "reputation_source_weights_weight_check" CHECK ("reputation_source_weights"."weight" >= 0 and "reputation_source_weights"."weight" <= 1.5)
);
--> statement-breakpoint
CREATE TABLE "reputation_tenant_terms" (
	"application_id" text PRIMARY KEY NOT NULL,
	"api_terms_version" text NOT NULL,
	"dpa_version" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"signer_name" text NOT NULL,
	"signer_email" text NOT NULL,
	"purposes" text[] NOT NULL,
	"recorded_by_oxy_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "staff_audit_events" DROP CONSTRAINT "staff_audit_events_action_check";--> statement-breakpoint
ALTER TABLE "reputation_transactions" DROP CONSTRAINT "reputation_transactions_deduction_decision_check";--> statement-breakpoint
ALTER TABLE "reputation_balances" ADD COLUMN "next_expiry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD COLUMN "active" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD COLUMN "next_catalog_effective_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD COLUMN "catalog_reviewed_version" integer;--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD COLUMN "legal_docs_published_version" text;--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD COLUMN "art27_representative_appointed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD COLUMN "dpia_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reputation_subjects" ADD COLUMN "no_deductions" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reputation_subjects" ADD COLUMN "outside_eea" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD COLUMN "case_id" text;--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD COLUMN "attestations" text[];--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD COLUMN "reversal_basis" text;--> statement-breakpoint
CREATE INDEX "reputation_flags_status_idx" ON "reputation_flags" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "reputation_transactions_pair_idx" ON "reputation_transactions" USING btree ("user_id","created_by_user_id","rule_id","created_at" DESC NULLS LAST) WHERE "reputation_transactions"."created_by_user_id" is not null;--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_check" CHECK ("staff_audit_events"."action" in ('staff.applications.read', 'staff.escalated.read', 'staff.metrics.read', 'staff.deadletter.read', 'staff.standing.changed', 'staff.reputation.settings.changed', 'staff.reputation.terms.recorded', 'staff.reputation.fraud.recorded'));--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD CONSTRAINT "reputation_settings_active_gates_check" CHECK (not "reputation_settings"."active" or ("reputation_settings"."ledger_enabled" and "reputation_settings"."catalog_reviewed_version" is not null and "reputation_settings"."legal_docs_published_version" is not null and "reputation_settings"."art27_representative_appointed_at" is not null and "reputation_settings"."dpia_closed_at" is not null));--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD CONSTRAINT "reputation_transactions_reversal_basis_check" CHECK ("reputation_transactions"."reversal_basis" is null or ("reputation_transactions"."reversed_transaction_id" is not null and "reputation_transactions"."reversal_basis" in ('decision', 'resolved', 'collusion', 'tenant_fraud')));--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD CONSTRAINT "reputation_transactions_deduction_decision_check" CHECK ("reputation_transactions"."points" >= 0 or "reputation_transactions"."decision_id" is not null or "reputation_transactions"."origin" = 'oxy_import' or ("reputation_transactions"."reversed_transaction_id" is not null and "reputation_transactions"."reversal_basis" in ('collusion', 'tenant_fraud')));