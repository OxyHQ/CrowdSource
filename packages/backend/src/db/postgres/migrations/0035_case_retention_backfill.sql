-- oxy:deploy-phase=post
-- Cases and aid reviews decided before deletion existed are owed it too: one
-- outbox row each, dated 30 days after their latest decision (a past date runs
-- at once). Post-rollout, because only the new image knows these event types.
INSERT INTO "outbox_events" ("event_id", "organization_id", "application_id", "type", "payload", "status", "attempts", "available_at", "created_at", "updated_at")
SELECT 'evt_' || replace(gen_random_uuid()::text, '-', ''), "organization_id", "application_id", 'case.retention_due', jsonb_build_object('caseId', "case_id"), 'pending', 0, max("published_at") + interval '30 days', now(), now()
FROM "decisions" GROUP BY "organization_id", "application_id", "case_id";--> statement-breakpoint
INSERT INTO "outbox_events" ("event_id", "organization_id", "application_id", "type", "payload", "status", "attempts", "available_at", "created_at", "updated_at")
SELECT 'evt_' || replace(gen_random_uuid()::text, '-', ''), "organization_id", "application_id", 'aid_review.retention_due', jsonb_build_object('aidReviewId', "aid_review_id"), 'pending', 0, max("published_at") + interval '30 days', now(), now()
FROM "aid_decisions" GROUP BY "organization_id", "application_id", "aid_review_id";--> statement-breakpoint
-- The self-attested age checkbox and the session's verified flag, retired in
-- 0030: no running image reads them any more.
ALTER TABLE "reviewer_profiles" DROP COLUMN "is_adult";--> statement-breakpoint
ALTER TABLE "reviewer_profiles" DROP COLUMN "oxy_account_verified";
