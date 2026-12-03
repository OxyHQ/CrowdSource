import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createTestDatabase, dropTestDatabase } from '@oxy.so/db/testing';
import postgres from 'postgres';

import {
  type Export,
  exportFromSource,
  importExport,
  readExport,
  reconcile,
  rollbackBatch,
} from '../modules/reputation/cutover/cutover';
import { holdEligibility, selectMovable } from '../modules/reputation/cutover/region';
import { oxyTrustSource } from './support/oxyTrustSource';

/**
 * The cutover while the EU/EEA is closed and Oxy has reported SOME people as
 * living outside it: those move, whole and reconciled, and nothing about anybody
 * else is stored. The rest move by running it again later.
 */

const { config } = await import('../config');
const { startDatabase } = await import('./support/tenants');
const { applySettings, clearSettings } = await import('./support/reputation');

const run = randomUUID().replace(/-/g, '').slice(0, 10);
const oxy = oxyTrustSource(run);
const { id } = oxy;
const batch = (name: string) => `cutover-region-${run}-${name}`;
const EVERYBODY = ['alice', 'bob', 'carol', 'candidate', 'staff'];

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
  target = postgres(config.databaseUrl, { max: 3, onnotice: () => {} });
  directory = await mkdtemp(path.join(tmpdir(), 'cutover-region-'));
  await oxy.seed(source);
  await exportFromSource(source, directory);
  exported = await readExport(directory);
}, 60_000);

async function wipe() {
  for (const table of [
    'reputation_vouches',
    'reputation_civic_history',
    'reputation_conduct_effects',
    'reputation_identity_bindings',
    'reputation_transactions',
  ]) {
    await target.unsafe(`delete from ${table} where import_batch like 'cutover-region-${run}%'`);
  }
  await target`delete from reputation_balances where user_id like ${`%${run}`}`;
  await target`delete from reputation_subjects where user_id like ${`%${run}`}`;
}

beforeEach(async () => {
  await clearSettings();
  await wipe();
});

afterAll(async () => {
  await clearSettings();
  await wipe();
  await rm(directory, { recursive: true, force: true });
  await source.end();
  await target.end();
  await dropTestDatabase(sourceUrl);
});

/** What Oxy's identity signal leaves behind for somebody outside the EEA. */
async function reportOutside(...people: string[]) {
  for (const person of people) {
    await target`
      insert into reputation_subjects (user_id, outside_eea) values (${id(person)}, true)
      on conflict (user_id) do update set outside_eea = true`;
  }
}

const importAs = (name: string, dryRun = false) =>
  importExport(target, exported, {
    batch: batch(name),
    dryRun,
    allowUnmappedApplications: true,
  });

/** Every account id any imported or derived row mentions. */
async function stored(): Promise<string> {
  const tables = [
    'reputation_transactions',
    'reputation_balances',
    'reputation_identity_bindings',
    'reputation_conduct_effects',
    'reputation_vouches',
    'reputation_civic_history',
  ];
  let text = '';
  for (const table of tables) {
    const rows = await target.unsafe(
      `select to_jsonb(t)::text as doc from ${table} t where to_jsonb(t)::text like '%${run}%'`,
    );
    text += rows.map((row) => row.doc).join('\n');
  }
  return text;
}

const names = (text: string) => EVERYBODY.filter((person) => text.includes(id(person)));

