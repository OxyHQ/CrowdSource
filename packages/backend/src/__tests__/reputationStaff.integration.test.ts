import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import { sql } from 'drizzle-orm';

import { stubOxySession } from './support/reviewers';

/**
 * Trust & Safety's reputation controls over HTTP: who may record a legal gate, a
 * third party's terms or a fraud finding, what is refused, and that each change
 * leaves an audit row naming the person and the roles they held.
 *
 * Only session verification and Oxy's answer about application roles are stubbed.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

const { createApp } = await import('../app');
const { grantStaffRoles } = await import('./support/appPermissions');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { readReputationSettings, SETTINGS_OFF } = await import(
  '../db/postgres/repositories/reputationSettings'
);
const { findTenantTerms } = await import('../db/postgres/repositories/reputationTrust');
const { changeReputationSettings } = await import('../modules/reputation/settings.service');
const { provisionTenant, startDatabase, stopDatabase } = await import('./support/tenants');
const { clearSettings, person } = await import('./support/reputation');

const app = createApp();

beforeAll(async () => {
  await startDatabase();
  await clearSettings();
});
afterAll(async () => {
  await clearSettings();
  await stopDatabase();
});

function staff(...roles: readonly ('policy' | 'appeals' | 'evidence' | 'security')[]): string {
  const oxyUserId = `oxy_staff_${randomUUID().replace(/-/g, '')}`;
  grantStaffRoles(oxyUserId, roles);
  return oxyUserId;
}
const as = (userId: string) => ({ 'x-test-oxy-user': userId });

const SETTINGS = '/v1/trust-safety/reputation/settings';
const gates = {
  catalogReviewedVersion: 6,
  legalDocsPublishedVersion: '1.0',
  art27RepresentativeAppointedAt: '2026-12-01T00:00:00.000Z',
  dpiaClosedAt: '2026-12-02T00:00:00.000Z',
};

const auditOf = async (actor: string) =>
  (await getPostgresDatabase().execute(
    sql`select action, roles, application_id from staff_audit_events where actor_oxy_user_id = ${actor} order by occurred_at, action`,
  )) as unknown as { action: string; roles: string[]; application_id: string | null }[];

describe('the settings routes', () => {
  it('are closed to anyone without the role, and to a service credential', async () => {
    const stranger = `oxy_${randomUUID()}`;
    expect((await request(app).get(SETTINGS).set(as(stranger))).status).toBe(403);
    expect((await request(app).get(SETTINGS)).status).toBe(401);
    const policy = staff('policy');
    expect((await request(app).get(SETTINGS).set(as(policy))).status).toBe(200);
    // Reading is not changing.
    const write = await request(app).post(SETTINGS).set(as(policy)).send({ ledgerEnabled: true });
    expect(write.status).toBe(403);
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    expect(
      (
        await request(app)
          .get(SETTINGS)
          .set({ authorization: `Bearer ${tenant.token}` })
      ).status,
    ).toBe(401);
  });

  it('records gates one at a time and refuses activation until all are there', async () => {
    const admin = staff('security');
    const change = (body: Record<string, unknown>) =>
      request(app).post(SETTINGS).set(as(admin)).send(body);

    expect((await request(app).get(SETTINGS).set(as(admin))).body).toMatchObject({
      ledgerEnabled: false,
      active: false,
      euEeaEnabled: false,
      catalogReviewedVersion: null,
    });
    const early = await change({ ledgerEnabled: true, active: true });
    expect(early.status).toBe(409);
    expect(early.body.error.message).toContain('catalogReviewedVersion');
    expect(await readReputationSettings(getPostgresDatabase())).toEqual(SETTINGS_OFF);

    expect((await change({ ledgerEnabled: true, ...gates })).status).toBe(200);
    const on = await change({ active: true });
    expect(on.status).toBe(200);
    expect(on.body.active).toBe(true);

    // A gate cannot be removed from under a running switch.
    expect((await change({ legalDocsPublishedVersion: null })).status).toBe(409);
    // Nor can v6 be scheduled without its notice.
    const soon = await change({ nextCatalogEffectiveFrom: '2026-12-10T00:00:00.000Z' });
    expect(soon.status).toBe(409);
    expect(soon.body.error.message).toContain('30 days');
    expect((await change({ nextCatalogEffectiveFrom: '2027-02-01T00:00:00.000Z' })).status).toBe(
      200,
    );
    expect((await change({ unknownSwitch: true })).status).toBe(400);

    expect(await auditOf(admin)).toEqual([
      { action: 'staff.reputation.settings.changed', roles: ['security'], application_id: null },
      { action: 'staff.reputation.settings.changed', roles: ['security'], application_id: null },
      { action: 'staff.reputation.settings.changed', roles: ['security'], application_id: null },
    ]);
  });

  it('audits an operator’s change made with the script’s own entry point', async () => {
    const operator = `oxy_ops_${randomUUID().replace(/-/g, '')}`;
    await changeReputationSettings(
      getPostgresDatabase(),
      { active: false },
      { oxyUserId: operator, roles: [] },
    );
    expect(await auditOf(operator)).toEqual([
      { action: 'staff.reputation.settings.changed', roles: [], application_id: null },
    ]);
    expect((await readReputationSettings(getPostgresDatabase())).active).toBe(false);
  });
});

describe('a third party’s signed terms', () => {
  const terms = {
    apiTermsVersion: '1.0',
    dpaVersion: '1.0',
    signedAt: '2026-12-03T00:00:00.000Z',
    signerName: 'A Signer',
    signerEmail: 'signer@example.test',
    purposes: ['marketplace_trust'],
  };
  const path = (applicationId: string) =>
    `/v1/trust-safety/applications/${applicationId}/reputation-terms`;

  it('are recorded by an administrator, audited, and refuse a prohibited purpose', async () => {
    const admin = staff('security');
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    expect(
      (
        await request(app)
          .post(path(tenant.applicationId))
          .set(as(admin))
          .send({ ...terms, purposes: ['credit'] })
      ).status,
    ).toBe(400);
    for (const missing of [
      'apiTermsVersion',
      'dpaVersion',
      'signedAt',
      'signerName',
      'signerEmail',
    ]) {
      const { [missing]: _omitted, ...partial } = terms as Record<string, unknown>;
      expect(
        (await request(app).post(path(tenant.applicationId)).set(as(admin)).send(partial)).status,
        missing,
      ).toBe(400);
    }
    expect(await findTenantTerms(getPostgresDatabase(), tenant.applicationId)).toBeNull();

    expect(
      (await request(app).post(path(tenant.applicationId)).set(as(admin)).send(terms)).status,
    ).toBe(204);
    expect(await findTenantTerms(getPostgresDatabase(), tenant.applicationId)).toMatchObject({
      apiTermsVersion: '1.0',
      purposes: ['marketplace_trust'],
      recordedByOxyUserId: admin,
    });
    expect(await auditOf(admin)).toEqual([
      {
        action: 'staff.reputation.terms.recorded',
        roles: ['security'],
        application_id: tenant.applicationId,
      },
    ]);
  });

  it('cannot declare access to housing, which no third party may use reputation for', async () => {
    const admin = staff('security');
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    for (const purposes of [['housing'], ['marketplace_trust', 'housing']]) {
      const response = await request(app)
        .post(path(tenant.applicationId))
        .set(as(admin))
        .send({ ...terms, purposes });
      expect(response.status).toBe(400);
      expect(response.body.error.details.reason).toBe('purpose_prohibited');
    }
    expect(await findTenantTerms(getPostgresDatabase(), tenant.applicationId)).toBeNull();
    expect(await auditOf(admin)).toEqual([]);
  });

  it('answer 404 for an application that does not exist, and are not the tenant’s to record', async () => {
    const admin = staff('security');
    const missing = `app_${'0'.repeat(32)}`;
    expect((await request(app).post(path(missing)).set(as(admin)).send(terms)).status).toBe(404);
    expect((await request(app).post(path('not-an-id')).set(as(admin)).send(terms)).status).toBe(
      404,
    );
    expect(
      (
        await request(app)
          .post(path(missing))
          .set(as(`oxy_${randomUUID()}`))
          .send(terms)
      ).status,
    ).toBe(403);
  });
});

describe('a fraud finding', () => {
  it('is an administrator’s act, revokes the operator’s credentials and is audited', async () => {
    const admin = staff('security');
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    const path = `/v1/trust-safety/applications/${tenant.applicationId}/reputation-fraud`;
    expect(
      (
        await request(app)
          .post(path)
          .set(as(staff('policy')))
      ).status,
    ).toBe(403);

    const done = await request(app).post(path).set(as(admin));
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      sourceGroupId: tenant.organizationId,
      credentialsRevoked: 1,
      gainsReversed: 0,
    });
    const after = await request(app)
      .get('/v1/reputation/rules')
      .set({ authorization: `Bearer ${tenant.token}` });
    expect(after.status).toBe(401);
    expect(await auditOf(admin)).toEqual([
      {
        action: 'staff.reputation.fraud.recorded',
        roles: ['security'],
        application_id: tenant.applicationId,
      },
    ]);
  });
});

describe('withdrawing a consent that is not there', () => {
  it('answers 404', async () => {
    const response = await request(app)
      .delete(`/v1/me/reputation/consents/app_${'1'.repeat(32)}`)
      .set(as(person()));
    expect(response.status).toBe(404);
  });
});
