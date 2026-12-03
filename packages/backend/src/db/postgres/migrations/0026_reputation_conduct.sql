-- oxy:deploy-phase=pre
CREATE TABLE "reputation_conduct_effects" (
	"id" text PRIMARY KEY NOT NULL,
	"incident_id" text NOT NULL,
	"case_id" text NOT NULL,
	"decision_id" text NOT NULL,
	"decision_revision" integer NOT NULL,
	"user_id" text NOT NULL,
	"application_id" text,
	"effect_type" text NOT NULL,
	"status" text DEFAULT 'applied' NOT NULL,
	"points" numeric(12, 2) NOT NULL,
	"active_risk" double precision DEFAULT 0 NOT NULL,
	"severity" text,
	"family" text,
	"repetition_multiplier" double precision DEFAULT 1 NOT NULL,
	"multi_finding_multiplier" double precision DEFAULT 1 NOT NULL,
	"policy_version" text NOT NULL,
	"transaction_id" text NOT NULL,
	"reversal_transaction_id" text,
	"reversal_reason" text,
	"applied_at" timestamp with time zone NOT NULL,
	"reversed_at" timestamp with time zone,
	"strike_status" text,
	"risk_expires_at" timestamp with time zone,
	"strike_resolved_at" timestamp with time zone,
	"origin" text DEFAULT 'crowdsource' NOT NULL,
	"import_batch" text,
	"legacy" jsonb,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_conduct_effects_type_check" CHECK ("reputation_conduct_effects"."effect_type" in ('conduct_penalty', 'report_abuse_penalty', 'review_abuse_penalty')),
	CONSTRAINT "reputation_conduct_effects_status_check" CHECK ("reputation_conduct_effects"."status" in ('applied', 'reversed')),
	CONSTRAINT "reputation_conduct_effects_severity_check" CHECK ("reputation_conduct_effects"."severity" is null or "reputation_conduct_effects"."severity" in ('low', 'medium', 'high', 'critical')),
	CONSTRAINT "reputation_conduct_effects_strike_check" CHECK ("reputation_conduct_effects"."strike_status" is null or ("reputation_conduct_effects"."strike_status" in ('active', 'expired', 'reversed') and "reputation_conduct_effects"."severity" is not null and "reputation_conduct_effects"."family" is not null)),
	CONSTRAINT "reputation_conduct_effects_reversal_check" CHECK (("reputation_conduct_effects"."status" = 'reversed') = ("reputation_conduct_effects"."reversed_at" is not null)),
	CONSTRAINT "reputation_conduct_effects_import_batch_check" CHECK (("reputation_conduct_effects"."origin" = 'oxy_import') = ("reputation_conduct_effects"."import_batch" is not null))
);
--> statement-breakpoint
CREATE TABLE "reputation_identity_bindings" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text,
	"user_id" text NOT NULL,
	"binding_type" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"origin" text DEFAULT 'crowdsource' NOT NULL,
	"import_batch" text,
	"legacy" jsonb,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "reputation_identity_bindings_type_check" CHECK ("reputation_identity_bindings"."binding_type" in ('oauth_grant', 'session_proof')),
	CONSTRAINT "reputation_identity_bindings_revoked_check" CHECK (("reputation_identity_bindings"."status" = 'revoked') = ("reputation_identity_bindings"."revoked_at" is not null)),
	CONSTRAINT "reputation_identity_bindings_import_batch_check" CHECK (("reputation_identity_bindings"."origin" = 'oxy_import') = ("reputation_identity_bindings"."import_batch" is not null))
);
--> statement-breakpoint
ALTER TABLE "reputation_balances" ADD COLUMN "conduct_standing" text DEFAULT 'good' NOT NULL;--> statement-breakpoint
ALTER TABLE "reputation_balances" ADD COLUMN "conduct_active_risk" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "reputation_balances" ADD COLUMN "conduct_active_strikes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "reputation_balances" ADD COLUMN "conduct_next_expiry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reputation_conduct_effects" ADD CONSTRAINT "reputation_conduct_effects_transaction_id_reputation_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."reputation_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reputation_conduct_effects" ADD CONSTRAINT "reputation_conduct_effects_reversal_transaction_id_reputation_transactions_id_fk" FOREIGN KEY ("reversal_transaction_id") REFERENCES "public"."reputation_transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reputation_conduct_effects_incident_key" ON "reputation_conduct_effects" USING btree ("incident_id","user_id","effect_type","decision_revision");--> statement-breakpoint
CREATE INDEX "reputation_conduct_effects_user_idx" ON "reputation_conduct_effects" USING btree ("user_id","applied_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "reputation_conduct_effects_incident_revision_idx" ON "reputation_conduct_effects" USING btree ("incident_id","decision_revision");--> statement-breakpoint
CREATE INDEX "reputation_conduct_effects_transaction_idx" ON "reputation_conduct_effects" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "reputation_conduct_effects_import_batch_idx" ON "reputation_conduct_effects" USING btree ("import_batch") WHERE "reputation_conduct_effects"."import_batch" is not null;--> statement-breakpoint
CREATE INDEX "reputation_identity_bindings_user_application_idx" ON "reputation_identity_bindings" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reputation_identity_bindings_own_active_key" ON "reputation_identity_bindings" USING btree ("application_id","user_id") WHERE "reputation_identity_bindings"."status" = 'active' and "reputation_identity_bindings"."origin" = 'crowdsource';--> statement-breakpoint
ALTER TABLE "reputation_balances" ADD CONSTRAINT "reputation_balances_conduct_standing_check" CHECK ("reputation_balances"."conduct_standing" in ('good', 'watch', 'limited', 'restricted'));