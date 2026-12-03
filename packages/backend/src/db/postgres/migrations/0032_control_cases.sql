-- oxy:deploy-phase=pre
-- Two new tables the previous image never reads, and the staff audit action list
-- widened with three values the previous image never writes: both are safe
-- before the rollout.
CREATE TABLE "control_assignments" (
	"assignment_id" text PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"reviewer_id" text NOT NULL,
	"case_id" text NOT NULL,
	"family" text NOT NULL,
	"expected_outcome" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"graded_at" timestamp with time zone,
	"correct" boolean,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "control_assignments_expected_outcome_check" CHECK ("control_assignments"."expected_outcome" in ('violation', 'no_violation')),
	CONSTRAINT "control_assignments_graded_check" CHECK (("control_assignments"."graded_at" is null) = ("control_assignments"."correct" is null))
);
--> statement-breakpoint
CREATE TABLE "control_items" (
	"item_id" text PRIMARY KEY NOT NULL,
	"language" text NOT NULL,
	"allegation_code" text NOT NULL,
	"material" text NOT NULL,
	"context" text,
	"expected_outcome" text NOT NULL,
	"status" text NOT NULL,
	"created_by_oxy_user_id" text NOT NULL,
	"retired_by_oxy_user_id" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "control_items_status_check" CHECK ("control_items"."status" in ('active', 'retired')),
	CONSTRAINT "control_items_expected_outcome_check" CHECK ("control_items"."expected_outcome" in ('violation', 'no_violation'))
);
--> statement-breakpoint
ALTER TABLE "staff_audit_events" DROP CONSTRAINT "staff_audit_events_action_check";--> statement-breakpoint
CREATE UNIQUE INDEX "control_assignments_reviewer_item_key" ON "control_assignments" USING btree ("reviewer_id","item_id");--> statement-breakpoint
CREATE INDEX "control_assignments_item_idx" ON "control_assignments" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "control_items_status_language_idx" ON "control_items" USING btree ("status","language");--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_check" CHECK ("staff_audit_events"."action" in ('staff.applications.read', 'staff.escalated.read', 'staff.metrics.read', 'staff.deadletter.read', 'staff.standing.changed', 'staff.reputation.settings.changed', 'staff.reputation.terms.recorded', 'staff.reputation.fraud.recorded', 'staff.control_items.read', 'staff.control_items.created', 'staff.control_items.retired'));
