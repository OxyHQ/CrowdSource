import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import { sql } from 'drizzle-orm';

import { stubOxySession } from './support/reviewers';

/**
 * The Ethos routes, end to end through the real application: what each
 * caller class may reach, what the switches do, and the shapes that cross the wire.
 *
 * Only session VERIFICATION is stubbed (it belongs to `@oxy.so/core`); the guards,
 * the service and the database are real. The first-party happy path is not driven
 * over HTTP here, because a first-party caller authenticates with an Oxy workload
 * token the shared SDK verifies; that lane has its own suite
 * (`oxyApplicationAuth.integration.test.ts`), and the award it would reach is
 * covered against the service in `ethosLedger.integration.test.ts`. What this
 * file proves is the part those two cannot: the routing.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

/**
 * The one other stub: which AUTHORITY a presented token resolves to. A first-party
 * caller authenticates with an Oxy workload token the shared SDK verifies, which has
 * its own suite; here a marked token stands for a verified first-party service, so
 * the routes behind that authority are driven for real.
 */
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
const { setApplicationStanding } = await import('../modules/trust/applicationTrust.service');
const { createTenantContext } = await import('../db/tenantScope');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { readEthosSettings, SETTINGS_OFF } = await import(
  '../db/postgres/repositories/ethosSettings'
);
const { provisionTenant, startDatabase, stopDatabase } = await import('./support/tenants');
const { ACTIVE_SETTINGS, clearSettings, person, provisionWithTerms, applySettings } = await import(
  './support/ethos'
);

const app = createApp();

beforeAll(async () => {
  await startDatabase();
  await applySettings();
});
afterAll(async () => {
  await clearSettings();
  await stopDatabase();
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const body = (over: Record<string, unknown> = {}) => ({
  userId: person(),
  ruleId: 'lease_signed',
  sourceEventId: `evt_${randomUUID().replace(/-/g, '')}`,
  evidence: { kind: 'signed_event', reference: 'lease_1' },
  ...over,
});
const mine = (userId: string) => request(app).get('/v1/me/ethos').set('x-test-oxy-user', userId);
const read = (token: string, userId: string, purpose?: string) =>
  request(app)
    .get(`/v1/ethos/subjects/${userId}/balance${purpose ? `?purpose=${purpose}` : ''}`)
    .set(bearer(token));

describe('the settings switch', () => {
  it('reads everything off when there is no row, which is what a fresh deployment has', async () => {
    await clearSettings();
    try {
      expect(await readEthosSettings(getPostgresDatabase())).toEqual(SETTINGS_OFF);
    } finally {
      await applySettings();
    }
  });

  it('refuses any second row', async () => {
    const second = async () => {
      await getPostgresDatabase().execute(
        sql`insert into ethos_settings (id, updated_by) values ('other', 'x')`,
      );
    };
    await expect(second()).rejects.toThrow();
  });

  it('answers 503 on writes while the ledger is off, and on anything showing a score while inactive', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:write', 'crowdsource:ethos:read']);
    const post = () => request(app).post('/v1/ethos/awards').set(bearer(tenant.token)).send(body());
    try {
      await clearSettings();
      expect((await post()).status).toBe(503);
      expect((await read(tenant.token, person(), 'marketplace_trust')).status).toBe(503);
      expect((await mine(person())).status).toBe(503);

      // The ledger on and scoring off: writes reach their own checks, reads stay dark.
      await applySettings({ active: false });
      expect((await post()).status).toBe(403);
      expect((await read(tenant.token, person(), 'marketplace_trust')).status).toBe(503);
      expect((await mine(person())).status).toBe(503);

      // The guard is first: nobody learns the state without a credential.
      await clearSettings();
      expect((await request(app).post('/v1/ethos/awards').send(body())).status).toBe(401);
      expect((await request(app).get('/v1/me/ethos')).status).toBe(401);
    } finally {
      await applySettings();
    }
  });

  it('cannot be made active, nor the EU/EEA opened, with its legal gate missing', async () => {
    // Refused by the database itself, whatever wrote the row.
    await expect(applySettings({ ...ACTIVE_SETTINGS, dpiaClosedAt: null })).rejects.toThrow();
    await expect(
      applySettings({ ...ACTIVE_SETTINGS, art27RepresentativeAppointedAt: null }),
    ).rejects.toThrow();
    await expect(
      applySettings({ ...ACTIVE_SETTINGS, legalDocsPublishedVersion: null }),
    ).rejects.toThrow();
    await expect(
      applySettings({ ...ACTIVE_SETTINGS, catalogReviewedVersion: null }),
    ).rejects.toThrow();
    // Outside the EEA, scoring needs neither of the EU/EEA gates.
    await applySettings({
      euEeaEnabled: false,
      art27RepresentativeAppointedAt: null,
      dpiaClosedAt: null,
    });
    await applySettings();
  });
});

describe('the rules', () => {
  it('serves the catalog in force to any credential, with no scope', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    const response = await request(app).get('/v1/ethos/rules').set(bearer(tenant.token));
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
    expect((await request(app).get('/v1/ethos/rules')).status).toBe(401);
  });
});

