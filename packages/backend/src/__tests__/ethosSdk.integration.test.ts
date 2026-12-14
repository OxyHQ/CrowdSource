import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import type { RequestHandler } from 'express';

/**
 * `@crowdsource.you/core`'s Ethos client against the real routes: what the SDK
 * sends is what this service accepts, and what this service answers is what the SDK
 * parses. Only session verification is stubbed: the bearer token IS the person.
 */
const actualOxyServer = await import('@oxy.so/core/server');
const bearerIsThePerson: RequestHandler = (incoming, _response, next) => {
  const token = incoming.get('authorization')?.replace(/^Bearer /, '');
  if (token?.startsWith('user_')) {
    Reflect.set(incoming, 'userId', token);
    Reflect.set(incoming, 'user', { id: token });
  }
  next();
};
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => bearerIsThePerson,
}));

const { createApp } = await import('../app');
const { CrowdSource } = await import('../../../core/src/client');
const { formatServiceKey } = await import('../../../core/src/credential');
const { CrowdSourceApiError } = await import('../../../core/src/errors');
const { startDatabase } = await import('./support/tenants');
const { applySettings, boundCase, clearSettings, decisionFor, person, provisionWithTerms, trust } =
  await import('./support/ethos');

let close = async (): Promise<void> => {};
let baseUrl = '';

beforeAll(async () => {
  await startDatabase();
  // The generic catalog in force: its actions are the ones an application reports.
  await applySettings({ nextCatalogEffectiveFrom: new Date('2020-01-01T00:00:00.000Z') });
  const listener = createApp().listen(0, 'localhost');
  await new Promise<void>((resolve) => listener.once('listening', resolve));
  baseUrl = `http://localhost:${(listener.address() as AddressInfo).port}`;
  close = async () => {
    listener.closeAllConnections();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  };
});
afterAll(async () => {
  await close();
  await clearSettings();
});

describe('the SDK against the service', () => {
  it('binds, reports, reads, deducts after a jury and restores', async () => {
    const tenant = await provisionWithTerms(
      ['crowdsource:reports:write', 'crowdsource:ethos:write', 'crowdsource:ethos:read'],
      ['marketplace_trust'],
    );
    await trust(tenant);
    const [credentialId, secret] = tenant.token.split('.') as [string, string];
    const crowdsource = new CrowdSource({
      baseUrl,
      serviceKey: formatServiceKey({
        applicationId: tenant.applicationId,
        credentialId,
        secret,
      }),
    });
    const userId = person();

    expect((await crowdsource.ethos.rules()).rules.map((rule) => rule.ruleId)).toContain(
      'content_published',
    );
    const status = await crowdsource.ethos.status();
    expect(status).toMatchObject({ active: true, ledgerEnabled: true });
    // The same catalog version the rules endpoint reports.
    expect(status.catalogVersionInForce).toBe((await crowdsource.ethos.rules()).version);
    await crowdsource.ethos.bindIdentity(userId);

    const event = {
      userId,
      ruleId: 'content_published',
      sourceEventId: `post.${randomUUID()}`,
      evidence: { kind: 'signed_event' as const, reference: 'post_1' },
    };
    expect((await crowdsource.ethos.report(event)).created).toBe(true);
    expect((await crowdsource.ethos.report(event)).created).toBe(false);

    const caseId = await boundCase(tenant, userId, 'author', false);
    const decisionId = await decisionFor(tenant, caseId);
    const breach = {
      userId,
      ruleId: 'content_breach_minor',
      sourceEventId: `breach.${randomUUID()}`,
      evidence: { kind: 'jury_decision' as const, reference: decisionId },
      decisionId,
      caseId,
    };
    const deducted = await crowdsource.ethos.report(breach);
    expect(deducted.transaction.points).toBeLessThan(0);
    const restored = await crowdsource.ethos.restore({
      sourceEventId: breach.sourceEventId,
      reason: 'appeal_upheld',
    });
    expect(restored.points).toBe(-deducted.transaction.points);

    // With the EU/EEA closed, somebody of unresolved region is a typed, final refusal.
    await applySettings({
      euEeaEnabled: false,
      nextCatalogEffectiveFrom: new Date('2020-01-01T00:00:00.000Z'),
    });
    const refused = await crowdsource.ethos
      .report({ ...event, sourceEventId: `post.${randomUUID()}` })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(refused).toBeInstanceOf(CrowdSourceApiError);
    expect(refused).toMatchObject({ status: 403, retryable: false, isRegionNotEligible: true });
    await expect(crowdsource.ethos.balanceOf(userId)).rejects.toMatchObject({
      isRegionNotEligible: false,
      retryable: false,
    });
  });
});
