-- oxy:deploy-phase=pre
-- Moderation case content is kept seven calendar months from the first decision's
-- notice, or 30 days after the last decision when an appeal made that later, not
-- 30 days. Every deletion still owed (a `case.retention_due` outbox row not yet
-- picked up) is moved to that date, and ONLY ever later: a row already due later
-- is left alone, so no case gets an earlier deletion date than it had.
--
-- Pre-rollout, so the image that is about to be replaced cannot delete, at its
-- old 30-day date, a case the new rule keeps. Control cases have no decision and
-- keep their own short period (the join finds nothing for them).
--
-- Content already deleted under the old period is NOT restored, and this does not
-- try: the rows that did it are `dispatched` and untouched.
UPDATE "outbox_events" AS "event"
SET "available_at" = "owed"."due_at", "updated_at" = now()
FROM (
  SELECT
    "organization_id",
    "application_id",
    "case_id",
    greatest(
      min("published_at") + interval '7 months',
      max("published_at") + interval '30 days'
    ) AS "due_at"
  FROM "decisions"
  GROUP BY "organization_id", "application_id", "case_id"
) AS "owed"
WHERE "event"."type" = 'case.retention_due'
  AND "event"."status" = 'pending'
  AND "event"."organization_id" = "owed"."organization_id"
  AND "event"."application_id" = "owed"."application_id"
  AND "event"."payload" ->> 'caseId' = "owed"."case_id"
  AND "event"."available_at" < "owed"."due_at";
