import express, { Router } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import { sql } from 'drizzle-orm';

import { stubOxySession } from './support/reviewers';

/**
 * What Reputation's rename to Ethos promises a caller that has not moved: every
 * old path answers as its successor and says so, and the old scope strings still
 * grant what they granted.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

const { createApp } = await import('../app');
const { renamedPaths } = await import('../http/renamedPaths');
const { canonicalScope, holdsScope } = await import('../modules/tenancy/scopes');
const { quotaFor, quotaView } = await import('../modules/trust/quota');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { startDatabase, stopDatabase } = await import('./support/tenants');
const { applySettings, clearSettings, person, provisionWithTerms } = await import(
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

describe('the old paths', () => {
  /** The rewrite alone, mounted as `app.ts` mounts it, echoing where it landed. */
  const echo = () => {
    const probe = express();
    const v1 = Router();
    v1.use(renamedPaths);
    v1.use((incoming, response) => {
      response.json({ path: incoming.path, query: incoming.query });
    });
    probe.use('/v1', v1);
    return probe;
  };

  it.each([
    ['/reputation/rules', '/ethos/rules'],
    ['/reputation/awards', '/ethos/awards'],
    ['/reputation/restorations', '/ethos/restorations'],
    ['/reputation/vouches/v1', '/ethos/vouches/v1'],
    ['/reputation/subjects/u1/balance', '/ethos/subjects/u1/balance'],
    ['/reputation/subjects/u1/identity-signals', '/ethos/subjects/u1/identity-signals'],
    ['/me/reputation', '/me/ethos'],
    ['/me/reputation/transactions', '/me/ethos/transactions'],
    ['/me/reputation/influence', '/me/ethos/influence'],
    ['/me/reputation/conduct', '/me/ethos/conduct'],
    ['/me/reputation/bindings/app_1', '/me/ethos/bindings/app_1'],
    ['/me/reputation/consents', '/me/ethos/consents'],
    ['/me/reputation/consents/app_1', '/me/ethos/consents/app_1'],
    ['/trust-safety/reputation/settings', '/trust-safety/ethos/settings'],
    [
      '/trust-safety/applications/app_1/reputation-terms',
      '/trust-safety/applications/app_1/ethos-terms',
    ],
    [
      '/trust-safety/applications/app_1/reputation-fraud',
      '/trust-safety/applications/app_1/ethos-fraud',
    ],
    ['/Reputation/Rules', '/ethos/Rules'],
  ])('serves /v1%s as /v1%s and marks it deprecated', async (old, successor) => {
    const answer = await request(echo()).get(`/v1${old}?purpose=x&limit=2`);
    expect(answer.body).toEqual({ path: successor, query: { purpose: 'x', limit: '2' } });
    expect(answer.headers.deprecation).toBe('@1797206400');
    expect(answer.headers.link).toBe(
      `</v1${successor}?purpose=x&limit=2>; rel="successor-version"`,
    );
  });

  it('never lets the query break out of the link', async () => {
    const answer = await request(echo()).get('/v1/reputation/rules?a=>;rel=%22x%22');
    expect(answer.headers.link).toBe(
      '</v1/ethos/rules?a=%3E;rel=%22x%22>; rel="successor-version"',
    );
  });

  it.each([
    '/ethos/rules',
    '/reputations',
    '/me/reputation-score',
    '/subjects/reputation',
    '/trust-safety/applications/app_1/reputation-other',
  ])('leaves /v1%s alone', async (path) => {
    const answer = await request(echo()).get(`/v1${path}`);
    expect(answer.body.path).toBe(path);
    expect(answer.headers.deprecation).toBeUndefined();
  });

  it('answers through the real application with the same guards and body', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:read']);
    const get = (path: string) => request(app).get(path).set(bearer(tenant.token));

    const [current, old] = [await get('/v1/ethos/rules'), await get('/v1/reputation/rules')];
    expect(old.status).toBe(200);
    expect(old.body).toEqual(current.body);
    expect(old.headers.deprecation).toBeDefined();
    expect(current.headers.deprecation).toBeUndefined();

    expect((await request(app).get('/v1/reputation/rules')).status).toBe(401);
    expect((await request(app).get('/v1/me/reputation')).status).toBe(401);
    const mine = await request(app).get('/v1/me/reputation').set('x-test-oxy-user', person());
    expect(mine.status).toBe(200);
    expect(mine.headers.link).toBe('</v1/me/ethos>; rel="successor-version"');
  });
});

describe('the old quota field', () => {
  it.each(['sandbox', 'trusted', 'restricted'] as const)(
    'is answered beside its successor at the %s standing',
    (standing) => {
      const view = quotaView(quotaFor(standing));
      expect(view.globalReputationEffects).toBe(view.globalEthosEffects);
      expect(view.reportsPerDay).toBe(quotaFor(standing).reportsPerDay);
    },
  );
});

describe('the old scope strings', () => {
  it('name the same authority, in both directions', () => {
    expect(canonicalScope('crowdsource:reputation:write')).toBe('crowdsource:ethos:write');
    expect(canonicalScope('crowdsource:reputation:read')).toBe('crowdsource:ethos:read');
    expect(canonicalScope('reputation:moderation:apply')).toBe('ethos:moderation:apply');
    expect(canonicalScope('crowdsource:reports:write')).toBe('crowdsource:reports:write');
    expect(canonicalScope('constructor')).toBe('constructor');
    expect(holdsScope(['crowdsource:reputation:read'], 'crowdsource:ethos:read')).toBe(true);
    expect(holdsScope(['crowdsource:ethos:read'], 'crowdsource:reputation:read')).toBe(true);
    expect(holdsScope(['crowdsource:reputation:read'], 'crowdsource:ethos:write')).toBe(false);
  });

  it('keep working on a credential stored before the rename', async () => {
    const tenant = await provisionWithTerms(['crowdsource:ethos:read']);
    await getPostgresDatabase().transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.organization_id', ${tenant.organizationId}, true), set_config('app.application_id', ${tenant.applicationId}, true)`,
      );
      await tx.execute(
        sql`update application_credentials set scopes = array['crowdsource:reputation:read'] where application_id = ${tenant.applicationId}`,
      );
    });

    const read = await request(app)
      .get(`/v1/ethos/subjects/${person()}/balance?purpose=marketplace_trust`)
      .set(bearer(tenant.token));
    // Past the scope check: what refuses now is the missing consent.
    expect(read.status).toBe(403);
    expect(read.body.error.details.reason).toBe('consent_required');
  });
});
