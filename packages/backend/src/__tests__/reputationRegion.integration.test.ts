import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { sql } from 'drizzle-orm';
import { sqlStateOf } from '@oxy.so/db';
import type { ReputationAward } from '@crowdsource.you/contracts';

import { stubOxySession } from './support/reviewers';

/**
 * The region gate: while the EU/EEA is closed, a person not known to live outside it
 * is refused on every path and nothing is stored about them.
 *
 * "Closed" is the default. The other reputation suites run with the EU/EEA open, so
 * this is the one that proves the shipped state. Stubbed, as elsewhere: session
 * verification, and which AUTHORITY a presented token resolves to.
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
const { insertTransaction, actorEdgesSince, liveGainsOfSource, attendeesOf } = await import(
  '../db/postgres/repositories/reputation'
);
const { reviewCountsBySource } = await import('../db/postgres/repositories/reputationTrust');
const { createTenantContext } = await import('../db/tenantScope');
const { findCaseById } = await import('../db/postgres/repositories/scoped/cases');
const { markInsideEea } = await import('../db/postgres/repositories/reputationRegion');
const { requireRegionEligible, requireRegionEligibleForWrite } = await import(
  '../modules/reputation/region'
);
const { withTenant } = await import('../db/postgres/withTenant');
const { withTransaction } = await import('../db/transaction');
const { consentsOf, grantConsent } = await import('../modules/reputation/consent.service');
const { conductOf, registerSessionBinding } = await import(
  '../modules/reputation/conduct/effects.service'
);
const { planVouchCascade } = await import('../modules/reputation/civic/vouchCascade');
const { awardReputation, getBalance, getInfluence, listTransactions, reverseTransaction } =
  await import('../modules/reputation/reputation.service');
const { changeReputationSettings } = await import('../modules/reputation/settings.service');
const { accountsOfPerson } = await import('../modules/reputation/person');
const { provisionTenant, startDatabase, stopDatabase } = await import('./support/tenants');
const {
  applySettings,
  boundCase,
  clearSettings,
  decisionFor,
  eventId,
  person,
  provisionWithTerms,
  trust,
} = await import('./support/reputation');
type Tenant = Awaited<ReturnType<typeof provisionTenant>>;

const app = createApp();
const REFUSED = { code: 'forbidden', details: { reason: 'region_not_eligible' } };

let identity: { tenant: Tenant; token: string };
let product: { tenant: Tenant; token: string };

async function firstPartyService(): Promise<{ tenant: Tenant; token: string }> {
  const tenant = await provisionTenant();
  await trust(tenant);
  const token = `first-party-${randomUUID()}`;
  firstParty.set(token, createTenantContext(tenant.organizationId, tenant.applicationId));
  return { tenant, token };
}

/** Scoring on for non-EEA people: the state `docs/reputation/activation.md` step (a) leaves. */
const closed = () =>
  applySettings({
    euEeaEnabled: false,
    art27RepresentativeAppointedAt: null,
    dpiaClosedAt: null,
    identitySourceApplicationId: identity.tenant.applicationId,
  });
const open = () => applySettings({ identitySourceApplicationId: identity.tenant.applicationId });

