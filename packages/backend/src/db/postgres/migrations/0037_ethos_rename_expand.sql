-- oxy:deploy-phase=pre
-- Reputation is renamed Ethos. This is the EXPAND half, applied while the previous
-- image is still serving, so every name that image uses keeps working:
--
--  * each `reputation_*` table is renamed `ethos_*`, with its constraints and
--    indexes, and a view under the old name stands in for it. The views are simple,
--    so reads, writes and `ON CONFLICT` reach the renamed table. No row moves;
--  * two unique indexes keep their old names for one release, because the previous
--    image reads a collision on them by name;
--  * `app_trust_snapshots` gains `global_ethos_effects_allowed`, held equal to the
--    old column by a trigger whichever of the two an image writes;
--  * the audit action CHECK accepts both spellings. Audit rows already written
--    keep theirs: a record is history.
--
-- The next release removes the views, the old column and the trigger, renames the
-- two indexes and the settings key, and rewrites stored scope strings.
ALTER TABLE "reputation_account_links" RENAME TO "ethos_account_links";--> statement-breakpoint
ALTER TABLE "reputation_balances" RENAME TO "ethos_balances";--> statement-breakpoint
ALTER TABLE "reputation_civic_history" RENAME TO "ethos_civic_history";--> statement-breakpoint
ALTER TABLE "reputation_conduct_effects" RENAME TO "ethos_conduct_effects";--> statement-breakpoint
ALTER TABLE "reputation_consents" RENAME TO "ethos_consents";--> statement-breakpoint
ALTER TABLE "reputation_flags" RENAME TO "ethos_flags";--> statement-breakpoint
ALTER TABLE "reputation_identity_bindings" RENAME TO "ethos_identity_bindings";--> statement-breakpoint
ALTER TABLE "reputation_job_runs" RENAME TO "ethos_job_runs";--> statement-breakpoint
ALTER TABLE "reputation_settings" RENAME TO "ethos_settings";--> statement-breakpoint
ALTER TABLE "reputation_source_weights" RENAME TO "ethos_source_weights";--> statement-breakpoint
ALTER TABLE "reputation_subjects" RENAME TO "ethos_subjects";--> statement-breakpoint
ALTER TABLE "reputation_tenant_terms" RENAME TO "ethos_tenant_terms";--> statement-breakpoint
ALTER TABLE "reputation_transactions" RENAME TO "ethos_transactions";--> statement-breakpoint
ALTER TABLE "reputation_vouches" RENAME TO "ethos_vouches";--> statement-breakpoint
ALTER TABLE "ethos_account_links" RENAME CONSTRAINT "reputation_account_links_not_self_check" TO "ethos_account_links_not_self_check";--> statement-breakpoint
ALTER TABLE "ethos_account_links" RENAME CONSTRAINT "reputation_account_links_source_check" TO "ethos_account_links_source_check";--> statement-breakpoint
ALTER TABLE "ethos_account_links" RENAME CONSTRAINT "reputation_account_links_user_id_linked_user_id_pk" TO "ethos_account_links_user_id_linked_user_id_pk";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_conduct_standing_check" TO "ethos_balances_conduct_standing_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_pkey" TO "ethos_balances_pkey";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_trust_tier_check" TO "ethos_balances_trust_tier_check";--> statement-breakpoint
ALTER TABLE "ethos_civic_history" RENAME CONSTRAINT "reputation_civic_history_kind_check" TO "ethos_civic_history_kind_check";--> statement-breakpoint
ALTER TABLE "ethos_civic_history" RENAME CONSTRAINT "reputation_civic_history_pkey" TO "ethos_civic_history_pkey";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_import_batch_check" TO "ethos_conduct_effects_import_batch_check";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_pkey" TO "ethos_conduct_effects_pkey";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_reversal_check" TO "ethos_conduct_effects_reversal_check";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_reversal_transaction_id_reputation_t" TO "ethos_conduct_effects_reversal_transaction_id_ethos_transaction";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_severity_check" TO "ethos_conduct_effects_severity_check";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_status_check" TO "ethos_conduct_effects_status_check";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_strike_check" TO "ethos_conduct_effects_strike_check";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_transaction_id_reputation_transactio" TO "ethos_conduct_effects_transaction_id_ethos_transactions_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_conduct_effects" RENAME CONSTRAINT "reputation_conduct_effects_type_check" TO "ethos_conduct_effects_type_check";--> statement-breakpoint
ALTER TABLE "ethos_consents" RENAME CONSTRAINT "reputation_consents_user_id_application_id_pk" TO "ethos_consents_user_id_application_id_pk";--> statement-breakpoint
ALTER TABLE "ethos_flags" RENAME CONSTRAINT "reputation_flags_kind_check" TO "ethos_flags_kind_check";--> statement-breakpoint
ALTER TABLE "ethos_flags" RENAME CONSTRAINT "reputation_flags_pkey" TO "ethos_flags_pkey";--> statement-breakpoint
ALTER TABLE "ethos_flags" RENAME CONSTRAINT "reputation_flags_status_check" TO "ethos_flags_status_check";--> statement-breakpoint
ALTER TABLE "ethos_identity_bindings" RENAME CONSTRAINT "reputation_identity_bindings_import_batch_check" TO "ethos_identity_bindings_import_batch_check";--> statement-breakpoint
ALTER TABLE "ethos_identity_bindings" RENAME CONSTRAINT "reputation_identity_bindings_pkey" TO "ethos_identity_bindings_pkey";--> statement-breakpoint
ALTER TABLE "ethos_identity_bindings" RENAME CONSTRAINT "reputation_identity_bindings_revoked_check" TO "ethos_identity_bindings_revoked_check";--> statement-breakpoint
ALTER TABLE "ethos_identity_bindings" RENAME CONSTRAINT "reputation_identity_bindings_type_check" TO "ethos_identity_bindings_type_check";--> statement-breakpoint
ALTER TABLE "ethos_job_runs" RENAME CONSTRAINT "reputation_job_runs_pkey" TO "ethos_job_runs_pkey";--> statement-breakpoint
ALTER TABLE "ethos_settings" RENAME CONSTRAINT "reputation_settings_active_gates_check" TO "ethos_settings_active_gates_check";--> statement-breakpoint
ALTER TABLE "ethos_settings" RENAME CONSTRAINT "reputation_settings_eu_eea_gates_check" TO "ethos_settings_eu_eea_gates_check";--> statement-breakpoint
ALTER TABLE "ethos_settings" RENAME CONSTRAINT "reputation_settings_pkey" TO "ethos_settings_pkey";--> statement-breakpoint
ALTER TABLE "ethos_settings" RENAME CONSTRAINT "reputation_settings_singleton_check" TO "ethos_settings_singleton_check";--> statement-breakpoint
ALTER TABLE "ethos_source_weights" RENAME CONSTRAINT "reputation_source_weights_context_check" TO "ethos_source_weights_context_check";--> statement-breakpoint
ALTER TABLE "ethos_source_weights" RENAME CONSTRAINT "reputation_source_weights_source_group_id_context_pk" TO "ethos_source_weights_source_group_id_context_pk";--> statement-breakpoint
ALTER TABLE "ethos_source_weights" RENAME CONSTRAINT "reputation_source_weights_weight_check" TO "ethos_source_weights_weight_check";--> statement-breakpoint
ALTER TABLE "ethos_subjects" RENAME CONSTRAINT "reputation_subjects_pkey" TO "ethos_subjects_pkey";--> statement-breakpoint
ALTER TABLE "ethos_subjects" RENAME CONSTRAINT "reputation_subjects_verified_source_check" TO "ethos_subjects_verified_source_check";--> statement-breakpoint
ALTER TABLE "ethos_tenant_terms" RENAME CONSTRAINT "reputation_tenant_terms_pkey" TO "ethos_tenant_terms_pkey";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_category_check" TO "ethos_transactions_category_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_deduction_decision_check" TO "ethos_transactions_deduction_decision_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_depth_check" TO "ethos_transactions_depth_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_evidence_kind_check" TO "ethos_transactions_evidence_kind_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_evidence_pair_check" TO "ethos_transactions_evidence_pair_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_evidence_required_check" TO "ethos_transactions_evidence_required_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_factors_check" TO "ethos_transactions_factors_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_import_batch_check" TO "ethos_transactions_import_batch_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_origin_check" TO "ethos_transactions_origin_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_pkey" TO "ethos_transactions_pkey";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_reversal_basis_check" TO "ethos_transactions_reversal_basis_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_reversal_not_self_check" TO "ethos_transactions_reversal_not_self_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_reversed_transaction_id_reputation_tran" TO "ethos_transactions_reversed_transaction_id_ethos_transactions_i";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_rules_version_check" TO "ethos_transactions_rules_version_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_single_event_cap_check" TO "ethos_transactions_single_event_cap_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_status_check" TO "ethos_transactions_status_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_target_entity_type_check" TO "ethos_transactions_target_entity_type_check";--> statement-breakpoint
ALTER TABLE "ethos_vouches" RENAME CONSTRAINT "reputation_vouches_import_batch_check" TO "ethos_vouches_import_batch_check";--> statement-breakpoint
ALTER TABLE "ethos_vouches" RENAME CONSTRAINT "reputation_vouches_not_self_check" TO "ethos_vouches_not_self_check";--> statement-breakpoint
ALTER TABLE "ethos_vouches" RENAME CONSTRAINT "reputation_vouches_pkey" TO "ethos_vouches_pkey";--> statement-breakpoint
ALTER TABLE "ethos_vouches" RENAME CONSTRAINT "reputation_vouches_stake_check" TO "ethos_vouches_stake_check";--> statement-breakpoint
ALTER TABLE "ethos_vouches" RENAME CONSTRAINT "reputation_vouches_status_check" TO "ethos_vouches_status_check";--> statement-breakpoint
ALTER INDEX "reputation_account_links_linked_idx" RENAME TO "ethos_account_links_linked_idx";--> statement-breakpoint
ALTER INDEX "reputation_balances_trust_tier_idx" RENAME TO "ethos_balances_trust_tier_idx";--> statement-breakpoint
ALTER INDEX "reputation_civic_history_batch_idx" RENAME TO "ethos_civic_history_batch_idx";--> statement-breakpoint
ALTER INDEX "reputation_conduct_effects_import_batch_idx" RENAME TO "ethos_conduct_effects_import_batch_idx";--> statement-breakpoint
ALTER INDEX "reputation_conduct_effects_incident_revision_idx" RENAME TO "ethos_conduct_effects_incident_revision_idx";--> statement-breakpoint
ALTER INDEX "reputation_conduct_effects_transaction_idx" RENAME TO "ethos_conduct_effects_transaction_idx";--> statement-breakpoint
ALTER INDEX "reputation_conduct_effects_user_idx" RENAME TO "ethos_conduct_effects_user_idx";--> statement-breakpoint
ALTER INDEX "reputation_flags_status_idx" RENAME TO "ethos_flags_status_idx";--> statement-breakpoint
ALTER INDEX "reputation_identity_bindings_own_active_key" RENAME TO "ethos_identity_bindings_own_active_key";--> statement-breakpoint
ALTER INDEX "reputation_identity_bindings_user_application_idx" RENAME TO "ethos_identity_bindings_user_application_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_actor_rule_created_at_idx" RENAME TO "ethos_transactions_actor_rule_created_at_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_application_id_created_at_idx" RENAME TO "ethos_transactions_application_id_created_at_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_caused_by_user_key" RENAME TO "ethos_transactions_caused_by_user_key";--> statement-breakpoint
ALTER INDEX "reputation_transactions_import_batch_idx" RENAME TO "ethos_transactions_import_batch_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_pair_idx" RENAME TO "ethos_transactions_pair_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_source_event_key" RENAME TO "ethos_transactions_source_event_key";--> statement-breakpoint
ALTER INDEX "reputation_transactions_user_id_created_at_idx" RENAME TO "ethos_transactions_user_id_created_at_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_user_id_status_idx" RENAME TO "ethos_transactions_user_id_status_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_user_source_created_at_idx" RENAME TO "ethos_transactions_user_source_created_at_idx";--> statement-breakpoint
ALTER INDEX "reputation_vouches_subject_idx" RENAME TO "ethos_vouches_subject_idx";--> statement-breakpoint
ALTER INDEX "reputation_vouches_voucher_idx" RENAME TO "ethos_vouches_voucher_idx";--> statement-breakpoint
CREATE VIEW "reputation_account_links" WITH (security_invoker = true) AS SELECT * FROM "ethos_account_links";--> statement-breakpoint
CREATE VIEW "reputation_balances" WITH (security_invoker = true) AS SELECT * FROM "ethos_balances";--> statement-breakpoint
CREATE VIEW "reputation_civic_history" WITH (security_invoker = true) AS SELECT * FROM "ethos_civic_history";--> statement-breakpoint
CREATE VIEW "reputation_conduct_effects" WITH (security_invoker = true) AS SELECT * FROM "ethos_conduct_effects";--> statement-breakpoint
CREATE VIEW "reputation_consents" WITH (security_invoker = true) AS SELECT * FROM "ethos_consents";--> statement-breakpoint
CREATE VIEW "reputation_flags" WITH (security_invoker = true) AS SELECT * FROM "ethos_flags";--> statement-breakpoint
CREATE VIEW "reputation_identity_bindings" WITH (security_invoker = true) AS SELECT * FROM "ethos_identity_bindings";--> statement-breakpoint
CREATE VIEW "reputation_job_runs" WITH (security_invoker = true) AS SELECT * FROM "ethos_job_runs";--> statement-breakpoint
CREATE VIEW "reputation_settings" WITH (security_invoker = true) AS SELECT * FROM "ethos_settings";--> statement-breakpoint
CREATE VIEW "reputation_source_weights" WITH (security_invoker = true) AS SELECT * FROM "ethos_source_weights";--> statement-breakpoint
CREATE VIEW "reputation_subjects" WITH (security_invoker = true) AS SELECT * FROM "ethos_subjects";--> statement-breakpoint
CREATE VIEW "reputation_tenant_terms" WITH (security_invoker = true) AS SELECT * FROM "ethos_tenant_terms";--> statement-breakpoint
CREATE VIEW "reputation_transactions" WITH (security_invoker = true) AS SELECT * FROM "ethos_transactions";--> statement-breakpoint
CREATE VIEW "reputation_vouches" WITH (security_invoker = true) AS SELECT * FROM "ethos_vouches";--> statement-breakpoint
-- A view does not inherit its table's grants, so each takes exactly those of the
-- table it stands in for, however the database was provisioned.
DO $$
DECLARE g record;
BEGIN
 FOR g IN
   SELECT c.relname, a.privilege_type,
          CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END AS grantee
   FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname LIKE 'ethos\_%'
     AND a.grantee <> c.relowner AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
 LOOP
   EXECUTE format('GRANT %s ON public.%I TO %s', g.privilege_type, 'reputation_' || substr(g.relname, 7), g.grantee);
 END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "app_trust_snapshots" ADD COLUMN "global_ethos_effects_allowed" boolean;--> statement-breakpoint
