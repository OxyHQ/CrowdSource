-- oxy:deploy-phase=pre
-- The second half of the Ethos rename, part one. The image still serving is the
-- first release that knows both spellings: it reads either unique index name,
-- reads the settings row whatever its key, and honours either scope spelling. So
-- these names move while it serves. No switch, gate or figure changes.
ALTER INDEX "reputation_transactions_decision_user_rule_key" RENAME TO "ethos_transactions_decision_user_rule_key";--> statement-breakpoint
ALTER INDEX "reputation_conduct_effects_incident_key" RENAME TO "ethos_conduct_effects_incident_key";--> statement-breakpoint
ALTER TABLE "ethos_settings" DROP CONSTRAINT "ethos_settings_singleton_check";--> statement-breakpoint
UPDATE "ethos_settings" SET "id" = 'ethos' WHERE "id" = 'reputation';--> statement-breakpoint
ALTER TABLE "ethos_settings" ADD CONSTRAINT "ethos_settings_singleton_check" CHECK ("ethos_settings"."id" in ('ethos', 'reputation'));--> statement-breakpoint
UPDATE "application_credentials"
SET "scopes" = array_replace(array_replace(array_replace("scopes",
  'crowdsource:reputation:write', 'crowdsource:ethos:write'),
  'crowdsource:reputation:read', 'crowdsource:ethos:read'),
  'reputation:moderation:apply', 'ethos:moderation:apply')
WHERE "scopes" && ARRAY['crowdsource:reputation:write', 'crowdsource:reputation:read', 'reputation:moderation:apply'];