describe('the status', () => {
  const status = (token?: string) => {
    const call = request(app).get('/v1/ethos/status');
    return token ? call.set(bearer(token)) : call;
  };

  it('is not served without a credential', async () => {
    expect((await status()).status).toBe(401);
  });

  it('answers a credential with no scope, caches it for a minute and carries no person', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    const response = await status(tenant.token);

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=60');
    expect(Object.keys(response.body).sort()).toEqual([
      'active',
      'catalogVersionInForce',
      'euEeaEnabled',
      'ledgerEnabled',
      'updatedAt',
    ]);
    expect(response.body).toMatchObject({
      active: true,
      ledgerEnabled: true,
      euEeaEnabled: true,
      catalogVersionInForce: 4,
    });
    expect(new Date(response.body.updatedAt).toISOString()).toBe(response.body.updatedAt);
  });

  it('is all off, with a null updatedAt, when nothing was ever recorded', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    await clearSettings();
    try {
      const response = await status(tenant.token);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        active: false,
        ledgerEnabled: false,
        euEeaEnabled: false,
        catalogVersionInForce: 4,
        updatedAt: null,
      });
    } finally {
      await applySettings();
    }
  });

  it('reports each switch as it is, and active only with the ledger', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    try {
      await applySettings({ active: false });
      expect((await status(tenant.token)).body).toMatchObject({
        active: false,
        ledgerEnabled: true,
        euEeaEnabled: true,
      });
      await applySettings({ active: false, ledgerEnabled: false });
      expect((await status(tenant.token)).body).toMatchObject({
        active: false,
        ledgerEnabled: false,
      });
      await applySettings({
        euEeaEnabled: false,
        art27RepresentativeAppointedAt: null,
        dpiaClosedAt: null,
      });
      expect((await status(tenant.token)).body).toMatchObject({
        active: true,
        euEeaEnabled: false,
      });
    } finally {
      await applySettings();
    }
  });

  it('only reads: the settings row is exactly as it was after any number of calls', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    const rowOf = async () =>
      (
        await getPostgresDatabase().execute(
          sql`select to_jsonb(s) as row from ethos_settings s where id = 'ethos'`,
        )
      )[0]?.row;
    const before = await rowOf();
    for (let call = 0; call < 3; call += 1) await status(tenant.token);
    expect(await rowOf()).toEqual(before);
    expect(before).toBeDefined();
  });
});