describe('a mixed batch while the EU/EEA is closed', () => {
  it('moves whole the people who may, and stores nothing naming anybody else', async () => {
    // Staff reviewed bob's rows and is not reported, so bob may move and cannot move whole.
    await reportOutside('alice', 'bob', 'carol');
    const report = await importAs('mixed');
    expect(report.region).toMatchObject({
      peopleMoved: 2,
      heldForRegion: 1,
      rowsMoved: 4,
      rowsLeft: 2,
    });
    expect(report.region.notRegionEligible).toBe(2);
    expect(report.inserted).toBe(4);

    // Alice's own row names bob as its creator: bob may be processed, so it is kept.
    const everything = await stored();
    expect(names(everything)).toEqual(['alice', 'bob', 'carol']);
    const subjects = await target<{ user_id: string }[]>`
      select user_id from reputation_balances where user_id like ${`%${run}`} order by user_id`;
    expect(subjects.map((row) => row.user_id)).toEqual([id('alice'), id('carol')]);

    // The verified flag lands on the row the signal had already made.
    const [alice] = await target`
      select verified, verified_source, outside_eea from reputation_subjects
      where user_id = ${id('alice')}`;
    expect(alice).toEqual({ verified: true, verified_source: 'oxy_import', outside_eea: true });

    const reconciled = await reconcile(target, exported);
    expect(reconciled.ok).toBe(true);
    expect(reconciled.ledger).toMatchObject({ expected: 4, found: 4, digestMatches: true });
    expect(reconciled.region.ledgerDigest).toBe(report.region.ledgerDigest);
  });

  it('is idempotent, and a later run with the EU/EEA open moves exactly the rest', async () => {
    await reportOutside('alice', 'bob', 'carol');
    expect((await importAs('first')).inserted).toBe(4);
    expect(await importAs('repeat')).toMatchObject({ inserted: 0, alreadyPresent: 4 });
    expect(names(await stored())).not.toContain('staff');

    await applySettings();
    const rest = await importAs('opened');
    expect(rest).toMatchObject({ inserted: 2, alreadyPresent: 4 });
    expect(rest.region).toMatchObject({ rowsLeft: 0, notRegionEligible: 0, heldForRegion: 0 });
    expect(rest.region.ledgerDigest).toBe(exported.manifest.canonicalDigest);
    expect((await reconcile(target, exported)).ok).toBe(true);
  });

  it('moves a row naming somebody inside nowhere, whichever field names them', async () => {
    await reportOutside('alice', 'carol');
    // Bob created alice's first row and is not reported: alice is held whole.
    const selection = await selectMovable(target, exported);
    expect(selection.moved.has(id('alice'))).toBe(false);
    expect(selection.moved.has(id('carol'))).toBe(true);
    expect(selection.exported.rows.map((row) => row.user_id)).toEqual([id('carol'), id('carol')]);

    const mentioned = {
      ...exported,
      rows: exported.rows.map((row) =>
        row.id === id('t5')
          ? { ...row, metadata: JSON.stringify({ from: { account: id('bob') } }) }
          : row,
      ),
    };
    expect((await selectMovable(target, mentioned)).moved.has(id('carol'))).toBe(false);
  });

  it('leaves a history record whose payload names somebody outside its userIds', async () => {
    await reportOutside('alice', 'bob', 'carol');
    const withPayload = (about: string) => ({
      ...exported,
      civic: {
        ...exported.civic,
        history: [
          {
            id: id('h1'),
            doc: JSON.stringify({
              kind: 'validation_request',
              userIds: [id('carol')],
              body: { request: { payload: { subjectDid: `did:web:oxy.so:u:${id(about)}` } } },
            }),
          },
        ],
      },
    });
    expect((await selectMovable(target, withPayload('staff'))).exported.civic.history).toEqual([]);
    expect((await selectMovable(target, withPayload('alice'))).exported.civic.history).toHaveLength(
      1,
    );
  });

  it('holds a person whose reason or source id names somebody inside', async () => {
    await reportOutside('alice', 'bob', 'carol');
    for (const field of ['reason', 'source_event_id'] as const) {
      const named = {
        ...exported,
        rows: exported.rows.map((row) =>
          row.id === id('t5') ? { ...row, [field]: `vote:${id('staff')}.` } : row,
        ),
      };
      expect((await selectMovable(target, named)).moved.has(id('carol'))).toBe(false);
    }
  });

  it('keeps a reversal and what it reverses together', async () => {
    await reportOutside('alice', 'bob', 'carol', 'candidate');
    // Only the reversal names somebody inside: the original stays with it.
    const one = {
      ...exported,
      rows: exported.rows.map((row) =>
        row.id === id('t3') ? { ...row, reviewed_by_user_id: null } : row,
      ),
    };
    const selection = await selectMovable(target, one);
    expect(selection.moved.has(id('bob'))).toBe(false);
    expect(selection.exported.rows.some((row) => row.user_id === id('bob'))).toBe(false);
  });

  it('rolls back rather than write about somebody who has moved inside since', async () => {
    await reportOutside('alice', 'bob', 'carol');
    const { exported: part } = await selectMovable(target, exported);
    await target`update reputation_subjects set outside_eea = false where user_id = ${id('bob')}`;
    await expect(target.begin((tx) => holdEligibility(tx, part))).rejects.toThrow(
      'changed while it ran',
    );
  });

  it('rolls back a batch without erasing what the signals said', async () => {
    await reportOutside('alice', 'carol', 'bob');
    await importAs('undo');
    const removed = await rollbackBatch(target, batch('undo'), true);
    expect(removed).toMatchObject({ transactions: 4, subjects: 1 });
    const [alice] = await target`
      select verified, verified_source, import_batch, outside_eea from reputation_subjects
      where user_id = ${id('alice')}`;
    expect(alice).toEqual({
      verified: false,
      verified_source: null,
      import_batch: null,
      outside_eea: true,
    });
    expect(await stored()).toBe('');
    expect((await importAs('again')).inserted).toBe(4);
  });
});
