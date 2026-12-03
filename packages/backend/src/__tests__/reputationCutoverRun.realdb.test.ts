import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createTestDatabase, dropTestDatabase } from '@oxy.so/db/testing';
import postgres from 'postgres';

import {
  runCutover,
  SOURCE_TABLES,
  type RunMode,
  type RunOptions,
} from '../modules/reputation/cutover/run';
import { oxyTrustSource } from './support/oxyTrustSource';

/**
 * One run of the cutover as the one-off task does it, between two real
 * databases, with a source login granted exactly what the runbook says the
 * production one is granted. That the run succeeds on those grants and nothing
 * more is what proves the list is complete.
 */

const { config } = await import('../config');
const { startDatabase } = await import('./support/tenants');
const { provisionTenant } = await import('./support/tenants');
const { applySettings, clearSettings } = await import('./support/reputation');

const adminUrl = process.env.CROWDSOURCE_BACKEND_TEST_POSTGRES_URL as string;
const run = randomUUID().replace(/-/g, '').slice(0, 10);
const oxy = oxyTrustSource(run);
const READER = `cutover_reader_${run}`;

let sourceUrl = '';
let sourceDatabase = '';
let owner: postgres.Sql;
let reader: postgres.Sql;
let target: postgres.Sql;
let temporaryRoot: string;
let boundApplicationId = '';

