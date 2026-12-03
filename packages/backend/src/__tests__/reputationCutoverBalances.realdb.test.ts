import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createTestDatabase, dropTestDatabase } from '@oxy.so/db/testing';
import postgres from 'postgres';

import {
  type Export,
  exportFromSource,
  importExport,
  readExport,
  reconcile,
} from '../modules/reputation/cutover/cutover';
import { opaque } from '../modules/reputation/cutover/rows';
import { oxyTrustSource } from './support/oxyTrustSource';

/**
 * Oxy stores a balance for accounts its ledger never named (in production, nearly
 * all of them). The import writes none for those, and reconcile has to know that
 * a missing zero is not a loss while a missing figure still is.
 */

const { config } = await import('../config');
const { startDatabase } = await import('./support/tenants');
const { applySettings, clearSettings } = await import('./support/reputation');

const run = randomUUID().replace(/-/g, '').slice(0, 10);
const oxy = oxyTrustSource(run);
const BATCH = `cutover-balances-${run}`;

let sourceUrl = '';
let source: postgres.Sql;
let target: postgres.Sql;
let directory = '';
let exported: Export;

beforeAll(async () => {
  await startDatabase();
  sourceUrl = await createTestDatabase({
    adminUrl: process.env.CROWDSOURCE_BACKEND_TEST_POSTGRES_URL as string,
    migrate: async (url) => {
      const admin = postgres(url, { max: 1 });
      try {
        await admin.unsafe(oxy.ddl);
      } finally {
        await admin.end();
      }
    },
  });
  source = postgres(sourceUrl, { max: 1, onnotice: () => {} });
  target = postgres(config.databaseUrl, { max: 2, onnotice: () => {} });
  directory = await mkdtemp(path.join(tmpdir(), 'cutover-balances-'));
  await oxy.seed(source);
  await source`
    insert into reputation_balances values
      (${oxy.id('idle')}, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'new', 0)`;
  // About the balances, not the region gate: with the EU/EEA open, in the test database.
  await applySettings();
  await exportFromSource(source, directory);
  exported = await readExport(directory);
  await importExport(target, exported, {
    batch: BATCH,
    dryRun: false,
    allowUnmappedApplications: true,
  });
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
    await target.unsafe(`delete from ${table} where import_batch = '${BATCH}'`);
  }
  await source.end();
  await target.end();
  await dropTestDatabase(sourceUrl);
});

describe('a balance for somebody with no ledger row', () => {
  it('reconciles when it is zero, and nothing was written for them', async () => {
    const report = await reconcile(target, exported);
    expect(report.target).toEqual({ compared: exported.balances.length, mismatches: [] });
    expect(report.ok).toBe(true);
    const rows = await target`
      select user_id from reputation_balances where user_id = ${oxy.id('idle')}`;
    expect(rows).toHaveLength(0);
  });

  it('still fails when Oxy holds a figure that no row accounts for', async () => {
    const report = await reconcile(target, {
      ...exported,
      balances: exported.balances.map((row) =>
        row.user_id === oxy.id('idle') ? { ...row, total: '5', positive: '5' } : row,
      ),
    });
    expect(report.ok).toBe(false);
    expect(report.target.mismatches).toEqual([opaque(oxy.id('idle'))]);
  });

  it('still fails when somebody the import moved rows for has no balance here', async () => {
    const [moved] = exported.rows;
    if (!moved) throw new Error('The fixture has no rows.');
    await target`delete from reputation_balances where user_id = ${moved.user_id}`;
    const report = await reconcile(target, exported);
    expect(report.ok).toBe(false);
    expect(report.target.mismatches).toEqual([opaque(moved.user_id)]);
  });
});
