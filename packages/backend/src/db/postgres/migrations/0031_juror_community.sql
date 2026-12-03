-- oxy:deploy-phase=pre
-- One nullable column the previous image neither writes nor reads.
ALTER TABLE "reviewer_profiles" ADD COLUMN "community_locale" text;
