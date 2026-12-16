-- oxy:deploy-phase=post
-- The appeal window is at least six calendar months from the decision (Oxy Terms
-- §9.1, DSA art. 20(1)), not thirty days. Rows written with the old window are
-- extended, never shortened: a deduction recorded as appealable for 30 days is
-- appealable until six months after it was written. Only `appealable_until` and
-- the one sentence of the cascade reason that quoted the old window change;
-- points, balances and every other column are untouched. Post-rollout, so that
-- rows written by an image still running the old constant during the rollout are
-- corrected too. Idempotent: a second run matches nothing.
UPDATE "ethos_transactions"
SET "appealable_until" = "created_at" + interval '6 months'
WHERE "appealable_until" IS NOT NULL
  AND "appealable_until" < "created_at" + interval '6 months';--> statement-breakpoint
UPDATE "ethos_transactions"
SET "reason" = replace("reason", 'You can appeal within 30 days.', 'You can appeal for at least six months.')
WHERE "reason" LIKE '%You can appeal within 30 days.%';
