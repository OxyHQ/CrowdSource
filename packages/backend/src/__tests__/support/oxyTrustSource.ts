import type postgres from 'postgres';

/**
 * A stand-in for Oxy Trust's database, built with the subset of Oxy's DDL the
 * cutover reads, and rows as Oxy would hold them. `run` suffixes every id, since
 * the target database is shared with the rest of the suite.
 *
 * `reputationCutover.realdb.test.ts` still carries its own copy of this.
 */
export function oxyTrustSource(run: string) {
  const id = (name: string) => `${name}_${run}`;
  const OXY_APP = `oxy_app_${run}`;
  const UNBOUND_APP = `oxy_unbound_${run}`;
  const ddl = `
  create table users (id text primary key, verified boolean not null default false);
  create table reputation_transactions (
    id text primary key, user_id text not null, points integer not null, action_type text not null,
    category text not null, application_id text, credential_id text, source_action_id text,
    source_action_type text, target_entity_id text, target_entity_type text,
    status text not null default 'active', reversed_transaction_id text, reason text, metadata jsonb,
    created_by_user_id text, reviewed_by_user_id text, reviewed_at timestamptz, caused_by text,
    depth smallint, created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create table reputation_balances (
    user_id text primary key, total integer not null, positive integer not null,
    negative integer not null, breakdown_content integer not null, breakdown_social integer not null,
    breakdown_trust integer not null, breakdown_moderation integer not null,
    breakdown_physical integer not null, breakdown_penalties integer not null,
    trust_tier text not null, conduct_active_risk double precision not null default 0
  );
  create table identity_bindings (
    id text primary key, application_id text not null, user_id text not null,
    local_principal_id text not null, binding_type text not null, status text not null,
    verified_at timestamptz not null, credential_id text, revoked_at timestamptz,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now()
  );
  create table moderation_policies (
    id text primary key, policy_version text not null, repetition_multipliers double precision[] not null,
    repetition_window_days integer not null, multi_finding_secondary_share double precision not null,
    multi_finding_cap double precision not null
  );
  create table moderation_policy_severity_rules (
    policy_id text not null, severity text not null, points double precision not null,
    risk_points double precision not null, risk_expiry_days integer
  );
  create table moderation_policy_standing_thresholds (
    policy_id text not null, standing text not null, min_risk double precision not null
  );
  create table conduct_strikes (
    id text primary key, user_id text not null, incident_id text not null, decision_id text not null,
    decision_revision integer not null, effect_type text not null, severity text not null,
    risk_points double precision not null, family text not null, status text not null,
    expires_at timestamptz, policy_version text not null, transaction_id text not null,
    resolved_at timestamptz, created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create table moderation_effects (
    id text primary key, event_id text not null, incident_id text not null, case_id text not null,
    decision_id text not null, decision_revision integer not null, principal_id text not null,
    binding_id text not null, application_id text not null, credential_id text,
    effect_type text not null, status text not null, points double precision not null,
    active_risk double precision not null, severity text not null, family text not null,
    repetition_multiplier double precision not null, multi_finding_multiplier double precision not null,
    idempotency_key text not null, transaction_id text not null, strike_id text,
    reversal_transaction_id text, policy_version_universal text not null,
    policy_version_application text not null, policy_version_oxy_conduct text not null,
    proof_hash text not null, applied_at timestamptz not null, reversed_at timestamptz,
    reversal_reason text, created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create table personhood_vouches (
    id text primary key, voucher_user_id text not null, subject_user_id text not null,
    stake_amount integer not null, record_id text not null, status text not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now()
  );
  create table validation_requests (
    id text primary key, subject_user_id text not null, status text not null,
    candidate_snapshot jsonb not null default '[]'
  );
  create table validation_request_validators (
    request_id text not null, user_id text not null, position integer not null
  );
  create table validation_votes (
    id text primary key, request_id text not null, validator_user_id text not null,
    verdict text not null
  );
  create table validator_affinities (
    validator_a text not null, validator_b text not null, co_vote_count integer not null
  );
  create table reporter_reputation_profiles (id text primary key);
  create table reviewer_reputation_profiles (id text primary key);
  create table application_moderation_trust (
    application_id text primary key, global_reputation_effects_allowed boolean not null
  );`;

  /** Rows as Oxy would hold them: one verified person, one with a reversed deduction, one reporter. */
  async function seed(source: postgres.Sql): Promise<void> {
    await source.unsafe(`
    insert into users (id, verified) values ('${id('alice')}', true), ('${id('bob')}', false), ('${id('carol')}', false);
    insert into reputation_transactions
      (id, user_id, points, action_type, category, application_id, credential_id, source_action_id,
       source_action_type, status, reversed_transaction_id, reason, metadata, created_by_user_id,
       reviewed_by_user_id, reviewed_at, created_at, updated_at)
    values
      ('${id('t1')}', '${id('alice')}', 2, 'endorsement_received', 'social', '${OXY_APP}', 'cred_1',
       'endorse:${run}', null, 'active', null, 'Endorsed', '{"b": 1, "a": [1, 2]}', '${id('bob')}',
       null, null, '2026-06-20 10:00:00.123456+00', '2026-06-20 10:00:00.123456+00'),
      ('${id('t2')}', '${id('alice')}', 10, 'lease_signed', 'trust', '${OXY_APP}', 'cred_1',
       'lease:${run}', null, 'active', null, 'Lease fully signed', null, null, null, null,
       '2026-07-01 08:30:00.000001+00', '2026-07-01 08:30:00.000001+00'),
      ('${id('t3')}', '${id('bob')}', -12, 'lease_default', 'penalty', '${UNBOUND_APP}', null, null,
       null, 'reversed', null, 'Lease ended in default', null, null, '${id('staff')}',
       '2026-07-03 09:00:00.5+00', '2026-07-02 09:00:00+00', '2026-07-03 09:00:00.5+00'),
      ('${id('t4')}', '${id('bob')}', 12, 'lease_default', 'penalty', '${UNBOUND_APP}', null, null,
       null, 'active', '${id('t3')}', 'Reversal of ${id('t3')}', null, '${id('staff')}',
       '${id('staff')}', '2026-07-03 09:00:00.5+00', '2026-07-03 09:00:00.5+00', '2026-07-03 09:00:00.5+00'),
      ('${id('t5')}', '${id('carol')}', 3, 'validation_correct', 'trust', null, null, null,
       'report_confirmed', 'active', null, 'Voted with the majority', null, null, null, null,
       '2026-08-01 00:00:00+00', '2026-08-01 00:00:00+00'),
      ('${id('t6')}', '${id('carol')}', 3, 'validation_correct', 'trust', null, null, null,
       'report_rejected', 'active', null, 'Voted with the majority', null, null, null, null,
       '2026-08-02 00:00:00+00', '2026-08-02 00:00:00+00');
    insert into reputation_balances values
      ('${id('alice')}', 12, 12, 0, 0, 2, 10, 0, 0, 0, 'verified', 0),
      ('${id('bob')}', 0, 12, -12, 0, 0, 0, 0, 0, 12, 'new', 0),
      ('${id('carol')}', 6, 6, 0, 0, 0, 6, 0, 0, 0, 'new', 3);

    insert into identity_bindings
      (id, application_id, user_id, local_principal_id, binding_type, status, verified_at, revoked_at)
    values
      ('${id('b1')}', '${OXY_APP}', '${id('carol')}', 'local_1', 'oauth_grant', 'active',
       '2026-05-01 10:00:00.000007+00', null),
      ('${id('b2')}', '${UNBOUND_APP}', '${id('bob')}', 'local_2', 'session_proof', 'revoked',
       '2026-05-02 10:00:00+00', '2026-05-03 10:00:00+00');
    insert into moderation_policies values
      ('${id('p1')}', 'oxy.2026.1', '{1,1.5,2,2.5}', 365, 0.25, 1.5);
    insert into moderation_policy_severity_rules values
      ('${id('p1')}', 'low', -2, 1, 30), ('${id('p1')}', 'medium', -8, 3, 90),
      ('${id('p1')}', 'high', -20, 8, 180), ('${id('p1')}', 'critical', -50, 20, null);
    insert into moderation_policy_standing_thresholds values
      ('${id('p1')}', 'restricted', 20), ('${id('p1')}', 'limited', 8),
      ('${id('p1')}', 'watch', 1), ('${id('p1')}', 'good', 0);
    insert into conduct_strikes values
      ('${id('s1')}', '${id('carol')}', 'inc_${run}', 'dec_${run}', 1, 'conduct_penalty', 'medium', 3,
       'harassment', 'active', '2099-01-01 00:00:00+00', 'oxy.2026.1', '${id('t5')}', null);
    insert into moderation_effects values
      ('${id('e1')}', 'evt_${run}', 'inc_${run}', 'case_${run}', 'dec_${run}', 1, '${id('carol')}',
       '${id('b1')}', '${OXY_APP}', 'cred_1', 'conduct_penalty', 'applied', 3, 3, 'medium',
       'harassment', 1, 1, 'key_${run}', '${id('t5')}', '${id('s1')}', null, 'u', 'a', 'oxy.2026.1',
       'sha256:x', '2026-08-01 00:00:00.000009+00', null, null);
    insert into application_moderation_trust values ('${OXY_APP}', true);
    insert into personhood_vouches values
      ('${id('v1')}', '${id('alice')}', '${id('bob')}', 10, 'rec_1', 'active',
       '2026-06-01 00:00:00.000003+00', '2026-06-01 00:00:00+00'),
      ('${id('v2')}', '${id('carol')}', '${id('bob')}', 20, 'rec_2', 'withdrawn',
       '2026-06-01 00:00:00+00', '2026-07-01 00:00:00+00');
    insert into validation_requests values
      ('${id('r1')}', '${id('alice')}', 'expired', '[{"userId": "${id('candidate')}", "weight": 1}]');
    insert into validation_request_validators values ('${id('r1')}', '${id('bob')}', 0);
    insert into validation_votes values ('${id('vv1')}', '${id('r1')}', '${id('bob')}', 'valid');
    insert into validator_affinities values ('${id('bob')}', '${id('carol')}', 2);`);
  }

  return { id, OXY_APP, UNBOUND_APP, ddl, seed };
}
