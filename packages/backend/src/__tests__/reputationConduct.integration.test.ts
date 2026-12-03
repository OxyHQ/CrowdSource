import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import { sql } from 'drizzle-orm';
import type { ReputationAward } from '@crowdsource.you/contracts';

import { stubOxySession } from './support/reviewers';

/**
 * The conduct axis over the real ledger: a strike beside a deduction, one
 * consequence per incident, standing from active risk, lapse, reversal, and the
 * identity binding a deduction needs. Only session verification is stubbed.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

const { createApp } = await import('../app');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { createTenantContext } = await import('../db/tenantScope');
const { withTransaction } = await import('../db/transaction');
const { ApiError } = await import('../http/apiError');
const { awardReputation, eraseReputation, getBalance, restoreDeduction } = await import(
  '../modules/reputation/reputation.service'
);
const { conductOf } = await import('../modules/reputation/conduct/effects.service');
const { primaryFinding, effectTypeOf } = await import(
  '../modules/reputation/conduct/effects.service'
);
const { provisionTenant, startDatabase } = await import('./support/tenants');
const { applySettings, bind, boundCase, clearSettings, decisionFor, eventId, person, trust } =
  await import('./support/reputation');

type Tenant = Awaited<ReturnType<typeof provisionTenant>>;

const app = createApp();
const DAY = 86_400_000;

beforeAll(async () => {
  await startDatabase();
  await applySettings();
});
afterAll(clearSettings);

async function trustedTenant(): Promise<Tenant> {
  const tenant = await provisionTenant();
  await trust(tenant);
  return tenant;
}

const reporterOf = (tenant: Tenant) => ({
  tenant: createTenantContext(tenant.organizationId, tenant.applicationId),
  credentialId: `oxy:cred_${randomUUID()}`,
  authority: 'first_party' as const,
});

const finding = (code: string, severity: string, scope = 'oxy_network') => ({
  code,
  severity,
  scope,
  attribution: 'author',
});

const award = (userId: string, over: Partial<ReputationAward> = {}): ReputationAward => ({
  userId,
  ruleId: 'lease_default',
  sourceEventId: eventId(),
  evidence: { kind: 'signed_event', reference: `ev_${randomUUID().replace(/-/g, '')}` },
  ...over,
});

async function decided(tenant: Tenant, userId: string, findings: unknown[]) {
  const caseId = await boundCase(tenant, userId);
  return { caseId, decisionId: await decisionFor(tenant, caseId, { findings }) };
}

async function refusal(promise: Promise<unknown>): Promise<InstanceType<typeof ApiError>> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

const HIGH = [finding('harassment.targeted_abuse', 'high')];

describe('a deduction on the conduct axis', () => {
  it('leaves a strike whose risk sets the standing, and points stay the catalog’s', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const outcome = await awardReputation(
      reporterOf(tenant),
      award(userId, await decided(tenant, userId, HIGH)),
    );
    expect(outcome.transaction.points).toBe(-12);

    const conduct = await conductOf(userId, 10);
    expect(conduct).toMatchObject({ standing: 'limited', activeRisk: 8, activeStrikes: 1 });
    expect(conduct.effects[0]).toMatchObject({
      type: 'conduct_penalty',
      status: 'applied',
      strike: 'active',
      points: -12,
      activeRisk: 8,
      policyVersion: 'oxy.2026.1',
    });
    const balance = await getBalance(userId);
    expect(balance.conductStanding).toBe('limited');
    expect(balance.nextExpiryAt).not.toBeNull();
  });

  it('multiplies risk, never points, for a repeat and for further findings', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await awardReputation(reporterOf(tenant), award(userId, await decided(tenant, userId, HIGH)));
    const second = await awardReputation(
      reporterOf(tenant),
      award(
        userId,
        await decided(tenant, userId, [
          finding('harassment.insult', 'medium'),
          finding('harassment.doxxing', 'high'),
        ]),
      ),
    );
    expect(second.transaction.points).toBe(-12);
    const conduct = await conductOf(userId, 10);
    // 8 (first) + round(8 x 1.5 repetition x 1.25 for the second finding).
    expect(conduct.activeRisk).toBe(23);
    expect(conduct.standing).toBe('restricted');
    expect((await getBalance(userId)).trustTier).toBe('restricted');
  });

  it('leaves no strike for a finding that stays inside the application', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await awardReputation(
      reporterOf(tenant),
      award(
        userId,
        await decided(tenant, userId, [
          finding('harassment.targeted_abuse', 'low', 'application_local'),
        ]),
      ),
    );
    const conduct = await conductOf(userId, 10);
    expect(conduct).toMatchObject({ standing: 'good', activeRisk: 0, activeStrikes: 0 });
    expect(conduct.effects[0]).toMatchObject({ strike: null, activeRisk: 0 });
  });

  it('is one per incident, whatever rule or retry names it', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const first = await decided(tenant, userId, HIGH);
    await awardReputation(reporterOf(tenant), award(userId, first));
    // The same decision under another rule: only the incident index can refuse it.
    const again = await refusal(
      awardReputation(reporterOf(tenant), award(userId, { ...first, ruleId: 'vouch_slashed' })),
    );
    expect(again.code).toBe('conflict');
    expect(again.message).toContain('incident');
    expect((await conductOf(userId, 10)).effects).toHaveLength(1);
  });

  it('is undone with the ledger row: strike, risk and standing', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const report = award(userId, await decided(tenant, userId, HIGH));
    await awardReputation(reporterOf(tenant), report);
    await restoreDeduction(reporterOf(tenant), {
      sourceEventId: report.sourceEventId,
      reason: 'appeal_upheld',
    });
    const conduct = await conductOf(userId, 10);
    expect(conduct).toMatchObject({ standing: 'good', activeRisk: 0 });
    expect(conduct.effects[0]).toMatchObject({ status: 'reversed', strike: 'reversed' });
    expect((await getBalance(userId)).conductStanding).toBe('good');
  });

  it('lapses without a job: a read past the expiry no longer counts it', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await awardReputation(reporterOf(tenant), award(userId, await decided(tenant, userId, HIGH)));
    const later = new Date(Date.now() + 181 * DAY);
    const conduct = await conductOf(userId, 10, later);
    expect(conduct).toMatchObject({ standing: 'good', activeStrikes: 0 });
    expect(conduct.effects[0]?.strike).toBe('expired');
    expect((await getBalance(userId, getPostgresDatabase(), later)).conductStanding).toBe('good');
  });

  it('is not written for somebody no deduction applies to', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await getPostgresDatabase().execute(
      sql`insert into reputation_subjects (user_id, no_deductions) values (${userId}, true)`,
    );
    const outcome = await awardReputation(
      reporterOf(tenant),
      award(userId, await decided(tenant, userId, HIGH)),
    );
    expect(outcome.transaction.points).toBe(0);
    expect((await conductOf(userId, 10)).effects).toHaveLength(0);
  });

  it('is replaced by a later revision of the same incident', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const first = await decided(tenant, userId, HIGH);
    await awardReputation(reporterOf(tenant), award(userId, first));
    const decisionId = await decisionFor(tenant, first.caseId, {
      revision: 2,
      findings: [finding('harassment.targeted_abuse', 'medium')],
    });
    await awardReputation(reporterOf(tenant), award(userId, { caseId: first.caseId, decisionId }));
    const conduct = await conductOf(userId, 10);
    expect(conduct.activeStrikes).toBe(1);
    expect(conduct.effects.map((effect) => effect.status).sort()).toEqual(['applied', 'reversed']);
    expect((await getBalance(userId)).total).toBe(-12);
  });
});

describe('the identity binding', () => {
  it('refuses a deduction about somebody with no proof they used the application', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const caseId = await boundCase(tenant, userId, 'author', false);
    const decisionId = await decisionFor(tenant, caseId, { findings: HIGH });
    const attempt = () =>
      awardReputation(reporterOf(tenant), award(userId, { caseId, decisionId }));
    expect((await refusal(attempt())).message).toContain('identity binding');
    // A binding made AFTER the action proves presence now, not then.
    await bind(tenant, userId, new Date(Date.now() + DAY));
    expect((await refusal(attempt())).message).toContain('identity binding');
    expect((await getBalance(userId)).total).toBe(0);
  });

  it('is registered by the person’s own session, once, and only for a real application', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const path = `/v1/me/reputation/bindings/${tenant.applicationId}`;
    const as = { 'x-test-oxy-user': userId };
    expect((await request(app).put(path)).status).toBe(401);
    expect(
      (
        await request(app)
          .put(path)
          .set({ authorization: `Bearer ${tenant.token}` })
      ).status,
    ).toBe(401);
    expect((await request(app).put(path).set(as)).status).toBe(204);
    expect((await request(app).put(path).set(as)).status).toBe(204);
    expect((await request(app).put('/v1/me/reputation/bindings/app_missing').set(as)).status).toBe(
      404,
    );
    const rows = (await getPostgresDatabase().execute(
      sql`select binding_type from reputation_identity_bindings where user_id = ${userId}`,
    )) as unknown as { binding_type: string }[];
    expect(rows).toEqual([{ binding_type: 'session_proof' }]);
  });

  it('is refused while the ledger is off', async () => {
    const tenant = await trustedTenant();
    await clearSettings();
    const response = await request(app)
      .put(`/v1/me/reputation/bindings/${tenant.applicationId}`)
      .set({ 'x-test-oxy-user': person() });
    await applySettings();
    expect(response.status).toBe(503);
  });
});

describe('who reads the conduct axis, and erasure', () => {
  it('serves the person their own conduct, and nobody anonymous', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await awardReputation(reporterOf(tenant), award(userId, await decided(tenant, userId, HIGH)));
    const mine = await request(app)
      .get('/v1/me/reputation/conduct?limit=1')
      .set({ 'x-test-oxy-user': userId });
    expect(mine.status).toBe(200);
    expect(mine.body.standing).toBe('limited');
    expect(mine.body.effects).toHaveLength(1);
    expect(mine.body.effects[0]).not.toHaveProperty('applicationId');
    expect((await request(app).get('/v1/me/reputation/conduct')).status).toBe(401);

    const counts = await withTransaction((tx) => eraseReputation(tx, userId, 'erased'));
    expect(counts).toMatchObject({ effectsDeleted: 1, bindingsDeleted: 1 });
    expect((await conductOf(userId, 10)).effects).toHaveLength(0);
  });
});

describe('which finding sets the risk', () => {
  it('is the most severe network finding about that role that the policy names', () => {
    expect(
      primaryFinding(
        [
          finding('harassment.insult', 'medium'),
          finding('violence.threat', 'critical'),
          finding('commerce.prohibited_item', 'critical'),
          finding('not.a_code', 'critical'),
          { ...finding('hate.slur', 'critical'), attribution: 'reporter' },
          finding('hate.slur', 'critical', 'application_local'),
        ],
        'author',
      ),
    ).toEqual({ severity: 'critical', family: 'violence', count: 2 });
    expect(primaryFinding([{ code: 'harassment.insult' }], 'author')).toBeNull();
  });

  it('names the axis from the rule', () => {
    const rule = (over: object) => over as Parameters<typeof effectTypeOf>[0];
    expect(effectTypeOf(rule({ subjectRole: 'reporter' }))).toBe('report_abuse_penalty');
    expect(effectTypeOf(rule({ basis: 'jury_service' }))).toBe('review_abuse_penalty');
    expect(effectTypeOf(rule({}))).toBe('conduct_penalty');
  });
});