UPDATE "app_trust_snapshots" SET "global_ethos_effects_allowed" = "global_reputation_effects_allowed";--> statement-breakpoint
CREATE FUNCTION crowdsource_sync_global_ethos_effects() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'INSERT' THEN
   NEW.global_ethos_effects_allowed := coalesce(NEW.global_ethos_effects_allowed, NEW.global_reputation_effects_allowed);
   NEW.global_reputation_effects_allowed := coalesce(NEW.global_reputation_effects_allowed, NEW.global_ethos_effects_allowed);
 ELSIF NEW.global_ethos_effects_allowed IS DISTINCT FROM OLD.global_ethos_effects_allowed THEN
   NEW.global_reputation_effects_allowed := NEW.global_ethos_effects_allowed;
 ELSE
   NEW.global_ethos_effects_allowed := NEW.global_reputation_effects_allowed;
 END IF;
 RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER app_trust_snapshots_sync_global_ethos_effects BEFORE INSERT OR UPDATE ON "app_trust_snapshots" FOR EACH ROW EXECUTE FUNCTION crowdsource_sync_global_ethos_effects();--> statement-breakpoint
ALTER TABLE "app_trust_snapshots" ALTER COLUMN "global_ethos_effects_allowed" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_audit_events" DROP CONSTRAINT "staff_audit_events_action_check";--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_check" CHECK ("staff_audit_events"."action" in ('staff.applications.read', 'staff.escalated.read', 'staff.metrics.read', 'staff.deadletter.read', 'staff.standing.changed', 'staff.ethos.settings.changed', 'staff.ethos.terms.recorded', 'staff.ethos.fraud.recorded', 'staff.reputation.settings.changed', 'staff.reputation.terms.recorded', 'staff.reputation.fraud.recorded', 'staff.control_items.read', 'staff.control_items.created', 'staff.control_items.retired'));
