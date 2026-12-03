import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createTestDatabase, dropTestDatabase } from '@oxy.so/db/testing';
import postgres from 'postgres';

import {
  assertTargetDatabase,
  exportFromSource,
  importExport,
  inspectExport,
  readExport,
  reconcile,
  rollbackBatch,
} from '../modules/reputation/cutover/cutover';
import { canonicalLine, digestOfRows, type MovedRow } from '../modules/reputation/cutover/rows';
import { applySettings, clearSettings } from './support/reputation';

/**
 * The reputation cutover, end to end between two REAL databases: a stand-in for
 * Oxy Trust built from Oxy's own column names, and this service's migrated schema.
 *
 * The source is created here with the subset of Oxy's DDL the export reads. That
 * is the honest limit of what a test can know about production: it proves the
 * cutover moves what those columns say, and the runbook's dry run against the real
 * export is what proves the real data fits.
 *
 * Everything is keyed by a per-run suffix, because the target database is shared
 * with every other file in the suite and nothing may depend on it being empty.
 */

const { config } = await import('../config');
const { startDatabase } = await import('./support/tenants');
const { provisionTenant } = await import('./support/tenants');

const adminUrl = process.env.CROWDSOURCE_BACKEND_TEST_POSTGRES_URL as string;
let sourceUrl = '';
let source: postgres.Sql;
let target: postgres.Sql;
let directory: string;

