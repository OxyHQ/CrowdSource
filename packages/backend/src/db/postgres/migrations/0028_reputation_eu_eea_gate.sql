-- oxy:deploy-phase=pre
-- One column with a default, and two checks. The `active` check only loosens (the
-- representative and the assessment move to the new EU/EEA check, which no existing
-- row can violate), and the previous image neither writes nor reads the column, so
-- it applies before the rollout.
ALTER TABLE "reputation_settings" DROP CONSTRAINT "reputation_settings_active_gates_check";--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD COLUMN "eu_eea_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD CONSTRAINT "reputation_settings_eu_eea_gates_check" CHECK (not "reputation_settings"."eu_eea_enabled" or ("reputation_settings"."art27_representative_appointed_at" is not null and "reputation_settings"."dpia_closed_at" is not null));--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD CONSTRAINT "reputation_settings_active_gates_check" CHECK (not "reputation_settings"."active" or ("reputation_settings"."ledger_enabled" and "reputation_settings"."catalog_reviewed_version" is not null and "reputation_settings"."legal_docs_published_version" is not null));