beforeAll(async () => {
  await startDatabase();
  sourceUrl = await createTestDatabase({
    adminUrl,
    migrate: async (url) => {
      const admin = postgres(url, { max: 1 });
      try {
        await admin.unsafe(oxy.ddl);
      } finally {
        await admin.end();
      }
    },
  });
  sourceDatabase = new URL(sourceUrl).pathname.replace(/^\//, '');
  owner = postgres(sourceUrl, { max: 1, onnotice: () => {} });
  await oxy.seed(owner);
  const others = SOURCE_TABLES.filter((name) => name !== 'users');
  await owner.unsafe(`
    create role ${READER} login password '${READER}' nosuperuser nobypassrls;
    grant usage on schema public to ${READER};
    grant select (id, verified) on users to ${READER};
    grant select on ${others.join(', ')} to ${READER};`);
  const readerUrl = new URL(sourceUrl);
  readerUrl.username = READER;
  readerUrl.password = READER;
  reader = postgres(readerUrl.toString(), { max: 1, onnotice: () => {} });

  target = postgres(config.databaseUrl, { max: 2, onnotice: () => {} });
  temporaryRoot = await mkdtemp(path.join(tmpdir(), 'cutover-run-test-'));
  boundApplicationId = (await provisionTenant()).applicationId;
  await target`update applications set oxy_application_id = ${oxy.OXY_APP} where application_id = ${boundApplicationId}`;
  // The suite is about the run itself, so with the EU/EEA open; the gate has its own test.
  await applySettings();
}, 60_000);

afterAll(async () => {
  await clearSettings();
  await rm(temporaryRoot, { recursive: true, force: true });
  for (const table of [
    'reputation_vouches',
    'reputation_civic_history',
    'reputation_conduct_effects',
    'reputation_identity_bindings',
    'reputation_transactions',
  ]) {
    await target.unsafe(`delete from ${table} where import_batch like 'cutover-run-${run}%'`);
  }
  await reader.end();
  await owner.unsafe(`drop owned by ${READER}; drop role ${READER};`);
  await owner.end();
  await target.end();
  await dropTestDatabase(sourceUrl);
});

const batch = (name: string) => `cutover-run-${run}-${name}`;

async function attempt(
  mode: RunMode,
  name: string,
  overrides: Partial<RunOptions> = {},
  source: postgres.Sql = reader,
) {
  const published: Record<string, unknown>[] = [];
  const details: string[] = [];
  const exitCode = await runCutover(
    {
      source,
      target,
      temporaryRoot,
      publish: (entry) => published.push(entry),
      detail: (message) => details.push(message),
    },
    {
      mode,
      batch: batch(name),
      sourceDatabase,
      allowUnmappedApplications: true,
      ...overrides,
    },
  );
  const stage = (wanted: string) =>
    published.find((entry) => entry.stage === wanted) as Record<string, never> | undefined;
  return { exitCode, published, details, stage, text: JSON.stringify(published) };
}

const moved = async () => {
  const [row] = await target<{ n: number }[]>`
    select count(*)::int as n from reputation_transactions where id like ${`%${run}`}`;
  return row?.n;
};

/** Nothing the public report says may name a row or a person. */
const IDENTIFIERS = ['alice', 'bob', 'carol', 't1', 't3', 'b1', 'e1', 'v1', 'r1'].map(oxy.id);

describe('the source login', () => {
  it('is refused when it can write what it reads', async () => {
    const result = await attempt('import', 'writable', {}, owner);
    expect(result.exitCode).toBe(1);
    expect(result.stage('source-check')).toMatchObject({ failed: true });
    expect(result.details.join('\n')).toContain('Use a read-only login');
    expect(await moved()).toBe(0);
  });

  it('is refused when it is on another database', async () => {
    const result = await attempt('import', 'elsewhere', { sourceDatabase: 'oxy_api' });
    expect(result.exitCode).toBe(1);
    expect(result.stage('export')).toBeUndefined();
    expect(await moved()).toBe(0);
  });

  it('refuses an empty ledger instead of reconciling nothing perfectly', async () => {
    await owner`alter table reputation_transactions rename to kept`;
    await owner.unsafe(`create table reputation_transactions (like kept including all);
      grant select on reputation_transactions to ${READER};`);
    try {
      const result = await attempt('import', 'empty');
      expect(result.exitCode).toBe(2);
      expect(result.published).toContainEqual({
        stage: 'export',
        refused: 'the source ledger is empty',
      });
      expect(result.stage('dry-run')).toBeUndefined();
    } finally {
      await owner.unsafe(
        'drop table reputation_transactions; alter table kept rename to reputation_transactions;',
      );
    }
  });
});

describe('the region gate', () => {
  it('ends a rehearsal and an import refused after the dry run, publishing only a count', async () => {
    await clearSettings();
    try {
      for (const mode of ['rehearse', 'import'] as const) {
        const result = await attempt(mode, 'region');
        expect(result.exitCode).toBe(2);
        expect(result.published.map((entry) => entry.stage)).toEqual(['export', 'dry-run', 'done']);
        expect(result.stage('dry-run')?.region).toMatchObject({ peopleMoved: 0, rowsMoved: 0 });
        for (const identifier of IDENTIFIERS) expect(result.text).not.toContain(identifier);
      }
      expect(await moved()).toBe(0);
    } finally {
      await applySettings();
    }
  });
});

describe('a mixed batch', () => {
  it('imports the part that may move, reconciles it, and publishes counts only', async () => {
    await clearSettings();
    for (const person of ['alice', 'carol']) {
      await target`
        insert into reputation_subjects (user_id, outside_eea) values (${oxy.id(person)}, true)
        on conflict (user_id) do update set outside_eea = true`;
    }
    await owner`update reputation_transactions set created_by_user_id = null where id = ${oxy.id('t1')}`;
    try {
      const result = await attempt('import', 'mixed');
      expect(result.exitCode).toBe(0);
      expect(result.published.map((entry) => entry.stage)).toEqual([
        'export',
        'dry-run',
        'import',
        'reconcile',
        'done',
      ]);
      expect(result.stage('import')).toMatchObject({ inserted: 4 });
      expect(result.stage('reconcile')).toMatchObject({
        ok: true,
        region: { peopleMoved: 2, rowsMoved: 4, rowsLeft: 2 },
      });
      for (const identifier of IDENTIFIERS) expect(result.text).not.toContain(identifier);
      expect(await moved()).toBe(4);
    } finally {
      await attempt('rollback', 'mixed');
      await owner`update reputation_transactions set created_by_user_id = ${oxy.id('bob')} where id = ${oxy.id('t1')}`;
      await target`delete from reputation_subjects where user_id like ${`%${run}`}`;
      await applySettings();
    }
  });
});

describe('one run, one process', () => {
  it('rehearses without writing, and leaves no export behind', async () => {
    const result = await attempt('rehearse', 'rehearsal');
    expect(result.exitCode).toBe(0);
    expect(result.published.map((entry) => entry.stage)).toEqual(['export', 'dry-run', 'done']);
    expect(result.stage('export')).toMatchObject({ counts: { transactions: 6 } });
    expect(await moved()).toBe(0);
    expect(await readdir(temporaryRoot)).toEqual([]);
  });

  it('stops after the dry run when an application is not bound', async () => {
    const result = await attempt('import', 'unmapped', { allowUnmappedApplications: false });
    expect(result.exitCode).toBe(2);
    expect(result.stage('dry-run')).toMatchObject({
      unmappedApplications: { applications: 1, rows: 2 },
    });
    expect(result.stage('import')).toBeUndefined();
    expect(await moved()).toBe(0);
    expect(await readdir(temporaryRoot)).toEqual([]);
  });

  it('counts a blocking row by its reason, without naming it', async () => {
    await owner`update reputation_transactions set reason = null where id = ${oxy.id('t1')}`;
    try {
      const result = await attempt('import', 'blocked');
      expect(result.exitCode).toBe(2);
      expect(result.stage('inspect')).toMatchObject({
        blocking: { count: 1, reasons: { 'no reason': 1 } },
      });
      expect(result.stage('dry-run')).toBeUndefined();
      expect(result.stage('import')).toBeUndefined();
      expect(result.text).not.toContain(oxy.id('t1'));
      // The private log still says which row.
      expect(result.details.join('\n')).toContain(oxy.id('t1'));
    } finally {
      await owner`update reputation_transactions set reason = 'Endorsed' where id = ${oxy.id('t1')}`;
    }
  });

  it('imports and reconciles, publishing counts and digests and no identifier', async () => {
    const result = await attempt('import', 'real');
    expect(result.exitCode).toBe(0);
    expect(result.published.map((entry) => entry.stage)).toEqual([
      'export',
      'dry-run',
      'import',
      'reconcile',
      'done',
    ]);
    expect(result.stage('import')).toMatchObject({ inserted: 6 });
    expect(result.stage('reconcile')).toMatchObject({ ok: true });
    for (const identifier of IDENTIFIERS) expect(result.text).not.toContain(identifier);
    expect(await moved()).toBe(6);
    expect(await readdir(temporaryRoot)).toEqual([]);
  });

  it('is safe to repeat', async () => {
    const result = await attempt('import', 'again');
    expect(result.exitCode).toBe(0);
    expect(result.stage('import')).toMatchObject({ inserted: 0, alreadyPresent: 6 });
    expect(await moved()).toBe(6);
  });

  it('reconciles on its own, and exits 2 when the source moved on', async () => {
    expect((await attempt('reconcile', 'check')).exitCode).toBe(0);
    await owner`update reputation_transactions set reason = 'Changed' where id = ${oxy.id('t2')}`;
    try {
      const result = await attempt('reconcile', 'drift');
      expect(result.exitCode).toBe(2);
      expect(result.stage('reconcile')).toMatchObject({
        ok: false,
        ledger: { mismatchedSample: 1 },
      });
      expect(result.text).not.toContain(oxy.id('t2'));
    } finally {
      await owner`update reputation_transactions set reason = 'Lease fully signed' where id = ${oxy.id('t2')}`;
    }
  });

  it('rolls back by batch, previewing first, without a source', async () => {
    const preview = await attempt('rollback-preview', 'real');
    expect(preview.exitCode).toBe(0);
    expect(preview.stage('rollback-preview')).toMatchObject({ confirmed: false, transactions: 6 });
    expect(await moved()).toBe(6);

    const removed = await attempt('rollback', 'real');
    expect(removed.exitCode).toBe(0);
    expect(removed.stage('rollback')).toMatchObject({ confirmed: true, transactions: 6 });
    expect(await moved()).toBe(0);
  });

  it('reports a failure by its stage and code, never by its message', async () => {
    const dead = postgres('postgres://nobody:nobody@127.0.0.1:1/none', {
      max: 1,
      connect_timeout: 1,
    });
    try {
      const result = await attempt('rehearse', 'dead', {}, dead);
      expect(result.exitCode).toBe(1);
      expect(result.stage('source-check')).toEqual({
        stage: 'source-check',
        failed: true,
        code: expect.stringMatching(/^(ECONNREFUSED|CONNECT_TIMEOUT)$/),
      } as never);
      expect(result.published.at(-1)).toMatchObject({ stage: 'done', outcome: 'failed' });
    } finally {
      await dead.end();
    }
  });
});
