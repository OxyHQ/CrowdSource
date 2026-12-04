-- oxy:deploy-phase=pre
-- Three nullable or defaulted columns and a check, nothing else: the previous
-- image neither writes nor reads them, so they apply before the rollout. Every
-- existing profile starts unchecked and is therefore drawn by nobody until Oxy
-- answers for them.
ALTER TABLE "reviewer_profiles" ADD COLUMN "oxy_real_person" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reviewer_profiles" ADD COLUMN "oxy_age_band" text;--> statement-breakpoint
ALTER TABLE "reviewer_profiles" ADD COLUMN "identity_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reviewer_profiles" ADD CONSTRAINT "reviewer_profiles_oxy_age_band_check" CHECK ("reviewer_profiles"."oxy_age_band" is null or "reviewer_profiles"."oxy_age_band" in ('under13', 'teen', 'adult'));
