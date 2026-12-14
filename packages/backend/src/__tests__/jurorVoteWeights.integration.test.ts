import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';

import { getPostgresDatabase } from '../db/postgres/database';
import { insertTransaction } from '../db/postgres/repositories/ethos';
import { ethosSubjects } from '../db/postgres/schema/ethos';
import { withTransaction } from '../db/transaction';
import { jurorVoteWeights } from '../modules/consensus/jurorVoteWeights';
import { VOTE_WEIGHT_CAP, voteWeightOf } from '../modules/consensus/voteWeight';
import { applySettings, clearSettings, person } from './support/ethos';
import { startDatabase, stopDatabase } from './support/tenants';

/**
 * A juror's vote weight is read from the ledger only while scoring is on, and only
 * for a person the region gate opens. Everything else weighs exactly 1.0.
 *
 * This is the suite that proves "inert while scoring is off" against the real
 * database: ledger rows of 600 points are present in every case, and the weight
 * is still 1.0 unless `ethos_settings.active` says otherwise.
 */

/** Points moved from Oxy as they are: exempt from the 50-point cap and the decision rule. */
async function ledger(userId: string, points: number): Promise<void> {
  await withTransaction((tx) =>
    insertTransaction(tx, {
      id: `rtx_${randomUUID().replace(/-/g, '')}`,
      userId,
      points,
      ruleId: 'lease_signed',
      rulesVersion: 4,
      category: 'trust',
      status: 'active',
      reason: 'Seeded for the vote weight.',
      origin: 'oxy_import',
      importBatch: 'batch_vote_weight',
    }),
  );
}

async function personWith(points: number): Promise<string> {
  const userId = person();
  if (points !== 0) await ledger(userId, points);
  return userId;
}

beforeAll(startDatabase);
beforeEach(applySettings);
afterAll(async () => {
  await clearSettings();
  await stopDatabase();
});

describe('while scoring is off', () => {
  it('weighs every juror 1.0 when there is no settings row at all', async () => {
    const [rich, poor, nobody] = [await personWith(600), await personWith(-30), person()];
    await clearSettings();

    const weights = await jurorVoteWeights([rich, poor, nobody]);

    expect([...weights.values()]).toEqual([1, 1, 1]);
  });

  it('weighs every juror 1.0 when the ledger is on but scoring is not', async () => {
    const rich = await personWith(600);
    await applySettings({ active: false });

    expect((await jurorVoteWeights([rich])).get(rich)).toBe(1);
  });

  it('reads nothing at all: a handle that can only answer the settings read is enough', async () => {
    // A stub whose only supported query is the settings read, returning no row.
    // Any further read (a region, a balance) would throw on the missing method.
    const settingsOnly = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    } as unknown as Parameters<typeof jurorVoteWeights>[1];

    const weights = await jurorVoteWeights(['oxy_a', 'oxy_b'], settingsOnly);

    expect([...weights.values()]).toEqual([1, 1]);
  });

  it('answers for nobody without touching the database', async () => {
    const touched = new Proxy(
      {},
      {
        get() {
          throw new Error('the database was touched');
        },
      },
    ) as unknown as Parameters<typeof jurorVoteWeights>[1];

    expect((await jurorVoteWeights([], touched)).size).toBe(0);
  });
});

describe('while scoring is on', () => {
  it('weighs a juror by their true signed balance: 1.0 at 0, rising, capped', async () => {
    const [newcomer, trusted, high, capped, negative] = [
      await personWith(0),
      await personWith(100),
      await personWith(300),
      await personWith(5_000),
      await personWith(-40),
    ];

    const weights = await jurorVoteWeights([newcomer, trusted, high, capped, negative]);

    expect(weights.get(newcomer)).toBe(1);
    expect(weights.get(trusted)).toBe(voteWeightOf(100));
    expect(weights.get(high)).toBe(voteWeightOf(300));
    expect(weights.get(capped)).toBe(VOTE_WEIGHT_CAP);
    expect(weights.get(trusted)).toBeGreaterThan(1);
    expect(weights.get(high)).toBeGreaterThan(weights.get(trusted) ?? 0);
    // A balance below zero is not punished a second time inside the tally.
    expect(weights.get(negative)).toBe(1);
  });

  it('answers for every juror asked, once each', async () => {
    const juror = await personWith(100);
    const weights = await jurorVoteWeights([juror, juror]);
    expect(weights.size).toBe(1);
  });
});

describe('the region gate, with the EU/EEA closed', () => {
  it('reads a person known to live outside it and weighs a person who is not known as 1.0', async () => {
    // Both are seeded while the region is open, then it is closed.
    const outside = await personWith(300);
    const unknown = await personWith(300);
    await getPostgresDatabase()
      .insert(ethosSubjects)
      .values({ userId: outside, outsideEea: true })
      .onConflictDoUpdate({ target: ethosSubjects.userId, set: { outsideEea: true } });
    await applySettings({
      euEeaEnabled: false,
      art27RepresentativeAppointedAt: null,
      dpiaClosedAt: null,
    });

    const weights = await jurorVoteWeights([outside, unknown]);

    expect(weights.get(outside)).toBe(voteWeightOf(300));
    // Unresolved residency counts as inside: their Ethos is not even read.
    expect(weights.get(unknown)).toBe(1);
  });
});
