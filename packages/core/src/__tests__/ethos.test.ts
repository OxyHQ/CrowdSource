/**
 * The Ethos namespace: an application says what happened and never what it is
 * worth, every write carries a key derived from the event, and the identity binding
 * travels as the person and nobody else.
 */

import { describe, expect, it } from 'vitest';

import { CrowdSource } from '../client.js';
import { formatServiceKey } from '../credential.js';
import { CrowdSourceApiError, CrowdSourceTransportError } from '../errors.js';
import { CrowdSourceEthosInputError, Ethos } from '../ethos.js';
import { CrowdSourceReputationInputError, Reputation } from '../index.js';

const APPLICATION = 'app_0123456789abcdef0123456789abcdef';
const SERVICE_KEY = formatServiceKey({
  applicationId: APPLICATION,
  credentialId: 'csk_fedcba9876543210fedcba9876543210',
  secret: 'secret-value',
});

interface Call {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly idempotencyKey: string | null;
  readonly body: unknown;
}

function recording(responses: readonly Response[], calls: Call[]): typeof globalThis.fetch {
  const queue = [...responses];
  return async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    calls.push({
      url: request.url,
      method: request.method,
      authorization: request.headers.get('authorization'),
      idempotencyKey: request.headers.get('idempotency-key'),
      body: text ? (JSON.parse(text) as unknown) : null,
    });
    const next = queue.shift();
    if (next === undefined) throw new Error('no stubbed response left');
    return next;
  };
}

function client(...responses: Response[]): { crowdsource: CrowdSource; calls: Call[] } {
  const calls: Call[] = [];
  return {
    crowdsource: new CrowdSource({
      serviceKey: SERVICE_KEY,
      baseUrl: 'https://api.crowdsource.oxy.so',
      fetch: recording(responses, calls),
    }),
    calls,
  };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const noContent = () => new Response(null, { status: 204 });

const ROW = {
  id: 'rpx_1',
  userId: 'user_1',
  points: 10,
  ruleId: 'lease_signed',
  rulesVersion: 4,
  category: 'trust',
  status: 'active',
  reason: 'Lease fully signed',
  createdAt: '2026-12-03T00:00:00.000Z',
  updatedAt: '2026-12-03T00:00:00.000Z',
};

const EVENT = {
  userId: 'user_1',
  ruleId: 'lease_signed',
  sourceEventId: 'lease.42.signed',
  evidence: { kind: 'signed_event' as const, reference: 'lease_42' },
};

describe('reporting an action', () => {
  it('sends what happened, keyed by the event, so a retry is the same call', async () => {
    const answer = () => json(201, { transaction: ROW, created: true });
    const { crowdsource, calls } = client(answer(), answer());
    const first = await crowdsource.ethos.report(EVENT);
    await crowdsource.ethos.report(EVENT);
    expect(first.created).toBe(true);
    expect(first.transaction.points).toBe(10);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://api.crowdsource.oxy.so/v1/ethos/awards',
      body: EVENT,
    });
    // The key keeps its pre-rename prefix: an outbox may redeliver one event with
    // the earlier client and then this one, and both must send the same key.
    expect(calls[0]?.idempotencyKey).toMatch(/^reputation-event\.[0-9a-f]{64}$/);
    expect(calls[1]?.idempotencyKey).toBe(calls[0]?.idempotencyKey);
  });

  it('refuses a figure, or an event with no evidence, before anything is sent', async () => {
    const { crowdsource, calls } = client();
    await expect(
      crowdsource.ethos.report({ ...EVENT, points: 500 } as typeof EVENT),
    ).rejects.toThrow(CrowdSourceEthosInputError);
    const { evidence: _evidence, ...bare } = EVENT;
    await expect(crowdsource.ethos.report(bare as typeof EVENT)).rejects.toThrow('evidence');
    expect(calls).toHaveLength(0);
  });

  it('waits out a rate limit and surfaces the switched-off ledger as retryable', async () => {
    const limited = json(
      429,
      { error: { code: 'rate_limited', message: 'Too fast.' } },
      { 'retry-after': '0' },
    );
    const { crowdsource, calls } = client(limited, json(200, { transaction: ROW, created: false }));
    expect((await crowdsource.ethos.report(EVENT)).created).toBe(false);
    expect(calls).toHaveLength(2);

    const off = () =>
      json(
        503,
        { error: { code: 'service_unavailable', message: 'Off.' } },
        { 'retry-after': '0' },
      );
    const dark = client(off(), off(), off());
    const failure = await dark.crowdsource.ethos.report(EVENT).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CrowdSourceApiError);
    expect((failure as CrowdSourceApiError).retryable).toBe(true);
  });

  it('refuses an answer it does not recognise', async () => {
    const { crowdsource } = client(json(201, { ok: true }));
    await expect(crowdsource.ethos.report(EVENT)).rejects.toThrow(CrowdSourceTransportError);
  });
});

describe('a region that is not eligible', () => {
  it('is a final refusal an outbox can tell from every other, tried once', async () => {
    const { crowdsource, calls } = client(
      json(403, {
        error: {
          code: 'forbidden',
          message: 'Ethos is not available for this person’s region.',
          details: { reason: 'region_not_eligible' },
        },
      }),
      json(403, { error: { code: 'forbidden', message: 'No signed terms.' } }),
    );
    const failure = () =>
      crowdsource.ethos.report(EVENT).then(
        () => null,
        (error: unknown) => error,
      );

    const refused = await failure();
    expect(refused).toBeInstanceOf(CrowdSourceApiError);
    expect(refused).toMatchObject({ retryable: false, isRegionNotEligible: true });
    expect(calls).toHaveLength(1);
    expect(await failure()).toMatchObject({ retryable: false, isRegionNotEligible: false });
  });
});

