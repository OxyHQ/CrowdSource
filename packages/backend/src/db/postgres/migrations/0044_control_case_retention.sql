-- oxy:deploy-phase=pre
-- A graded control vote that moves a juror's reliability, or owes them the Ethos point a right
-- answer reports, affects that juror (Legan, 2026-12-17): the control case, the vote and how it
-- was graded are kept seven months from the weekly settlement that applied it, not 30 days
-- from issue. One that never moved a figure keeps 30 days.
--
-- 1. `control_assignments.figures_changed_at`: the settlement that changed a figure (nullable).
--    Backfill: every answer already settled is dated at its `settled_at`. Settling a graded
--    answer moves the family's reliability (a wrong one at exactly 0 aside), and a right one owes
--    the point, so this errs towards keeping the case longer, never shorter.
-- 2. Every control-case deletion still owed (a `case.retention_due` row not yet picked up) whose
--    case has such a settlement is moved to seven months after the LATEST one, and ONLY ever
--    later: a row already due later is left alone. A case with none keeps its row (30 days).
--
-- Pre-rollout, so the image being replaced cannot delete, at its old 30-day date, a case the new
-- rule keeps. Content already deleted is NOT restored; the rows that did it are `dispatched` and
-- untouched. Idempotent: a second run matches nothing.
ALTER TABLE "control_assignments" ADD COLUMN "figures_changed_at" timestamp with time zone;--> statement-breakpoint
UPDATE "control_assignments"
SET "figures_changed_at" = "settled_at"
WHERE "settled_at" IS NOT NULL AND "figures_changed_at" IS NULL;--> statement-breakpoint
UPDATE "outbox_events" AS "event"
SET "available_at" = "owed"."due_at", "updated_at" = now()
FROM (
  SELECT
    "case_id",
    max("figures_changed_at") + interval '7 months' AS "due_at"
  FROM "control_assignments"
  WHERE "figures_changed_at" IS NOT NULL
  GROUP BY "case_id"
) AS "owed"
WHERE "event"."type" = 'case.retention_due'
  AND "event"."status" = 'pending'
  AND "event"."payload" ->> 'caseId' = "owed"."case_id"
  AND "event"."available_at" < "owed"."due_at";
