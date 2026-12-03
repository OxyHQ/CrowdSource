import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { sql } from 'drizzle-orm';
import type { ReputationAward } from '@crowdsource.you/contracts';

import { stubOxySession } from './support/reviewers';

/**
 * Identity signals, linked accounts and the scheduled jobs.
 *
 * Two stubs, both of verification this service does not own: the Oxy session, and
 * which AUTHORITY a presented token resolves to (a first-party caller authenticates
 * with an Oxy workload token, verified by the shared SDK and covered elsewhere).
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));
const actualCredentials = await import('../modules/tenancy/credential.service');
// Taken before the mock: afterwards the module's own binding IS the mock.
const realAuthenticate = actualCredentials.authenticateServiceCredential;
const firstParty = new Map<string, { organizationId: string; applicationId: string }>();
mock.module('../modules/tenancy/credential.service', () => ({
  ...actualCredentials,
  authenticateServiceCredential: async (token: string) => {
    const tenant = firstParty.get(token);
    if (!tenant) return realAuthenticate(token);
    return { credentialId: 'oxy:first-party-test', tenant, authority: 'first_party' as const };
  },
}));

const { createApp } = await import('../app');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { claimReputationJob, finishReputationJob } = await import(
  '../db/postgres/repositories/reputationTrust'
);
const { createTenantContext } = await import('../db/tenantScope');
const { changeReputationSettings } = await import('../modules/reputation/settings.service');
const { awardReputation } = await import('../modules/reputation/reputation.service');
const { runDueReputationJobs, startReputationMaintenance, stopReputationMaintenance } =
  await import('../modules/reputation/maintenance');
const { provisionTenant, startDatabase, stopDatabase } = await import('./support/tenants');
const { applySettings, boundCase, clearSettings, decisionFor, eventId, person, trust } =
  await import('./support/reputation');
type Tenant = Awaited<ReturnType<typeof provisionTenant>>;

const app = createApp();
const NOW = new Date('2027-03-01T12:00:00.000Z');
const EFFECTIVE = new Date('2027-01-02T00:00:00.000Z');

let identity: { tenant: Tenant; token: string };
let product: { tenant: Tenant; token: string };

async function firstPartyService(): Promise<{ tenant: Tenant; token: string }> {
  const tenant = await provisionTenant();
  await trust(tenant);
  const token = `first-party-${randomUUID()}`;
  firstParty.set(token, createTenantContext(tenant.organizationId, tenant.applicationId));
  return { tenant, token };
}

beforeAll(async () => {
  await startDatabase();
  identity = await firstPartyService();
  product = await firstPartyService();
});
beforeEach(async () => {
  await applySettings({ identitySourceApplicationId: identity.tenant.applicationId });
});
afterAll(async () => {
  await clearSettings();
  await stopDatabase();
});

const put = (token: string, userId: string, body: Record<string, unknown>) =>
  request(app)
    .put(`/v1/reputation/subjects/${userId}/identity-signals`)
    .set({ authorization: `Bearer ${token}` })
    .send(body);

const subject = async (userId: string) =>
  (
    (await getPostgresDatabase().execute(
      sql`select no_deductions, outside_eea from reputation_subjects where user_id = ${userId}`,
    )) as unknown as { no_deductions: boolean; outside_eea: boolean }[]
  )[0];

const links = async (userId: string) =>
  (
    (await getPostgresDatabase().execute(
      sql`select linked_user_id from reputation_account_links where user_id = ${userId} order by 1`,
    )) as unknown as { linked_user_id: string }[]
  ).map((row) => row.linked_user_id);

const report = (over: Partial<ReputationAward> & Pick<ReputationAward, 'userId' | 'ruleId'>) =>
  awardReputation(
    {
      tenant: createTenantContext(product.tenant.organizationId, product.tenant.applicationId),
      credentialId: 'oxy:test',
      authority: 'first_party',
    },
    {
      sourceEventId: eventId(),
      evidence: { kind: 'signed_event', reference: eventId() },
      ...over,
    },
    NOW,
  );

describe('identity signals', () => {
  it('are accepted from the designated application only', async () => {
    const userId = person();
    expect((await put(product.token, userId, { outsideEea: true })).status).toBe(403);
    const external = await provisionTenant(['crowdsource:reports:read']);
    expect((await put(external.token, userId, { outsideEea: true })).status).toBe(403);
    expect(await subject(userId)).toBeUndefined();
    expect((await put(identity.token, userId, { outsideEea: true })).status).toBe(204);
    expect(await subject(userId)).toEqual({ no_deductions: false, outside_eea: true });
  });

  it('are accepted from nobody while no application is designated', async () => {
    await applySettings({ identitySourceApplicationId: null });
    expect((await put(identity.token, person(), { underFourteen: true })).status).toBe(403);
  });

  it('are accepted before anything is switched on: they only protect', async () => {
    await applySettings({
      ledgerEnabled: false,
      active: false,
      identitySourceApplicationId: identity.tenant.applicationId,
    });
    const userId = person();
    expect((await put(identity.token, userId, { underFourteen: true })).status).toBe(204);
    expect(await subject(userId)).toMatchObject({ no_deductions: true });
  });

  it('leave what they omit, and replace the whole set of linked accounts', async () => {
    const userId = person();
    const [a, b] = [person(), person()] as [string, string];
    await put(identity.token, userId, { underFourteen: true, outsideEea: true });
    await put(identity.token, userId, { outsideEea: false, linkedUserIds: [a, a, userId] });
    expect(await subject(userId)).toEqual({ no_deductions: true, outside_eea: false });
    expect(await links(userId)).toEqual([a]);
    expect(await links(a)).toEqual([userId]);

    await put(identity.token, userId, { linkedUserIds: [b] });
    expect(await links(userId)).toEqual([b]);
    expect(await links(a)).toEqual([]);
    await put(identity.token, userId, { linkedUserIds: [] });
    expect(await links(userId)).toEqual([]);
  });

  it('refuse anything but the three facts', async () => {
    const userId = person();
    for (const body of [{ dateOfBirth: '2015-01-01' }, { country: 'ES' }, { verified: true }]) {
      expect((await put(identity.token, userId, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await put(identity.token, 'a:b', { outsideEea: true })).status).toBe(404);
  });

  it('means no deduction ever applies to an account reported as under 14', async () => {
    const userId = person();
    await put(identity.token, userId, { underFourteen: true });
    const caseId = await boundCase(product.tenant, userId);
    const decisionId = await decisionFor(product.tenant, caseId);
    await applySettings({
      identitySourceApplicationId: identity.tenant.applicationId,
      nextCatalogEffectiveFrom: EFFECTIVE,
    });
    const { transaction } = await report({
      userId,
      ruleId: 'content_breach_serious',
      caseId,
      decisionId,
      evidence: { kind: 'jury_decision', reference: decisionId },
    });
    expect(transaction.points).toBe(0);
  });
});

describe('linked accounts', () => {
  beforeEach(async () => {
    await applySettings({
      identitySourceApplicationId: identity.tenant.applicationId,
      nextCatalogEffectiveFrom: EFFECTIVE,
    });
  });

  it('make an award between one person’s own accounts a self-claim', async () => {
    const userId = person();
    const other = person();
    await put(identity.token, userId, { linkedUserIds: [other] });
    for (const [subjectId, actorId] of [
      [userId, other],
      [other, userId],
    ] as const) {
      const { transaction } = await report({
        userId: subjectId,
        actorId,
        ruleId: 'agreement_formalized',
      });
      expect(transaction.points).toBe(0);
      expect(transaction.reason).toContain('does not earn points');
    }
  });

  it('are one person to the pair cap, whichever of their accounts is named', async () => {
    const [alice, aliceSecond, aliceThird, bob, bobSecond] = Array.from({ length: 5 }, person) as [
      string,
      string,
      string,
      string,
      string,
    ];
    // Two of alice's accounts are linked only through the first one.
    await put(identity.token, alice, { linkedUserIds: [aliceSecond, aliceThird] });
    await put(identity.token, bob, { linkedUserIds: [bobSecond] });
    const agree = async (userId: string, actorId: string) =>
      (await report({ userId, actorId, ruleId: 'agreement_formalized' })).transaction;

    expect((await agree(aliceSecond, bob)).points).toBeGreaterThan(0);
    for (const [userId, actorId] of [
      [alice, bob],
      [aliceThird, bobSecond],
      [bobSecond, aliceThird],
    ] as const) {
      const again = await agree(userId, actorId);
      expect(again.points).toBe(0);
      expect(again.reason).toContain('last 12 months');
    }
    const between = await agree(aliceSecond, aliceThird);
    expect(between.reason).toContain('does not earn points');
  });

  it('pay a pair once when two of one person’s accounts are reported at once', async () => {
    const [alice, aliceSecond, bob] = [person(), person(), person()] as [string, string, string];
    await put(identity.token, alice, { linkedUserIds: [aliceSecond] });
    const outcomes = await Promise.all(
      [alice, aliceSecond].map((userId) =>
        report({ userId, actorId: bob, ruleId: 'agreement_formalized' }),
      ),
    );
    expect(outcomes.filter(({ transaction }) => transaction.points > 0)).toHaveLength(1);
  });

  it('do not count as independent attendees of the organizer’s event', async () => {
    const organizer = person();
    const event = eventId();
    const attendees = Array.from({ length: 5 }, person);
    for (const attendee of attendees) {
      await getPostgresDatabase().execute(sql`
        insert into reputation_subjects (user_id, verified, verified_source)
        values (${attendee}, true, 'ledger')`);
      await report({
        userId: attendee,
        actorId: organizer,
        ruleId: 'event_attended',
        targetEntityId: event,
        targetEntityType: 'event',
      });
    }
    await put(identity.token, organizer, { linkedUserIds: [attendees[0] as string] });
    const { transaction } = await report({
      userId: organizer,
      ruleId: 'event_organized',
      targetEntityId: event,
      targetEntityType: 'event',
    });
    expect(transaction.points).toBe(0);
  });
});

describe('the scheduled jobs', () => {
  const reset = () => getPostgresDatabase().execute(sql`delete from reputation_job_runs`);

  it('do nothing while scoring is not active', async () => {
    await reset();
    await clearSettings();
    expect(await runDueReputationJobs(NOW)).toEqual([]);
    await applySettings({ active: false });
    expect(await runDueReputationJobs(NOW)).toEqual([]);
  });

  it('run once per period: the sweep daily, the weights monthly', async () => {
    await reset();
    const day = 86_400_000;
    expect(await runDueReputationJobs(NOW)).toEqual(['source_weights', 'reciprocity_sweep']);
    expect(await runDueReputationJobs(new Date(NOW.getTime() + 3_600_000))).toEqual([]);
    expect(await runDueReputationJobs(new Date(NOW.getTime() + day))).toEqual([
      'reciprocity_sweep',
    ]);
    expect(await runDueReputationJobs(new Date(NOW.getTime() + 30 * day))).toEqual([
      'source_weights',
      'reciprocity_sweep',
    ]);
  });

  it('hold a job so two tasks never run it at once, until the lease lapses', async () => {
    await reset();
    const db = getPostgresDatabase();
    const claim = (at: Date) => claimReputationJob(db, 'reciprocity_sweep', at, 1_000, 60_000);
    expect(await claim(NOW)).toBe(true);
    expect(await claim(new Date(NOW.getTime() + 30_000))).toBe(false);
    // A task that died mid-run: its lease lapses and another takes the job.
    expect(await claim(new Date(NOW.getTime() + 61_000))).toBe(true);
    await finishReputationJob(db, 'reciprocity_sweep', new Date(NOW.getTime() + 61_000));
    expect(await claim(new Date(NOW.getTime() + 61_500))).toBe(false);
  });

  it('are started once and stopped with the server', async () => {
    await reset();
    await applySettings();
    startReputationMaintenance(5);
    startReputationMaintenance(5);
    const deadline = Date.now() + 5_000;
    let ran = 0;
    while (ran < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      ran = (
        (await getPostgresDatabase().execute(
          sql`select count(*)::int as n from reputation_job_runs where last_run_at is not null`,
        )) as unknown as { n: number }[]
      )[0]?.n as number;
    }
    stopReputationMaintenance();
    stopReputationMaintenance();
    expect(ran).toBe(2);
  });
});

describe('naming the identity source', () => {
  it('refuses an application that does not exist', async () => {
    await expect(
      changeReputationSettings(
        getPostgresDatabase(),
        { identitySourceApplicationId: `app_${'0'.repeat(32)}` },
        { oxyUserId: 'staff_test', roles: ['security'] },
      ),
    ).rejects.toThrow('names no application');
    await changeReputationSettings(
      getPostgresDatabase(),
      { identitySourceApplicationId: product.tenant.applicationId },
      { oxyUserId: 'staff_test', roles: ['security'] },
    );
  });
});