describe('the rest of the surface', () => {
  it('reads the rules and a summary, naming the purpose when there is one', async () => {
    const summary = { userId: 'user_1', total: 3, trustTier: 'new', reviewableByJury: true };
    const { crowdsource, calls } = client(
      json(200, { version: 4, rules: [] }),
      json(200, summary),
      json(200, summary),
    );
    expect((await crowdsource.ethos.rules()).version).toBe(4);
    await crowdsource.ethos.balanceOf('user_1');
    await crowdsource.ethos.balanceOf('user_1', { purpose: 'housing' });
    expect(calls.map((call) => call.url.replace('https://api.crowdsource.oxy.so', ''))).toEqual([
      '/v1/ethos/rules',
      '/v1/ethos/subjects/user_1/balance',
      '/v1/ethos/subjects/user_1/balance?purpose=housing',
    ]);
  });

  it('reads the status, and refuses an answer that is not one', async () => {
    const status = {
      active: false,
      ledgerEnabled: false,
      euEeaEnabled: false,
      catalogVersionInForce: 4,
      updatedAt: null,
    };
    const { crowdsource, calls } = client(
      json(200, status),
      json(200, { ...status, updatedAt: '2026-12-15T10:00:00.000Z' }),
      json(200, { active: 'yes' }),
    );
    expect(await crowdsource.ethos.status()).toEqual(status);
    expect((await crowdsource.ethos.status()).updatedAt).toBe('2026-12-15T10:00:00.000Z');
    await expect(crowdsource.ethos.status()).rejects.toThrow(/Ethos status/);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', 'https://api.crowdsource.oxy.so/v1/ethos/status'],
      ['GET', 'https://api.crowdsource.oxy.so/v1/ethos/status'],
      ['GET', 'https://api.crowdsource.oxy.so/v1/ethos/status'],
    ]);
  });

  it('restores a deduction and reports identity signals', async () => {
    const { crowdsource, calls } = client(json(200, ROW), noContent());
    await crowdsource.ethos.restore({
      sourceEventId: 'lease.42.default',
      reason: 'obligation_settled',
    });
    await crowdsource.ethos.reportIdentitySignals('user_1', { underFourteen: true });
    expect(calls.map((call) => [call.method, call.url.split('/v1/')[1]])).toEqual([
      ['POST', 'ethos/restorations'],
      ['PUT', 'ethos/subjects/user_1/identity-signals'],
    ]);
  });

  it('reports a vouch by its id, and refuses a vouch for oneself', async () => {
    const { crowdsource, calls } = client(noContent());
    const vouch = {
      voucherUserId: 'user_a',
      subjectUserId: 'user_b',
      stake: 10,
      status: 'active' as const,
      vouchedAt: '2026-12-03T00:00:00.000Z',
    };
    await crowdsource.ethos.reportVouch('vouch_1', vouch);
    expect(calls[0]).toMatchObject({
      method: 'PUT',
      url: 'https://api.crowdsource.oxy.so/v1/ethos/vouches/vouch_1',
      body: vouch,
    });
    await expect(
      crowdsource.ethos.reportVouch('vouch_2', { ...vouch, subjectUserId: 'user_a' }),
    ).rejects.toThrow(CrowdSourceEthosInputError);
    expect(calls).toHaveLength(1);
  });

  it('binds an identity as the person, with the application read off the credential', async () => {
    const { crowdsource, calls } = client(noContent());
    await crowdsource.ethos.bindIdentity('the-persons-token');
    expect(calls[0]).toMatchObject({
      method: 'PUT',
      url: `https://api.crowdsource.oxy.so/v1/me/ethos/bindings/${APPLICATION}`,
      authorization: 'Bearer the-persons-token',
      body: null,
    });
    // The key never carries the token itself.
    expect(calls[0]?.idempotencyKey).not.toContain('the-persons-token');
    await expect(crowdsource.ethos.bindIdentity('')).rejects.toThrow(CrowdSourceEthosInputError);
  });

  it('never presents the Oxy service identity on the person’s route', async () => {
    const service: Call[] = [];
    const person: Call[] = [];
    const crowdsource = new CrowdSource({
      baseUrl: 'https://api.crowdsource.oxy.so',
      oxyTransport: {
        fetch: recording([json(200, { applicationId: APPLICATION })], service),
      },
      fetch: recording([noContent()], person),
    });
    await crowdsource.ethos.bindIdentity('the-persons-token');
    expect(service.map((call) => call.url.split('/v1/')[1])).toEqual(['applications/me']);
    expect(person.map((call) => call.authorization)).toEqual(['Bearer the-persons-token']);
  });
});

describe('the pre-rename names', () => {
  it('are the same classes and the same instance, never copies', async () => {
    expect(Reputation).toBe(Ethos);
    expect(CrowdSourceReputationInputError).toBe(CrowdSourceEthosInputError);

    const { crowdsource, calls } = client(json(201, { transaction: ROW, created: true }));
    expect(crowdsource.reputation).toBe(crowdsource.ethos);
    await crowdsource.reputation.report(EVENT);
    expect(calls[0]?.url).toBe('https://api.crowdsource.oxy.so/v1/ethos/awards');
    await expect(crowdsource.reputation.bindIdentity('')).rejects.toThrow(
      CrowdSourceReputationInputError,
    );
  });
});
