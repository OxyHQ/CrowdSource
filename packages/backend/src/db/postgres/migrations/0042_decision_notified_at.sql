-- oxy:deploy-phase=pre
-- When the application first acknowledged being told of a decision. Nullable, no
-- backfill: every decision already published falls back to its `published_at`,
-- which is exactly what retention and the appeal window used before, so no date
-- moves earlier. Expand-only; the previous image never reads or writes it.
ALTER TABLE "decisions" ADD COLUMN "notified_at" timestamp with time zone;