describe('an award over HTTP', () => {
  it('needs the write scope', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:write']);
    const response = await request(app)
      .post('/v1/ethos/awards')
      .set(bearer(tenant.token))
      .send(body());
    expect(response.status).toBe(403);
  });

  it('refuses a first-party rule to an external application, whatever scope it holds', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:write']);
    const response = await request(app)
      .post('/v1/ethos/awards')
      .set(bearer(tenant.token))
      .send(body());
    expect(response.status).toBe(403);
    expect(response.body.error.message).toContain('Oxy service');
  });

  it('rejects a body that tries to name points, a reason or an application', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:write']);
    for (const extra of [
      { points: 50 },
      { reason: 'trust me' },
      { metadata: { note: 'case text' } },
      { applicationId: 'app_other' },
    ]) {
      const response = await request(app)
        .post('/v1/ethos/awards')
        .set(bearer(tenant.token))
        .send(body(extra));
      expect(response.status, JSON.stringify(extra)).toBe(400);
      expect(response.body.error.code).toBe('invalid_request');
    }
    const noEvidence = await request(app)
      .post('/v1/ethos/awards')
      .set(bearer(tenant.token))
      .send(body({ evidence: undefined }));
    expect(noEvidence.status).toBe(400);

    // None of those refusals left a row behind.
    const [row] = (await getPostgresDatabase().execute(
      sql`select count(*)::int as n from ethos_transactions where application_id = ${tenant.applicationId}`,
    )) as unknown as { n: number }[];
    expect(row?.n).toBe(0);
  });
});

describe('an Ethos credential', () => {
  it('cannot be issued without the signed terms on record', async () => {
    await expect(provisionTenant(['crowdsource:ethos:read'])).rejects.toThrow('signed API terms');
    await expect(provisionTenant(['crowdsource:ethos:write'])).rejects.toThrow('signed API terms');
  });
});

describe('reading a person’s Ethos as a third party', () => {
  it.each(['credit', 'employment', 'insurance', 'immigration', 'policing'])(
    'refuses %s outright, whatever was declared or consented',
    async (purpose) => {
      const tenant = await provisionWithTerms(['crowdsource:ethos:read']);
      const response = await read(tenant.token, person(), purpose);
      expect(response.status).toBe(403);
      expect(response.body.error.details.reason).toBe('purpose_prohibited');
    },
  );

  it('needs a declared purpose and the person’s consent for it, and allows what was declared', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:read'], ['marketplace_trust']);
    const userId = person();
    const reason = async (purpose?: string) =>
      (await read(tenant.token, userId, purpose)).body.error?.details.reason;
    expect(await reason()).toBe('purpose_required');
    expect(await reason('community_moderation')).toBe('purpose_not_declared');
    expect(await reason('marketplace_trust')).toBe('consent_required');

    const consent = (purposes: string[]) =>
      request(app)
        .put(`/v1/me/ethos/consents/${tenant.applicationId}`)
        .set('x-test-oxy-user', userId)
        .send({ purposes });
    // A person cannot be asked to consent to what the application never declared.
    expect((await consent(['community_moderation'])).status).toBe(400);
    expect((await consent(['credit'])).status).toBe(400);
    expect((await consent(['marketplace_trust'])).status).toBe(204);

    const allowed = await read(tenant.token, userId, 'marketplace_trust');
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual({ userId, total: 0, trustTier: 'new', reviewableByJury: true });

    const listed = await request(app).get('/v1/me/ethos/consents').set('x-test-oxy-user', userId);
    expect(listed.body.items).toHaveLength(1);

    const withdrawn = await request(app)
      .delete(`/v1/me/ethos/consents/${tenant.applicationId}`)
      .set('x-test-oxy-user', userId);
    expect(withdrawn.status).toBe(204);
    expect(await reason('marketplace_trust')).toBe('consent_required');
  });

  it('does not let consent given to one application open another', async () => {
    const first = await provisionWithTerms(['crowdsource:ethos:read']);
    const other = await provisionWithTerms(['crowdsource:ethos:read']);
    const userId = person();
    await request(app)
      .put(`/v1/me/ethos/consents/${first.applicationId}`)
      .set('x-test-oxy-user', userId)
      .send({ purposes: ['marketplace_trust'] });
    expect((await read(other.token, userId, 'marketplace_trust')).status).toBe(403);
    expect((await read(first.token, userId, 'marketplace_trust')).status).toBe(200);
  });

  it('needs the read scope, and there is no anonymous read', async () => {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    expect((await read(tenant.token, person(), 'marketplace_trust')).status).toBe(403);
    expect((await request(app).get(`/v1/ethos/subjects/${person()}/balance`)).status).toBe(401);
  });
});