beforeAll(async () => {
  await startDatabase();
  identity = await firstPartyService();
  product = await firstPartyService();
});
beforeEach(closed);
afterAll(async () => {
  await clearSettings();
  await stopDatabase();
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const signal = (userId: string, body: Record<string, unknown>) =>
  request(app)
    .put(`/v1/reputation/subjects/${userId}/identity-signals`)
    .set(bearer(identity.token))
    .send(body);

/** A person Oxy reports as living outside the EEA: the only kind a closed region admits. */
async function outsider(): Promise<string> {
  const userId = person();
  expect((await signal(userId, { outsideEea: true })).status).toBe(204);
  return userId;
}
async function resident(): Promise<string> {
  const userId = person();
  expect((await signal(userId, { outsideEea: false })).status).toBe(204);
  return userId;
}

const award = (userId: string, over: Record<string, unknown> = {}) => ({
  userId,
  ruleId: 'lease_signed',
  sourceEventId: eventId(),
  evidence: { kind: 'signed_event' as const, reference: 'post_1' },
  ...over,
});
const post = (userId: string, over: Record<string, unknown> = {}) =>
  request(app).post('/v1/reputation/awards').set(bearer(product.token)).send(award(userId, over));

const reporter = () => ({
  tenant: createTenantContext(product.tenant.organizationId, product.tenant.applicationId),
  credentialId: 'oxy:test',
  authority: 'first_party' as const,
});
const report = (userId: string, over: Partial<ReputationAward> = {}) =>
  awardReputation(reporter(), { ...award(userId), ...over });

const rows = async <T>(query: ReturnType<typeof sql>) =>
  (await getPostgresDatabase().execute(query)) as unknown as T[];

/** Every row of every table that could say anything about this person. */
async function storedAbout(userId: string): Promise<number> {
  const [row] = await rows<{ total: number }>(sql`
    select (
      (select count(*) from reputation_transactions
        where user_id = ${userId} or created_by_user_id = ${userId} or target_entity_id = ${userId})
      + (select count(*) from reputation_balances where user_id = ${userId})
      + (select count(*) from reputation_subjects where user_id = ${userId})
      + (select count(*) from reputation_consents where user_id = ${userId})
      + (select count(*) from reputation_identity_bindings where user_id = ${userId})
      + (select count(*) from reputation_conduct_effects where user_id = ${userId})
      + (select count(*) from reputation_account_links
          where user_id = ${userId} or linked_user_id = ${userId})
      + (select count(*) from reputation_vouches
          where voucher_user_id = ${userId} or subject_user_id = ${userId})
      + (select count(*) from reputation_flags where subject_user_id = ${userId})
    )::int as total`);
  return row?.total ?? -1;
}

const refusal = (response: request.Response) => {
  expect(response.status, JSON.stringify(response.body)).toBe(403);
  expect(response.body.error).toMatchObject(REFUSED);
};

describe.each([
  ['a person of unresolved region', async () => person()],
  ['a person in the EEA', resident],
] as const)('%s, while the EU/EEA is closed', (_name, make) => {
  it('is refused on every HTTP path, and nothing is stored about them', async () => {
    const userId = await make();
    const other = await outsider();
    const as = (path: string, method: 'get' | 'put' = 'get') =>
      request(app)[method](path).set('x-test-oxy-user', userId);

    refusal(await post(userId));
    // Named as somebody else's actor or target, they are refused just the same.
    refusal(await post(other, { ruleId: 'endorsement_received', actorId: userId }));
    refusal(await post(other, { targetEntityId: userId, targetEntityType: 'user' }));
    refusal(
      await request(app)
        .get(`/v1/reputation/subjects/${userId}/balance`)
        .set(bearer(product.token)),
    );
    for (const path of ['', '/transactions', '/influence', '/conduct', '/consents']) {
      refusal(await as(`/v1/me/reputation${path}`));
    }
    refusal(
      await as(`/v1/me/reputation/consents/${product.tenant.applicationId}`, 'put').send({
        purposes: ['marketplace_trust'],
      }),
    );
    refusal(await as(`/v1/me/reputation/bindings/${product.tenant.applicationId}`, 'put'));
    for (const [voucherUserId, subjectUserId] of [
      [userId, other],
      [other, userId],
    ]) {
      refusal(
        await request(app)
          .put(`/v1/reputation/vouches/vouch_${randomUUID().replace(/-/g, '')}`)
          .set(bearer(identity.token))
          .send({
            voucherUserId,
            subjectUserId,
            stake: 10,
            status: 'active',
            vouchedAt: '2026-01-01T00:00:00.000Z',
          }),
      );
    }
    // A signal that does not say where they live is not kept either.
    refusal(await signal(userId, { underFourteen: true }));
    // A link to them from somebody else is dropped.
    expect((await signal(other, { linkedUserIds: [userId] })).status).toBe(204);
    // Withdrawing only ever stops processing, so it is answered on its merits.
    expect(
      (
        await request(app)
          .delete(`/v1/me/reputation/consents/${product.tenant.applicationId}`)
          .set('x-test-oxy-user', userId)
      ).status,
    ).toBe(404);

    expect(await storedAbout(userId)).toBe(0);
  });

  it('is refused below the routes too, so no other caller gets round it', async () => {
    const userId = await make();
    const tenant = await provisionWithTerms(['crowdsource:reputation:read']);
    const attempts: (() => Promise<unknown>)[] = [
      () => report(userId),
      () => getBalance(userId),
      () => getInfluence(userId, 'default'),
      () => listTransactions(userId, 10, 0),
      () => conductOf(userId, 10),
      () => consentsOf(userId),
      () => grantConsent(userId, tenant.applicationId, ['marketplace_trust']),
      () => registerSessionBinding(userId, tenant.applicationId),
      () =>
        withTransaction((tx) =>
          insertTransaction(tx, {
            id: `rtx_${randomUUID().replace(/-/g, '')}`,
            userId,
            points: 1,
            ruleId: 'lease_signed',
            rulesVersion: 4,
            category: 'trust',
            status: 'active',
            reason: 'Written round the service.',
            evidenceKind: 'signed_event',
            evidenceReference: 'x',
          }),
        ),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toMatchObject(REFUSED);
    expect(await storedAbout(userId)).toBe(0);
  });
});

describe('a person outside the EEA, while the EU/EEA is closed', () => {
  it('is scored: awarded, read, bound and linked', async () => {
    const userId = await outsider();
    const second = await outsider();
    expect((await post(userId)).status).toBe(201);
    expect(
      (
        await request(app)
          .get(`/v1/reputation/subjects/${userId}/balance`)
          .set(bearer(product.token))
      ).status,
    ).toBe(200);
    expect(
      (await request(app).get('/v1/me/reputation').set('x-test-oxy-user', userId)).status,
    ).toBe(200);
    expect((await signal(userId, { linkedUserIds: [second] })).status).toBe(204);
    await registerSessionBinding(userId, product.tenant.applicationId);
    expect(await storedAbout(userId)).toBeGreaterThan(0);
  });
});

describe('a person’s linked accounts, while the EU/EEA is closed', () => {
  it('are followed no further than an account the gate refuses', async () => {
    const [first, bridge, last] = [await outsider(), await outsider(), await outsider()];
    expect((await signal(bridge, { linkedUserIds: [first, last] })).status).toBe(204);
    const accounts = async () => (await accountsOfPerson(getPostgresDatabase(), first)).sort();
    expect(await accounts()).toEqual([first, bridge, last].sort());

    // Only the residency moves, so the links are still stored: the walk itself must stop.
    await getPostgresDatabase().execute(
      sql`update reputation_subjects set outside_eea = false where user_id = ${bridge}`,
    );
    expect(await accounts()).toEqual([first]);
  });
});

describe('the switch and a change of residency', () => {
  it('take effect on the very next request, with the same process', async () => {
    const userId = person();
    const body = award(userId);
    const send = () =>
      request(app).post('/v1/reputation/awards').set(bearer(product.token)).send(body);
    const staff = { oxyUserId: `oxy_staff_${randomUUID()}`, roles: ['security'] };
    const db = getPostgresDatabase();

    refusal(await send());
    // The EU/EEA cannot be opened without its two gates, whoever asks.
    await expect(changeReputationSettings(db, { euEeaEnabled: true }, staff)).rejects.toThrow(
      'art27RepresentativeAppointedAt, dpiaClosedAt',
    );
    await expect(
      (async () => {
        await db.execute(sql`update reputation_settings set eu_eea_enabled = true`);
      })(),
    ).rejects.toThrow();

    await changeReputationSettings(
      db,
      {
        euEeaEnabled: true,
        art27RepresentativeAppointedAt: new Date('2027-01-01T00:00:00.000Z'),
        dpiaClosedAt: new Date('2027-01-01T00:00:00.000Z'),
      },
      staff,
    );
    expect((await send()).status).toBe(201);

    await changeReputationSettings(db, { euEeaEnabled: false }, staff);
    // Even a retry of what was already recorded is refused: it would read their row.
    refusal(await send());
    await expect(getBalance(userId)).rejects.toMatchObject(REFUSED);
  });

  it('stops processing a person who moves in, and keeps what was recorded unread', async () => {
    const userId = await outsider();
    const friend = await outsider();
    await signal(userId, { linkedUserIds: [friend] });
    const { transaction } = await report(userId);
    const total = (await getBalance(userId)).total;

    expect((await signal(userId, { outsideEea: false })).status).toBe(204);
    await expect(getBalance(userId)).rejects.toMatchObject(REFUSED);
    await expect(listTransactions(userId, 10, 0)).rejects.toMatchObject(REFUSED);
    await expect(
      reverseTransaction(transaction.id, {
        reviewedByUserId: null,
        reason: 'x',
        basis: 'tenant_fraud',
      }),
    ).rejects.toMatchObject(REFUSED);
    const [links] = await rows<{ total: number }>(
      sql`select count(*)::int as total from reputation_account_links where ${userId} in (user_id, linked_user_id)`,
    );
    expect(links?.total).toBe(0);

    expect((await signal(userId, { outsideEea: true })).status).toBe(204);
    expect((await getBalance(userId)).total).toBe(total);
  });

  it('holds a person’s residency still while a write that checked it is open', async () => {
    const userId = await outsider();
    // A move arriving between the check and the write has to wait for the write.
    const move = () =>
      withTransaction(async (other) => {
        await other.execute(sql`set local lock_timeout = '200ms'`);
        await markInsideEea(other, userId);
      });
    const reason = async (operation: Promise<unknown>) =>
      operation.then(
        () => 'committed',
        (error: unknown) => sqlStateOf(error),
      );

    await withTransaction(async (tx) => {
      await requireRegionEligibleForWrite(tx, userId);
      expect(await reason(move())).toBe('55P03');
    });
    // A read takes no lock, so it never holds a move back.
    await withTransaction(async (tx) => {
      await requireRegionEligible(tx, userId);
      expect(await reason(move())).toBe('committed');
    });
  });

  it('reverses an eligible person’s row without naming a target who has since moved in', async () => {
    const [userId, about] = [await outsider(), await outsider()];
    const { transaction } = await report(userId, {
      targetEntityId: about,
      targetEntityType: 'user',
    });
    await signal(about, { outsideEea: false });

    const { reversal } = await reverseTransaction(transaction.id, {
      reviewedByUserId: null,
      reason: 'x',
      basis: 'tenant_fraud',
    });
    expect(reversal).toMatchObject({ targetEntityId: null, targetEntityType: null });
  });

  it('leaves another person’s earlier effect alone when a later decision replaces it', async () => {
    const [first, second] = [await outsider(), await outsider()];
    const caseId = await boundCase(product.tenant, first);
    const decisionId = await decisionFor(product.tenant, caseId);
    const deducted = await report(first, {
      ruleId: 'lease_default',
      caseId,
      decisionId,
      evidence: { kind: 'jury_decision', reference: decisionId },
    });
    expect(deducted.transaction.points).toBeLessThan(0);
    await signal(first, { outsideEea: false });

    // Make that effect an earlier revision of the incident the next deduction decides.
    const otherCase = await boundCase(product.tenant, second);
    const found = await withTenant(
      getPostgresDatabase(),
      createTenantContext(product.tenant.organizationId, product.tenant.applicationId),
      (tx) => findCaseById(tx, otherCase),
    );
    await rows(sql`
      update reputation_conduct_effects
      set decision_revision = 0, incident_id = ${found?.incidentId ?? otherCase}
      where user_id = ${first}`);
    const later = await decisionFor(product.tenant, otherCase);
    expect(
      (
        await report(second, {
          ruleId: 'lease_default',
          caseId: otherCase,
          decisionId: later,
          evidence: { kind: 'jury_decision', reference: later },
        })
      ).created,
    ).toBe(true);
    const [row] = await rows<{ status: string }>(
      sql`select status from reputation_transactions where id = ${deducted.transaction.id}`,
    );
    expect(row?.status).toBe('active');
  });

  it('keeps people who moved in out of every query that reads across people', async () => {
    const [stays, moves] = [await outsider(), await outsider()];
    const eventTarget = `event_${randomUUID().replace(/-/g, '')}`;
    const attended = { targetEntityId: eventTarget, targetEntityType: 'event' as const };
    await report(stays, { ruleId: 'endorsement_received', actorId: moves, ...attended });
    await report(moves, { ruleId: 'endorsement_received', actorId: stays, ...attended });
    await signal(moves, { outsideEea: false });

    const db = getPostgresDatabase();
    const since = new Date('2020-01-01T00:00:00.000Z');
    const edges = await actorEdgesSince(db, since, 4);
    expect(edges.filter((edge) => [edge.userId, edge.actorId].includes(moves))).toEqual([]);
    const gains = await liveGainsOfSource(db, product.tenant.organizationId);
    const [moved] = await rows<{ id: string }>(
      sql`select id from reputation_transactions where user_id = ${moves}`,
    );
    expect(gains.map((gain) => gain.id)).not.toContain(moved?.id);
    expect(await attendeesOf(db, 'endorsement_received', eventTarget, stays)).toEqual([]);
    const reviewed = async () =>
      (await reviewCountsBySource(db)).find(
        (counts) =>
          counts.sourceGroupId === product.tenant.organizationId && counts.context === 'content',
      );
    // Priced by v4, so filed under no category: give the row one for the weight count.
    await rows(sql`
      update reputation_transactions set status = 'reversed', source_context = 'content'
      where user_id = ${moves}`);
    await rows(
      sql`update reputation_transactions set source_context = 'content' where user_id = ${stays}`,
    );
    const closedCount = (await reviewed())?.reviewed ?? 0;
    await open();
    expect((await reviewed())?.reviewed).toBe(closedCount + 1);
  });

  it('never walks a vouch cascade through somebody in a closed region', async () => {
    const [fake, voucher, mover, beyond] = [
      await outsider(),
      await outsider(),
      await outsider(),
      await outsider(),
    ];
    for (const [voucherUserId, subjectUserId] of [
      [voucher, fake],
      [mover, fake],
      [beyond, mover],
    ]) {
      expect(
        (
          await request(app)
            .put(`/v1/reputation/vouches/vouch_${randomUUID().replace(/-/g, '')}`)
            .set(bearer(identity.token))
            .send({
              voucherUserId,
              subjectUserId,
              stake: 20,
              status: 'active',
              vouchedAt: '2026-01-01T00:00:00.000Z',
            })
        ).status,
      ).toBe(204);
    }
    await signal(mover, { outsideEea: false });
    const plan = await planVouchCascade(getPostgresDatabase(), fake, new Date());
    expect(plan.penalties.map((penalty) => penalty.userId)).toEqual([voucher]);
    expect(plan.vouchIds).toHaveLength(1);
  });
});
