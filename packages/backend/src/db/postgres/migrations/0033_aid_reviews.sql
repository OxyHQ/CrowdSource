-- oxy:deploy-phase=pre
-- Five new tables the previous image never reads. The three tenant-owned ones
-- get forced row security with the same two policies as every other.
CREATE TABLE "aid_assignments" (
	"assignment_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"application_id" text NOT NULL,
	"aid_review_id" text NOT NULL,
	"revision" integer NOT NULL,
	"draw_id" text NOT NULL,
	"reviewer_id" text NOT NULL,
	"slot_type" text NOT NULL,
	"filled_as" text NOT NULL,
	"status" text NOT NULL,
	"token_hash" text NOT NULL,
	"offered_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"recusal_reason" text,
	"position" text,
	"findings" jsonb,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "aid_assignments_status_check" CHECK ("aid_assignments"."status" in ('offered', 'accepted', 'submitted', 'recused', 'expired', 'replaced')),
	CONSTRAINT "aid_assignments_position_check" CHECK ("aid_assignments"."position" is null or "aid_assignments"."position" in ('uphold_denial', 'overturn_denial', 'insufficient_information'))
);
--> statement-breakpoint
CREATE TABLE "aid_consents" (
	"consent_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"application_id" text NOT NULL,
	"applicant_user_id" text NOT NULL,
	"consent_version" text NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"aid_review_id" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "aid_decisions" (
	"aid_decision_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"application_id" text NOT NULL,
	"aid_review_id" text NOT NULL,
	"revision" integer NOT NULL,
	"outcome" text NOT NULL,
	"panel_size" integer NOT NULL,
	"agreeing_votes" integer NOT NULL,
	"statement" jsonb NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "aid_decisions_outcome_check" CHECK ("aid_decisions"."outcome" in ('denial_upheld', 'denial_overturned', 'insufficient_information', 'inconclusive'))
);
--> statement-breakpoint
CREATE TABLE "aid_draws" (
	"draw_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"application_id" text NOT NULL,
	"aid_review_id" text NOT NULL,
	"revision" integer NOT NULL,
	"kind" text NOT NULL,
	"rules_version" text NOT NULL,
	"seed" text NOT NULL,
	"candidate_snapshot" jsonb NOT NULL,
	"rejections" jsonb NOT NULL,
	"selected" jsonb NOT NULL,
	"status" text NOT NULL,
	"refusal_reason" text,
	"drawn_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "aid_draws_status_check" CHECK ("aid_draws"."status" in ('drawn', 'refused')),
	CONSTRAINT "aid_draws_kind_check" CHECK ("aid_draws"."kind" in ('initial', 'replacement', 'expansion'))
);
--> statement-breakpoint
CREATE TABLE "aid_reviews" (
	"aid_review_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"application_id" text NOT NULL,
	"applicant_user_id" text NOT NULL,
	"external_review_id" text NOT NULL,
	"consent_id" text NOT NULL,
	"language" text NOT NULL,
	"material" jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"appeal_statement" text,
	"status" text NOT NULL,
	"revision" integer NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "aid_reviews_status_check" CHECK ("aid_reviews"."status" in ('in_review', 'decided')),
	CONSTRAINT "aid_reviews_revision_check" CHECK ("aid_reviews"."revision" in (1, 2))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "aid_assignments_review_revision_reviewer_key" ON "aid_assignments" USING btree ("aid_review_id","revision","reviewer_id");--> statement-breakpoint
CREATE INDEX "aid_assignments_reviewer_status_idx" ON "aid_assignments" USING btree ("reviewer_id","status");--> statement-breakpoint
CREATE INDEX "aid_assignments_status_expires_idx" ON "aid_assignments" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "aid_consents_open_key" ON "aid_consents" USING btree ("application_id","applicant_user_id","consent_version") WHERE "aid_consents"."aid_review_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "aid_decisions_review_revision_key" ON "aid_decisions" USING btree ("aid_review_id","revision");--> statement-breakpoint
CREATE INDEX "aid_draws_review_idx" ON "aid_draws" USING btree ("aid_review_id","revision","drawn_at");--> statement-breakpoint
CREATE UNIQUE INDEX "aid_reviews_application_external_key" ON "aid_reviews" USING btree ("application_id","external_review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "aid_reviews_consent_key" ON "aid_reviews" USING btree ("consent_id");--> statement-breakpoint
CREATE INDEX "aid_reviews_application_applicant_idx" ON "aid_reviews" USING btree ("application_id","applicant_user_id");--> statement-breakpoint
ALTER TABLE "aid_consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "aid_consents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "aid_consents"
	FOR ALL
	USING (
		"organization_id" = current_setting('app.organization_id', true)
		AND "application_id" = current_setting('app.application_id', true)
	)
	WITH CHECK (
		"organization_id" = current_setting('app.organization_id', true)
		AND "application_id" = current_setting('app.application_id', true)
	);--> statement-breakpoint
CREATE POLICY "migrator_full_access" ON "aid_consents"
	FOR ALL
	TO "crowdsource_migrator"
	USING (true)
	WITH CHECK (true);--> statement-breakpoint
ALTER TABLE "aid_reviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "aid_reviews" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "aid_reviews"
	FOR ALL
	USING (
		"organization_id" = current_setting('app.organization_id', true)
		AND "application_id" = current_setting('app.application_id', true)
	)
	WITH CHECK (
		"organization_id" = current_setting('app.organization_id', true)
		AND "application_id" = current_setting('app.application_id', true)
	);--> statement-breakpoint
CREATE POLICY "migrator_full_access" ON "aid_reviews"
	FOR ALL
	TO "crowdsource_migrator"
	USING (true)
	WITH CHECK (true);--> statement-breakpoint
ALTER TABLE "aid_decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "aid_decisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "aid_decisions"
	FOR ALL
	USING (
		"organization_id" = current_setting('app.organization_id', true)
		AND "application_id" = current_setting('app.application_id', true)
	)
	WITH CHECK (
		"organization_id" = current_setting('app.organization_id', true)
		AND "application_id" = current_setting('app.application_id', true)
	);--> statement-breakpoint
CREATE POLICY "migrator_full_access" ON "aid_decisions"
	FOR ALL
	TO "crowdsource_migrator"
	USING (true)
	WITH CHECK (true);