describe('access to housing is never a third party’s purpose', () => {
  const consent = (userId: string, applicationId: string, purposes: string[]) =>
    request(app)
      .put(`/v1/me/ethos/consents/${applicationId}`)
      .set('x-test-oxy-user', userId)
      .send({ purposes });

  it('refuses a read naming it, even over terms and consent that already carry it', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:read']);
    const userId = person();
    // Written straight to the tables: what a row stored before the prohibition would hold.
    await getPostgresDatabase().execute(
      sql`update ethos_tenant_terms set purposes = array['housing', 'marketplace_trust'] where application_id = ${tenant.applicationId}`,
    );
    await getPostgresDatabase().execute(
      sql`insert into ethos_consents (user_id, application_id, purposes, granted_at) values (${userId}, ${tenant.applicationId}, array['housing', 'marketplace_trust'], now())`,
    );

    const response = await read(tenant.token, userId, 'housing');
    expect(response.status).toBe(403);
    expect(response.body.error.details.reason).toBe('purpose_prohibited');
    expect(response.body).not.toHaveProperty('total');
    // The same rows still open the purpose a third party may have.
    expect((await read(tenant.token, userId, 'marketplace_trust')).status).toBe(200);
  });

  it('refuses a consent for it, alone or beside another purpose', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:read']);
    const userId = person();
    for (const purposes of [['housing'], ['marketplace_trust', 'housing']]) {
      const response = await consent(userId, tenant.applicationId, purposes);
      expect(response.status).toBe(400);
      expect(response.body.error.details.reason).toBe('purpose_prohibited');
    }
    const listed = await request(app).get('/v1/me/ethos/consents').set('x-test-oxy-user', userId);
    expect(listed.body.items).toHaveLength(0);
  });
});

describe('a person over their own session', () => {
  it('reads their own full balance, and an unknown person reads as a plain zero', async () => {
    const userId = person();
    const response = await mine(userId);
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
    expect((await mine(me)).body.userId).toBe(me);
    expect(
      (await request(app).get(`/v1/me/${other}/ethos`).set('x-test-oxy-user', me)).status,
    ).toBe(404);
  });

  it('is refused to a service credential, which is not an Oxy session', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:read']);
    expect((await request(app).get('/v1/me/ethos').set(bearer(tenant.token))).status).toBe(401);
  });

  it('pages the ledger within its bounds', async () => {
    const userId = person();
    const ok = await request(app)
      .get('/v1/me/ethos/transactions?limit=5')
      .set('x-test-oxy-user', userId);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ items: [], total: 0, limit: 5, offset: 0 });
    for (const query of ['limit=0', 'limit=101', 'limit=x', 'offset=-1']) {
      const bad = await request(app)
        .get(`/v1/me/ethos/transactions?${query}`)
        .set('x-test-oxy-user', userId);
      expect(bad.status, query).toBe(400);
    }
  });

  it('reads one influence axis, and refuses a context it does not have', async () => {
    const userId = person();
    const ok = await request(app)
      .get('/v1/me/ethos/influence?context=moderation')
      .set('x-test-oxy-user', userId);
    expect(ok.status).toBe(200);
    expect(ok.body.context).toBe('moderation');
    expect(ok.body.weight).toBe(ok.body.influence.moderationWeight);
    expect(
      (await request(app).get('/v1/me/ethos/influence?context=vote').set('x-test-oxy-user', userId))
        .status,
    ).toBe(400);
  });
});

