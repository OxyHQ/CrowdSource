import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import { sql } from 'drizzle-orm';

import { stubOxySession } from './support/reviewers';

/**
 * The reputation routes, end to end through the real application: what each
 * caller class may reach, what the flag does, and the shapes that cross the wire.
 *
 * Only session VERIFICATION is stubbed (it belongs to `@oxy.so/core`); the guards,
 * the service and the database are real. The first-party happy path is not driven
 * over HTTP here, because a first-party caller authenticates with an Oxy workload
 * token the shared SDK verifies; that lane has its own suite
 * (`oxyApplicationAuth.integration.test.ts`), and the award it would reach is
 * covered against the service in `reputationLedger.integration.test.ts`. What this
 * file proves is the part those two cannot: the routing.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

const { createApp } = await import('../app');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { readReputationSettings, writeReputationSettings } = await import(
  '../db/postgres/repositories/reputationSettings'
);
const { provisionTenant, startDatabase, stopDatabase } = await import('./support/tenants');

const app = createApp();
const setLedger = (ledgerEnabled: boolean) =>
  writeReputationSettings(getPostgresDatabase(), { ledgerEnabled, updatedBy: 'staff_test' });

beforeAll(async () => {
  await startDatabase();
});
afterAll(async () => {
  // The suite shares one database: leave it as a fresh deployment reads, dark.
  await getPostgresDatabase().execute(sql`delete from reputation_settings`);
  await stopDatabase();
});

const person = () => `user_${randomUUID().replace(/-/g, '')}`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const body = (over: Record<string, unknown> = {}) => ({
  userId: person(),
  ruleId: 'lease_signed',
  sourceEventId: `evt_${randomUUID().replace(/-/g, '')}`,
  evidence: { kind: 'signed_event', reference: 'lease_1' },
  ...over,
});

describe('the ledger setting', () => {
  it('is OFF when there is no row, which is what a fresh deployment has', async () => {
    await getPostgresDatabase().execute(sql`delete from reputation_settings`);
    expect(await readReputationSettings(getPostgresDatabase())).toEqual({ ledgerEnabled: false });
  });

  it('records who changed it, and refuses any second row', async () => {
    await setLedger(true);
    await setLedger(false);
    const rows = (await getPostgresDatabase().execute(
      sql`select id, ledger_enabled, updated_by from reputation_settings`,
    )) as unknown as Record<string, unknown>[];
    expect(rows).toEqual([{ id: 'reputation', ledger_enabled: false, updated_by: 'staff_test' }]);
    const second = async () => {
      await getPostgresDatabase().execute(
        sql`insert into reputation_settings (id, ledger_enabled, updated_by) values ('other', true, 'x')`,
      );
    };
    await expect(second()).rejects.toThrow();
  });

  it('answers 503 on every data route while off, after the caller has authenticated', async () => {
    await setLedger(false);
    try {
      const tenant = await provisionTenant([
        'crowdsource:reputation:write',
        'crowdsource:reputation:read',
      ]);
      const post = await request(app)
        .post('/v1/reputation/awards')
        .set(bearer(tenant.token))
        .send(body());
      expect(post.status).toBe(503);
      expect(post.body.error.code).toBe('service_unavailable');
      const read = await request(app)
        .get(`/v1/reputation/subjects/${person()}/balance`)
        .set(bearer(tenant.token));
      expect(read.status).toBe(503);
      expect(
        (await request(app).get('/v1/me/reputation').set('x-test-oxy-user', person())).status,
      ).toBe(503);
      // The guard is first: nobody learns whether the ledger is on without a credential.
      expect((await request(app).post('/v1/reputation/awards').send(body())).status).toBe(401);
      expect((await request(app).get('/v1/me/reputation')).status).toBe(401);
    } finally {
      await setLedger(true);
    }
  });
});

describe('the rules', () => {
  it('serves the active catalog to any credential, with no scope', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    const response = await request(app).get('/v1/reputation/rules').set(bearer(tenant.token));
    expect(response.status).toBe(200);
    expect(response.body.version).toBe(4);
    expect(response.body.rules).toHaveLength(13);
    const lease = response.body.rules.find(
      (rule: { ruleId: string }) => rule.ruleId === 'lease_default',
    );
    expect(lease).toMatchObject({
      points: -12,
      requiresDecision: true,
      reportableBy: 'first_party',
    });
  });

  it('is not served without a credential', async () => {
    expect((await request(app).get('/v1/reputation/rules')).status).toBe(401);
  });
});

describe('an award over HTTP', () => {
  it('needs the write scope', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:write']);
    const response = await request(app)
      .post('/v1/reputation/awards')
      .set(bearer(tenant.token))
      .send(body());
    expect(response.status).toBe(403);
  });

  it('refuses a first-party rule to an external application, whatever scope it holds', async () => {
    const tenant = await provisionTenant(['crowdsource:reputation:write']);
    const response = await request(app)
      .post('/v1/reputation/awards')
      .set(bearer(tenant.token))
      .send(body());
    expect(response.status).toBe(403);
    expect(response.body.error.message).toContain('Oxy service');
  });

  it('rejects a body that tries to name points, a reason or an application', async () => {
    const tenant = await provisionTenant(['crowdsource:reputation:write']);
    for (const extra of [
      { points: 50 },
      { reason: 'trust me' },
      { metadata: { note: 'case text' } },
      { applicationId: 'app_other' },
    ]) {
      const response = await request(app)
        .post('/v1/reputation/awards')
        .set(bearer(tenant.token))
        .send(body(extra));
      expect(response.status, JSON.stringify(extra)).toBe(400);
      expect(response.body.error.code).toBe('invalid_request');
    }
    const noEvidence = await request(app)
      .post('/v1/reputation/awards')
      .set(bearer(tenant.token))
      .send(body({ evidence: undefined }));
    expect(noEvidence.status).toBe(400);

    // None of those refusals, nor the 403s above, left a row behind.
    const [row] = (await getPostgresDatabase().execute(
      sql`select count(*)::int as n from reputation_transactions where application_id = ${tenant.applicationId}`,
    )) as unknown as { n: number }[];
    expect(row?.n).toBe(0);
  });
});

describe('reading a person’s reputation as a service', () => {
  it('refuses a third party until the person has consented, and says why', async () => {
    const tenant = await provisionTenant(['crowdsource:reputation:read']);
    const response = await request(app)
      .get(`/v1/reputation/subjects/${person()}/balance`)
      .set(bearer(tenant.token));
    expect(response.status).toBe(403);
    expect(response.body.error.details.reason).toBe('consent_required');
  });

  it('needs the read scope, and there is no anonymous read', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    expect(
      (
        await request(app)
          .get(`/v1/reputation/subjects/${person()}/balance`)
          .set(bearer(tenant.token))
      ).status,
    ).toBe(403);
    expect((await request(app).get(`/v1/reputation/subjects/${person()}/balance`)).status).toBe(
      401,
    );
  });
});

describe('a person over their own session', () => {
  it('reads their own full balance, and an unknown person reads as a plain zero', async () => {
    const userId = person();
    const response = await request(app).get('/v1/me/reputation').set('x-test-oxy-user', userId);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      userId,
      total: 0,
      trustTier: 'new',
      positive: 0,
      negative: 0,
      breakdown: { penalties: 0 },
    });
    expect(response.body.influence.defaultWeight).toBeGreaterThan(0);
    expect(response.body.reliability.reportAccuracyScore).toBe(0.5);
  });

  it('serves a person only their own, because no route takes a person as a parameter', async () => {
    const me = person();
    const other = person();
    const response = await request(app).get('/v1/me/reputation').set('x-test-oxy-user', me);
    expect(response.body.userId).toBe(me);
    expect(
      (await request(app).get(`/v1/me/${other}/reputation`).set('x-test-oxy-user', me)).status,
    ).toBe(404);
  });

  it('is refused to a service credential, which is not an Oxy session', async () => {
    const tenant = await provisionTenant(['crowdsource:reputation:read']);
    expect((await request(app).get('/v1/me/reputation').set(bearer(tenant.token))).status).toBe(
      401,
    );
  });

  it('pages the ledger within its bounds', async () => {
    const userId = person();
    const ok = await request(app)
      .get('/v1/me/reputation/transactions?limit=5')
      .set('x-test-oxy-user', userId);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ items: [], total: 0, limit: 5, offset: 0 });
    for (const query of ['limit=0', 'limit=101', 'limit=x', 'offset=-1']) {
      const bad = await request(app)
        .get(`/v1/me/reputation/transactions?${query}`)
        .set('x-test-oxy-user', userId);
      expect(bad.status, query).toBe(400);
    }
  });

  it('reads one influence axis, and refuses a context it does not have', async () => {
    const userId = person();
    const ok = await request(app)
      .get('/v1/me/reputation/influence?context=moderation')
      .set('x-test-oxy-user', userId);
    expect(ok.status).toBe(200);
    expect(ok.body.context).toBe('moderation');
    expect(ok.body.weight).toBe(ok.body.influence.moderationWeight);
    expect(
      (
        await request(app)
          .get('/v1/me/reputation/influence?context=vote')
          .set('x-test-oxy-user', userId)
      ).status,
    ).toBe(400);
  });
});
