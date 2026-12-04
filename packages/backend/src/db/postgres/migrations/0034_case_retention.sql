-- oxy:deploy-phase=pre
-- When retention deleted a case's or an aid review's content. Nullable, so the
-- image still serving is unaffected.
ALTER TABLE "aid_reviews" ADD COLUMN "content_deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "content_deleted_at" timestamp with time zone;