const run = randomUUID().replace(/-/g, '').slice(0, 10);
const id = (name: string) => `${name}_${run}`;
const OXY_APP = `oxy_app_${run}`;
const UNBOUND_APP = `oxy_unbound_${run}`;
const DATABASE = new URL(config.databaseUrl).pathname.replace(/^\//, '');
let boundApplicationId = '';

const SOURCE_DDL = `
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
async function seedSource(): Promise<void> {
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

beforeAll(async () => {
  await startDatabase();
  sourceUrl = await createTestDatabase({
    adminUrl,
    migrate: async (url) => {
      const admin = postgres(url, { max: 1 });
      try {
        await admin.unsafe(SOURCE_DDL);
      } finally {
        await admin.end();
      }
    },
  });
  source = postgres(sourceUrl, { max: 2, onnotice: () => {} });
  target = postgres(config.databaseUrl, { max: 2, onnotice: () => {} });
  directory = await mkdtemp(path.join(tmpdir(), 'reputation-cutover-'));
  await seedSource();
  // The suite is about the move itself, so with the EU/EEA open; the gate has its own test.
  await applySettings();
  boundApplicationId = (await provisionTenant()).applicationId;
  await target`update applications set oxy_application_id = ${OXY_APP} where application_id = ${boundApplicationId}`;
}, 60_000);

afterAll(async () => {
  await clearSettings();
  await rm(directory, { recursive: true, force: true });
  for (const table of [
    'reputation_vouches',
    'reputation_civic_history',
    'reputation_conduct_effects',
    'reputation_identity_bindings',
    'reputation_transactions',
  ]) {
    await target.unsafe(`delete from ${table} where import_batch like 'cutover-test-${run}%'`);
  }
  await source.end();
  await target.end();
  await dropTestDatabase(sourceUrl);
});

const batch = (name: string) => `cutover-test-${run}-${name}`;
const count = async (table: string, where = `id like '%${run}'`) =>
  (
    (await target.unsafe(`select count(*)::int as n from ${table} where ${where}`)) as unknown as {
      n: number;
    }[]
  )[0]?.n;

describe('the export', () => {
  it('writes one consistent snapshot with a manifest that counts and digests it', async () => {
    const manifest = await exportFromSource(source, directory);
    expect(manifest.counts).toEqual({
      transactions: 6,
      verifiedSubjects: 1,
      balances: 3,
      subjects: 3,
      bindings: 2,
      effects: 1,
      vouches: 2,
      civicHistory: 2,
    });
    expect(manifest.effectsDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(manifest.pointsSumCenti).toBe((2 + 10 - 12 + 12 + 3 + 3) * 100);
    expect(manifest.byRule).toEqual({
      endorsement_received: 1,
      lease_signed: 1,
      lease_default: 2,
      validation_correct: 2,
    });
    expect(manifest.canonicalDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(Object.keys(manifest.files).sort()).toEqual([
      'civic_history.ndjson',
      'civic_source.json',
      'conduct_source.json',
      'identity_bindings.ndjson',
      'moderation_effects.ndjson',
      'personhood_vouches.ndjson',
      'reputation_balances.ndjson',
      'reputation_transactions.ndjson',
      'verified_subjects.ndjson',
    ]);
  });

  it('keeps microseconds, which a JavaScript Date would silently drop', async () => {
    const exported = await readExport(directory);
    const t1 = exported.rows.find((row) => row.id === id('t1'));
    expect(t1?.created_at).toBe('2026-06-20T10:00:00.123456Z');
    expect(exported.rows.find((row) => row.id === id('t2'))?.created_at).toBe(
      '2026-07-01T08:30:00.000001Z',
    );
  });

  it('is refused if a file was altered, truncated or swapped after it was written', async () => {
    const file = path.join(directory, 'reputation_transactions.ndjson');
    const original = await readFile(file, 'utf8');
    try {
      await writeFile(file, original.replace('"points":"2"', '"points":"3"'));
      await expect(readExport(directory)).rejects.toThrow('does not match the manifest');
      await writeFile(file, original.split('\n').slice(1).join('\n'));
      await expect(readExport(directory)).rejects.toThrow('does not match the manifest');
    } finally {
      await writeFile(file, original);
    }
    expect((await readExport(directory)).rows).toHaveLength(6);
  });

  it('only reads: the source is untouched', async () => {
    const [row] = await source<
      { n: number }[]
    >`select count(*)::int as n from reputation_transactions`;
    expect(row?.n).toBe(6);
  });
});

describe('an export that is not what it says', () => {
  it('is refused when it is another format, or its counts disagree with its rows', async () => {
    const file = path.join(directory, 'manifest.json');
    const original = await readFile(file, 'utf8');
    const manifest = JSON.parse(original);
    try {
      await writeFile(file, JSON.stringify({ ...manifest, format: 'something-else' }));
      await expect(readExport(directory)).rejects.toThrow('not a reputation cutover export');
      await writeFile(
        file,
        JSON.stringify({
          ...manifest,
          counts: { ...manifest.counts, transactions: 7, verifiedSubjects: 2, balances: 4 },
          pointsSumCenti: 1,
          canonicalDigest: `sha256:${'0'.repeat(64)}`,
        }),
      );
      await expect(readExport(directory)).rejects.toThrow(
        'transaction count, verified count, balance count, points sum, canonical digest',
      );
    } finally {
      await writeFile(file, original);
    }
  });

  it('rolls the whole import back when what it wrote does not reproduce the manifest', async () => {
    const exported = await readExport(directory);
    const wrong = {
      ...exported,
      manifest: { ...exported.manifest, canonicalDigest: `sha256:${'0'.repeat(64)}` },
    };
    await expect(
      importExport(target, wrong, {
        batch: batch('unverifiable'),
        dryRun: false,
        allowUnmappedApplications: true,
      }),
    ).rejects.toThrow('did not reproduce the export');
    expect(await count('reputation_transactions')).toBe(0);
    expect(await count('reputation_balances', `user_id like '%${run}'`)).toBe(0);
  });
});

describe('before anything is written', () => {
  it('refuses a target that is not the database it was told to write to', async () => {
    await expect(assertTargetDatabase(target, 'some_other_database')).rejects.toThrow(
      'refusing to write',
    );
    await assertTargetDatabase(target, DATABASE);
  });

  it('reports what it found, and a dry run writes nothing', async () => {
    const exported = await readExport(directory);
    const report = await importExport(target, exported, {
      batch: batch('dry'),
      dryRun: true,
      allowUnmappedApplications: false,
    });
    expect(report).toMatchObject({ dryRun: true, total: 6, inserted: 0, alreadyPresent: 0 });
    expect(Object.values(report.findings.unmappedApplications)).toEqual([2]);
    expect(report.findings.info).toMatchObject({ reversals: 1, legacyDeductions: 1 });
    expect(await count('reputation_transactions')).toBe(0);
    expect(await count('reputation_balances', `user_id like '%${run}'`)).toBe(0);
  });

  it('refuses rows an unbound application wrote, unless told to keep Oxy’s id', async () => {
    await expect(
      importExport(target, await readExport(directory), {
        batch: batch('unmapped'),
        dryRun: false,
        allowUnmappedApplications: false,
      }),
    ).rejects.toThrow('no application bound here');
    expect(await count('reputation_transactions')).toBe(0);
  });

  it('refuses rows the target cannot hold, and names them', async () => {
    const exported = await readExport(directory);
    const broken: MovedRow[] = exported.rows.map((row) =>
      row.id === id('t5')
        ? { ...row, reason: null }
        : row.id === id('t4')
          ? { ...row, reversed_transaction_id: 'missing' }
          : row,
    );
    const findings = inspectExport({ ...exported, rows: broken }, new Map());
    expect(findings.blocking).toEqual(
      expect.arrayContaining([
        `row ${id('t5')}: no reason`,
        `row ${id('t4')}: reverses a row not in the export`,
      ]),
    );
    expect(
      inspectExport(
        { ...exported, rows: [{ ...(exported.rows[0] as MovedRow), points: '1.5' }] },
        new Map(),
      ).blocking,
    ).toEqual(expect.arrayContaining([expect.stringContaining('points are not whole')]));
  });
});

describe('the region gate', () => {
  it('refuses an import that would move nobody, and a dry run says how many are the reason', async () => {
    await clearSettings();
    const exported = await readExport(directory);
    const options = { batch: batch('region'), allowUnmappedApplications: true };
    const report = await importExport(target, exported, { ...options, dryRun: true });
    expect(report.region).toMatchObject({ peopleMoved: 0, rowsMoved: 0, rowsLeft: 6 });
    await expect(importExport(target, exported, { ...options, dryRun: false })).rejects.toThrow(
      `${report.region.notRegionEligible} people are not known to live outside the EEA`,
    );
    expect(await count('reputation_transactions')).toBe(0);
    await applySettings();
  });
});

describe('the import', () => {
  it('moves every row under its own id, with its own timestamps, and verifies itself before committing', async () => {
    const report = await importExport(target, await readExport(directory), {
      batch: batch('main'),
      dryRun: false,
      allowUnmappedApplications: true,
    });
    expect(report).toMatchObject({
      dryRun: false,
      total: 6,
      inserted: 6,
      alreadyPresent: 0,
      divergent: [],
      verifiedSubjects: 1,
      balancesRecomputed: 3,
      verification: { digestMatches: true, countMatches: true },
    });
    expect(await count('reputation_transactions')).toBe(6);

    const [t1] = await target<Record<string, unknown>[]>`
      select application_id, legacy_application_id, credential_id, legacy_credential_id, origin,
             import_batch, rules_version, rule_id, source_event_id, points::text as points,
             to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
             metadata::text as metadata
      from reputation_transactions where id = ${id('t1')}`;
    expect(t1).toMatchObject({
      // Bound: the application is this service's, and Oxy's id is kept beside it.
      application_id: boundApplicationId,
      legacy_application_id: OXY_APP,
      // A credential Oxy issued is provenance only, never one this service resolves.
      credential_id: null,
      legacy_credential_id: 'cred_1',
      origin: 'oxy_import',
      import_batch: batch('main'),
      rules_version: 4,
      rule_id: 'endorsement_received',
      source_event_id: `endorse:${run}`,
      points: '2.00',
      created_at: '2026-06-20T10:00:00.123456Z',
    });
    expect(JSON.parse(t1?.metadata as string)).toEqual({ a: [1, 2], b: 1 });

    // Unbound: no application here, Oxy's id kept as it was.
    const [t3] = await target<Record<string, unknown>[]>`
      select application_id, legacy_application_id, status, points::text as points
      from reputation_transactions where id = ${id('t3')}`;
    expect(t3).toMatchObject({
      application_id: null,
      legacy_application_id: UNBOUND_APP,
      status: 'reversed',
      points: '-12.00',
    });
  });

  it('carries the legacy deduction in unchanged, with no decision, and leaves it findable', async () => {
    const [row] = await target<{ decision_id: string | null; origin: string }[]>`
      select decision_id, origin from reputation_transactions where id = ${id('t3')}`;
    expect(row).toEqual({ decision_id: null, origin: 'oxy_import' });
  });

  it('carries the verification fact, and recomputes the balances from the moved ledger', async () => {
    const [alice] = await target<{ total: string; trust_tier: string; breakdown_social: string }[]>`
      select total::text, trust_tier, breakdown_social::text from reputation_balances where user_id = ${id('alice')}`;
    expect(alice).toEqual({ total: '12.00', trust_tier: 'verified', breakdown_social: '2.00' });
    const [bob] = await target<{ total: string; breakdown_penalties: string }[]>`
      select total::text, breakdown_penalties::text from reputation_balances where user_id = ${id('bob')}`;
    expect(bob).toEqual({ total: '0.00', breakdown_penalties: '12.00' });
    const [subject] = await target<{ verified: boolean; verified_source: string }[]>`
      select verified, verified_source from reputation_subjects where user_id = ${id('alice')}`;
    expect(subject).toEqual({ verified: true, verified_source: 'oxy_import' });
  });

  it('is idempotent: running it again changes nothing', async () => {
    const report = await importExport(target, await readExport(directory), {
      batch: batch('again'),
      dryRun: false,
      allowUnmappedApplications: true,
    });
    expect(report).toMatchObject({ inserted: 0, alreadyPresent: 6, verifiedSubjects: 0 });
    expect(await count('reputation_transactions')).toBe(6);
    // The first run's batch still owns the rows: a second run claims nothing.
    expect(await count('reputation_transactions', `import_batch = '${batch('main')}'`)).toBe(6);
    expect(await count('reputation_transactions', `import_batch = '${batch('again')}'`)).toBe(0);
  });
});

describe('reconciliation', () => {
  it('finds the target equal to the export, row by row and in total', async () => {
    const report = await reconcile(target, await readExport(directory));
    expect(report).toMatchObject({
      ok: true,
      ledger: { expected: 6, found: 6, digestMatches: true, mismatchedRowIds: [] },
      derivation: { people: 3, hardMismatches: [], tierDifferences: 0 },
      target: { compared: 3, mismatches: [] },
      verifiedSubjects: { expected: 1, found: 1 },
    });
  });

  it('proves this service derives Oxy’s own balances from Oxy’s own rows, and says when it does not', async () => {
    const exported = await readExport(directory);
    const wrong = {
      ...exported,
      balances: exported.balances.map((b) =>
        b.user_id === id('carol') ? { ...b, total: '7' } : b,
      ),
    };
    const report = await reconcile(target, wrong);
    expect(report.ok).toBe(false);
    expect(report.derivation.hardMismatches).toHaveLength(1);
    // Shortened, so the report never prints an account id.
    expect(report.derivation.hardMismatches[0]).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(report)).not.toContain(id('carol'));
  });

  it('reports a tier difference without failing: Oxy’s tier can include strikes that are not in this move', async () => {
    const exported = await readExport(directory);
    const tiered = {
      ...exported,
      balances: exported.balances.map((b) =>
        b.user_id === id('bob') ? { ...b, trust_tier: 'restricted' } : b,
      ),
    };
    const report = await reconcile(target, tiered);
    expect(report.derivation.tierDifferences).toBe(1);
    expect(report.ok).toBe(true);
  });

  it('catches a row changed in the target, by id', async () => {
    await target`update reputation_transactions set reason = 'edited' where id = ${id('t2')}`;
    try {
      const report = await reconcile(target, await readExport(directory));
      expect(report.ok).toBe(false);
      expect(report.ledger).toMatchObject({ digestMatches: false, mismatchedRowIds: [id('t2')] });
    } finally {
      await target`update reputation_transactions set reason = 'Lease fully signed' where id = ${id('t2')}`;
    }
    expect((await reconcile(target, await readExport(directory))).ok).toBe(true);
  });

  it('refuses to import over a row that differs, and never overwrites it', async () => {
    await target`update reputation_transactions set points = 99 where id = ${id('t5')}`;
    try {
      await expect(
        importExport(target, await readExport(directory), {
          batch: batch('divergent'),
          dryRun: false,
          allowUnmappedApplications: true,
        }),
      ).rejects.toThrow('already in the target differ');
      const [row] = await target<
        { points: string }[]
      >`select points::text from reputation_transactions where id = ${id('t5')}`;
      expect(row?.points).toBe('99.00');
    } finally {
      await target`update reputation_transactions set points = 3 where id = ${id('t5')}`;
    }
  });

  it('agrees with the pure canonical digest', async () => {
    const exported = await readExport(directory);
    expect(digestOfRows(exported.rows)).toBe(exported.manifest.canonicalDigest);
    const [first] = exported.rows;
    expect(canonicalLine(first as MovedRow)).toContain('"2.00"');
  });
});

describe('bindings and consequences', () => {
  const standingOf = async (user: string) =>
    (
      await target<{ conduct_standing: string; conduct_active_risk: number }[]>`
        select conduct_standing, conduct_active_risk from reputation_balances where user_id = ${user}`
    )[0];

  it('moves them with the ledger, keeps Oxy’s rows verbatim and derives the standing', async () => {
    const [effect] = await target<
      { user_id: string; strike_status: string; application_id: string; proof: string }[]
    >`select user_id, strike_status, application_id, legacy->'effect'->>'proof_hash' as proof
      from reputation_conduct_effects where id = ${id('e1')}`;
    expect(effect).toEqual({
      user_id: id('carol'),
      strike_status: 'active',
      application_id: boundApplicationId,
      proof: 'sha256:x',
    });
    const bindings = await target<{ status: string; application_id: string | null }[]>`
      select status, application_id from reputation_identity_bindings
      where id in (${id('b1')}, ${id('b2')}) order by id`;
    expect([...bindings]).toEqual([
      { status: 'active', application_id: boundApplicationId },
      { status: 'revoked', application_id: null },
    ]);
    expect(await standingOf(id('carol'))).toEqual({
      conduct_standing: 'watch',
      conduct_active_risk: 3,
    });
    const report = await reconcile(target, await readExport(directory));
    expect(report.conduct).toEqual({ expected: 3, mismatchedIds: [] });
    expect(report.derivation.conductRiskDifferences).toBe(0);
  });

  it('catches a moved row whose columns no longer say what Oxy’s did', async () => {
    const exported = await readExport(directory);
    await target`update reputation_conduct_effects set active_risk = 20 where id = ${id('e1')}`;
    const report = await reconcile(target, exported);
    expect(report.ok).toBe(false);
    expect(report.conduct.mismatchedIds).toContain(id('e1'));
    await target`update reputation_conduct_effects set active_risk = 3 where id = ${id('e1')}`;

    await target`update reputation_identity_bindings
      set legacy = jsonb_set(legacy, '{local_principal_id}', '"changed"') where id = ${id('b1')}`;
    await expect(
      importExport(target, exported, {
        batch: batch('again'),
        dryRun: false,
        allowUnmappedApplications: true,
      }),
    ).rejects.toThrow('differ from the export');
    await target`update reputation_identity_bindings
      set legacy = jsonb_set(legacy, '{local_principal_id}', '"local_1"') where id = ${id('b1')}`;
  });

  it('is refused when the effects are not the ones the manifest counted', async () => {
    const manifestPath = path.join(directory, 'manifest.json');
    const original = await readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(original) as { effectsDigest: string; bindingsDigest: string };
    await writeFile(
      manifestPath,
      JSON.stringify({ ...manifest, effectsDigest: 'sha256:0', bindingsDigest: 'sha256:0' }),
    );
    await expect(readExport(directory)).rejects.toThrow('binding digest, effect digest');
    await writeFile(manifestPath, original);
  });

  it('rolls everything back when a column does not survive the move', async () => {
    const exported = await readExport(directory);
    await rollbackBatch(target, batch('main'), true);
    const [effect] = exported.conduct.effects;
    const doc = JSON.parse(effect?.doc as string) as { effect: Record<string, unknown> };
    // A third decimal that `numeric(12,2)` cannot hold.
    doc.effect.points = 3.005;
    await expect(
      importExport(
        target,
        {
          ...exported,
          conduct: {
            ...exported.conduct,
            effects: [{ id: id('e1'), doc: JSON.stringify(doc) }],
          },
        },
        { batch: batch('main'), dryRun: false, allowUnmappedApplications: true },
      ),
    ).rejects.toThrow('rolled back');
    expect(await count('reputation_transactions')).toBe(0);
    expect(await count('reputation_conduct_effects')).toBe(0);
    await importExport(target, exported, {
      batch: batch('main'),
      dryRun: false,
      allowUnmappedApplications: true,
    });
  });

  it('refuses a source this service cannot take as it is', async () => {
    const exported = await readExport(directory);
    const [effect] = exported.conduct.effects;
    const doc = JSON.parse(effect?.doc as string) as {
      effect: Record<string, unknown>;
      strike: Record<string, unknown>;
    };
    doc.effect.transaction_id = 'missing';
    doc.effect.reversal_transaction_id = 'missing_too';
    doc.effect.policy_version_oxy_conduct = 'oxy.2099.1';
    doc.strike.risk_points = 99;
    const findings = inspectExport(
      {
        ...exported,
        conduct: {
          ...exported.conduct,
          effects: [{ id: 'bad', doc: JSON.stringify(doc) }],
          source: {
            ...exported.conduct.source,
            orphanStrikes: 1,
            reviewerProfiles: 2,
            policies: exported.conduct.source.policies.map((policy) => ({
              ...policy,
              multi_finding_cap: 9,
            })),
          },
        },
      },
      new Map(),
    );
    expect(findings.blocking).toEqual([
      'policy oxy.2026.1: differs from the policy this service applies',
      '1 strikes belong to no effect',
      'reporter or reviewer reputation profiles hold rows, and nothing here takes them',
      'effect bad: its ledger row is not in the export',
      'effect bad: its reversal row is not in the export',
      'effect bad: decided under another conduct policy',
      'effect bad: disagrees with its strike',
    ]);
    expect(findings.info.applicationsAllowedGlobalEffectsInSource).toBe(1);
  });
});

describe('the civic data', () => {
  it('moves the vouch graph and the retired jury’s history, verbatim', async () => {
    const vouches = await target<{ stake: number; status: string; ended_at: Date | null }[]>`
      select stake, status, ended_at from reputation_vouches
      where vouch_id in (${id('v1')}, ${id('v2')}) order by vouch_id`;
    expect(vouches.map((v) => [v.stake, v.status, v.ended_at === null])).toEqual([
      [10, 'active', true],
      [20, 'withdrawn', false],
    ]);
    const [request] = await target<{ user_ids: string[]; verdict: string }[]>`
      select user_ids, doc->'body'->'votes'->0->>'verdict' as verdict
      from reputation_civic_history where id = ${id('r1')}`;
    expect(request?.verdict).toBe('valid');
    expect(request?.user_ids.sort()).toEqual([id('alice'), id('bob'), id('candidate')]);
    const report = await reconcile(target, await readExport(directory));
    expect(report.civic).toEqual({ expected: 4, mismatchedIds: [] });
  });

  it('refuses an open validation request, a changed row and an altered export', async () => {
    const exported = await readExport(directory);
    expect(
      inspectExport(
        { ...exported, civic: { ...exported.civic, openValidationRequests: 1 } },
        new Map(),
      ).blocking,
    ).toContain('1 civic validation requests are still open in Oxy');

    await target`update reputation_vouches set legacy = jsonb_set(legacy, '{record_id}', '"x"')
      where vouch_id = ${id('v1')}`;
    expect((await reconcile(target, exported)).civic.mismatchedIds).toEqual([id('v1')]);
    await expect(
      importExport(target, exported, {
        batch: batch('again'),
        dryRun: false,
        allowUnmappedApplications: true,
      }),
    ).rejects.toThrow('civic rows already in the target differ');
    await target`update reputation_vouches set legacy = jsonb_set(legacy, '{record_id}', '"rec_1"')
      where vouch_id = ${id('v1')}`;

    const manifestPath = path.join(directory, 'manifest.json');
    const original = await readFile(manifestPath, 'utf8');
    await writeFile(
      manifestPath,
      JSON.stringify({
        ...(JSON.parse(original) as object),
        vouchesDigest: 'sha256:0',
        civicHistoryDigest: 'sha256:0',
      }),
    );
    await expect(readExport(directory)).rejects.toThrow('vouches, civic history');
    await writeFile(manifestPath, original);
  });
});

describe('the way back', () => {
  it('refuses to remove a batch a row this service wrote now depends on', async () => {
    const dependant = id('native_reversal');
    await target`
      insert into reputation_transactions
        (id, user_id, points, rule_id, rules_version, category, reason, reversed_transaction_id, decision_id)
      values (${dependant}, ${id('alice')}, -2, 'endorsement_received', 4, 'social', 'reversed', ${id('t1')}, 'dec_x')`;
    try {
      await expect(rollbackBatch(target, batch('main'), true)).rejects.toThrow(
        'would destroy them',
      );
      expect(await count('reputation_transactions', `import_batch = '${batch('main')}'`)).toBe(6);
    } finally {
      await target`delete from reputation_transactions where id = ${dependant}`;
    }
  });

  it('is a dry run unless confirmed, and reports what it would remove', async () => {
    const dry = await rollbackBatch(target, batch('main'), false);
    expect(dry).toEqual({
      confirmed: false,
      batch: batch('main'),
      transactions: 6,
      subjects: 1,
      balancesRecomputed: 0,
      balancesDeleted: 0,
      bindings: 2,
      effects: 1,
      vouches: 2,
      civicHistory: 2,
    });
    expect(await count('reputation_transactions')).toBe(6);
  });

  it('removes exactly what the import added, balances included, and the export can be imported again', async () => {
    const done = await rollbackBatch(target, batch('main'), true);
    expect(done).toMatchObject({
      confirmed: true,
      transactions: 6,
      subjects: 1,
      balancesDeleted: 3,
    });
    expect(await count('reputation_transactions')).toBe(0);
    expect(await count('reputation_balances', `user_id like '%${run}'`)).toBe(0);
    expect(await count('reputation_subjects', `user_id like '%${run}'`)).toBe(0);

    const again = await importExport(target, await readExport(directory), {
      batch: batch('second'),
      dryRun: false,
      allowUnmappedApplications: true,
    });
    expect(again.inserted).toBe(6);
    expect((await reconcile(target, await readExport(directory))).ok).toBe(true);
  });

  it('keeps a person’s balance when they have rows the batch did not add', async () => {
    const native = id('native_row');
    await target`
      insert into reputation_transactions
        (id, user_id, points, rule_id, rules_version, category, reason, evidence_kind, evidence_reference)
      values (${native}, ${id('carol')}, 10, 'lease_signed', 4, 'trust', 'Lease', 'signed_event', 'l1')`;
    try {
      const done = await rollbackBatch(target, batch('second'), true);
      expect(done.balancesRecomputed).toBe(1);
      const [carol] = await target<
        { total: string }[]
      >`select total::text from reputation_balances where user_id = ${id('carol')}`;
      expect(carol?.total).toBe('10.00');
    } finally {
      await target`delete from reputation_transactions where id = ${native}`;
      await target`delete from reputation_balances where user_id = ${id('carol')}`;
    }
  });
});