describe('a first-party service over HTTP', () => {
  async function service(): Promise<string> {
    const tenant = await provisionTenant(['crowdsource:reports:read']);
    await setApplicationStanding({
      applicationId: tenant.applicationId,
      standing: 'trusted',
      reason: 'promotion_review_passed',
      byOxyUserId: 'staff_test',
    });
    const token = `first-party-${randomUUID()}`;
    firstParty.set(token, createTenantContext(tenant.organizationId, tenant.applicationId));
    return token;
  }

  it('awards once, answers a retry with the same row, and reads the summary', async () => {
    const token = await service();
    const userId = person();
    const report = body({
      userId,
      sourceActionType: 'lease',
      targetEntityId: 'lease_1',
      targetEntityType: 'other',
      evidence: { kind: 'signed_event', reference: 'lease_1', digest: `sha256:${'a'.repeat(64)}` },
    });
    const first = await request(app).post('/v1/ethos/awards').set(bearer(token)).send(report);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      created: true,
      transaction: {
        userId,
        points: 10,
        ruleId: 'lease_signed',
        rulesVersion: 4,
        reason: 'Lease fully signed by landlord and tenant (Homiio)',
        evidence: {
          kind: 'signed_event',
          reference: 'lease_1',
          digest: `sha256:${'a'.repeat(64)}`,
        },
        targetEntityId: 'lease_1',
      },
    });

    const again = await request(app).post('/v1/ethos/awards').set(bearer(token)).send(report);
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(false);
    expect(again.body.transaction.id).toBe(first.body.transaction.id);

    const summary = await request(app)
      .get(`/v1/ethos/subjects/${userId}/balance`)
      .set(bearer(token));
    expect(summary.status).toBe(200);
    // The summary and nothing else: no split, no weights, no reliability.
    expect(summary.body).toEqual({ userId, total: 10, trustTier: 'new', reviewableByJury: true });

    const mineRows = await request(app)
      .get('/v1/me/ethos/transactions')
      .set('x-test-oxy-user', userId);
    expect(mineRows.body.total).toBe(1);
    expect(mineRows.body.items[0]).toMatchObject({ points: 10, status: 'active' });
    expect(mineRows.body.items[0]).not.toHaveProperty('metadata');
    expect((await request(app).get('/v1/me/ethos').set('x-test-oxy-user', userId)).body.total).toBe(
      10,
    );
  });

  it('holds one application to its award rate', async () => {
    const token = await service();
    let limited: { status: number; body: { error: { code: string } } } | undefined;
    // Every request counts, a refused body included, so no row has to be written.
    for (let sent = 0; sent < 610 && !limited; sent += 1) {
      const response = await request(app).post('/v1/ethos/awards').set(bearer(token)).send({});
      if (response.status === 429) limited = response;
    }
    expect(limited?.body.error.code).toBe('rate_limited');
  }, 60_000);

  it('restores over HTTP only what exists, and refuses a first party a prohibited purpose', async () => {
    const token = await service();
    const missing = await request(app)
      .post('/v1/ethos/restorations')
      .set(bearer(token))
      .send({ sourceEventId: 'evt_missing', reason: 'reported_in_error' });
    expect(missing.status).toBe(404);
    const prohibited = await read(token, person(), 'credit');
    expect(prohibited.status).toBe(403);
    expect((await read(token, person(), 'nonsense')).status).toBe(400);
  });

  it('reads for housing, which is open to Oxy’s own services and carries the jury review', async () => {
    const userId = person();
    const response = await read(await service(), userId, 'housing');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ userId, total: 0, trustTier: 'new', reviewableByJury: true });
  });

  it('answers a person id it cannot be with a 404', async () => {
    const token = await service();
    const response = await request(app)
      .get(`/v1/ethos/subjects/${'x'.repeat(129)}/balance`)
      .set(bearer(token));
    expect(response.status).toBe(404);
  });
});

describe('the session guard', () => {
  it('refuses to name a person on a route that is not behind it', async () => {
    const { requestPerson } = await import('../modules/identity/personSession');
    expect(() => requestPerson({} as never)).toThrow('not mounted behind requirePersonSession');
  });
});
