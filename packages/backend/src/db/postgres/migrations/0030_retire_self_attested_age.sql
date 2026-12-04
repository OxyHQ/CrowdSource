-- oxy:deploy-phase=pre
-- The self-attested age checkbox and the session's verified flag stop being
-- read: Oxy answers both (0029). The columns stay until the release after this
-- one is live, because the image still serving selects them by name; a default
-- lets the new image insert without writing them.
ALTER TABLE "reviewer_profiles" ALTER COLUMN "oxy_account_verified" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "reviewer_profiles" ALTER COLUMN "is_adult" SET DEFAULT false;
