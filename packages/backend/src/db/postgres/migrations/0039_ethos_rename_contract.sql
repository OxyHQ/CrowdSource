-- oxy:deploy-phase=post
-- The second half of the Ethos rename, part two: what only the pre-rename image
-- used. Post-rollout, after the last image that could still write any of it.
DROP VIEW "reputation_account_links";--> statement-breakpoint
DROP VIEW "reputation_balances";--> statement-breakpoint
DROP VIEW "reputation_civic_history";--> statement-breakpoint
DROP VIEW "reputation_conduct_effects";--> statement-breakpoint
DROP VIEW "reputation_consents";--> statement-breakpoint
DROP VIEW "reputation_flags";--> statement-breakpoint
DROP VIEW "reputation_identity_bindings";--> statement-breakpoint
DROP VIEW "reputation_job_runs";--> statement-breakpoint
DROP VIEW "reputation_settings";--> statement-breakpoint
DROP VIEW "reputation_source_weights";--> statement-breakpoint
DROP VIEW "reputation_subjects";--> statement-breakpoint
DROP VIEW "reputation_tenant_terms";--> statement-breakpoint
DROP VIEW "reputation_transactions";--> statement-breakpoint
DROP VIEW "reputation_vouches";--> statement-breakpoint
DROP TRIGGER app_trust_snapshots_sync_global_ethos_effects ON "app_trust_snapshots";--> statement-breakpoint
DROP FUNCTION crowdsource_sync_global_ethos_effects();--> statement-breakpoint
ALTER TABLE "app_trust_snapshots" DROP COLUMN "global_reputation_effects_allowed";--> statement-breakpoint
UPDATE "ethos_settings" SET "id" = 'ethos' WHERE "id" = 'reputation';--> statement-breakpoint
ALTER TABLE "ethos_settings" DROP CONSTRAINT "ethos_settings_singleton_check";--> statement-breakpoint
ALTER TABLE "ethos_settings" ADD CONSTRAINT "ethos_settings_singleton_check" CHECK ("ethos_settings"."id" = 'ethos');
