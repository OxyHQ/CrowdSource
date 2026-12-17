-- oxy:deploy-phase=pre
-- An aid review is a person asking a jury to look again at aid they were refused, so its content
-- is kept like a moderation case: seven calendar months from the applicant's notice, or 30 days
-- after an appeal is resolved if that is later, not 30 days.
--
-- 1. `aid_decisions.notified_at`: when the application first acknowledged the decision (nullable,
--    no backfill). A decision from before it existed falls back to `published_at`, which is what
--    the deadlines used before, so no date moves earlier.
-- 2. Every deletion still owed (an `aid_review.retention_due` row not yet picked up) is moved to
--    the new date, and ONLY ever later: a row already due later is left alone.
--
-- Pre-rollout, so the image being replaced cannot delete, at its old 30-day date, a review the new
-- rule keeps. Content already deleted is NOT restored; the rows that did it are `dispatched` and
-- untouched. Idempotent: a second run matches nothing.
ALTER TABLE "aid_decisions" ADD COLUMN "notified_at" timestamp with time zone;--> statement-breakpoint
UPDATE "outbox_events" AS "event"
SET "available_at" = "owed"."due_at", "updated_at" = now()
FROM (
  SELECT
    "organization_id",
    "application_id",
    "aid_review_id",
    greatest(
      min("published_at") + interval '7 months',
      max("published_at") + interval '30 days'
    ) AS "due_at"
  FROM "aid_decisions"
  GROUP BY "organization_id", "application_id", "aid_review_id"
) AS "owed"
WHERE "event"."type" = 'aid_review.retention_due'
  AND "event"."status" = 'pending'
  AND "event"."organization_id" = "owed"."organization_id"
  AND "event"."application_id" = "owed"."application_id"
  AND "event"."payload" ->> 'aidReviewId' = "owed"."aid_review_id"
  AND "event"."available_at" < "owed"."due_at";
