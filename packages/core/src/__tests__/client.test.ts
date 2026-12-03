/**
 * What goes on the wire, and what happens when the answer is a refusal.
 *
 * The distinction the tests below spend the most effort on is which failures an
 * integrator's outbox should retry. §7.1 makes the outbox the durable retry
 * path, so `retryable` is the contract between this client and that worker: get
 * 503 wrong and moderation work is dropped, get 409 wrong and a worker retries a
 * payload conflict until somebody notices the queue.
 */

import { describe, expect, it, vi } from 'vitest';

import { CrowdSource } from '../client.js';
import { formatServiceKey } from '../credential.js';
import { CrowdSourceApiError, CrowdSourceTransportError } from '../errors.js';
import type { ReportInput } from '../envelope.js';

const SERVICE_KEY = formatServiceKey({
  applicationId: 'app_0123456789abcdef0123456789abcdef',
  credentialId: 'csk_fedcba9876543210fedcba9876543210',
  secret: 'secret-value',
});

const REPORT: ReportInput = {
  externalReportId: 'report_1',
  subject: { externalId: 'post_1', type: 'social.post', author: { oxyUserId: 'oxy_author' } },
  content: 'reported text',
  allegations: ['integrity.spam'],
  reportedBy: { oxyUserId: 'oxy_reporter' },
};

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: unknown;
}

function stubTransport(responses: readonly Response[]): {
  fetch: typeof globalThis.fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const queue = [...responses];

  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const rawBody = init?.body;
    calls.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof rawBody === 'string' ? (JSON.parse(rawBody) as unknown) : rawBody,
    });
    const next = queue.shift();
    if (next === undefined) throw new Error('The stub was called more times than it has answers.');
    return next;
  };

  return { fetch: fetchImpl, calls };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const ACCEPTED = { reportId: 'rpt_1', caseId: 'case_1', status: 'received', merged: false };

function client(fetchImpl: typeof globalThis.fetch, options: { maxAttempts?: number } = {}) {
  return new CrowdSource({
    serviceKey: SERVICE_KEY,
    baseUrl: 'https://api.crowdsource.test',
    fetch: fetchImpl,
    maxAttempts: options.maxAttempts ?? 3,
  });
}

describe('reports.create', () => {
  it('sends the bearer token, an idempotency key and the composed envelope', async () => {
    const { fetch, calls } = stubTransport([json(202, ACCEPTED)]);

    const result = await client(fetch).reports.create(REPORT);

    expect(result).toEqual(ACCEPTED);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe('https://api.crowdsource.test/v1/reports');
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('authorization')).toBe(
      'Bearer csk_fedcba9876543210fedcba9876543210.secret-value',
    );
    expect(call?.headers.get('idempotency-key')).toBe('report.report_1');
    expect(call?.body).toMatchObject({
      externalReportId: 'report_1',
      envelope: { applicationId: 'app_0123456789abcdef0123456789abcdef' },
    });
  });

  it('carries the caller’s idempotency key when one is given', async () => {
    const { fetch, calls } = stubTransport([json(202, ACCEPTED)]);

    await client(fetch).reports.create({ ...REPORT, idempotencyKey: 'outbox-row-42' });

    expect(calls[0]?.headers.get('idempotency-key')).toBe('outbox-row-42');
  });

  /**
   * §10.5's 409: the same `externalReportId` with a different body. The one 4xx
   * an outbox must STOP on — no number of retries turns two payloads into one
   * report.
   */
  it('surfaces a payload conflict as terminal, not as something to retry', async () => {
    const { fetch, calls } = stubTransport([
      json(409, {
        error: { code: 'conflict', message: 'externalReportId was delivered with another body.' },
      }),
    ]);

    const failure = await client(fetch)
      .reports.create(REPORT)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(CrowdSourceApiError);
    const conflict = failure as CrowdSourceApiError;
    expect(conflict.status).toBe(409);
    expect(conflict.code).toBe('conflict');
    expect(conflict.isPayloadConflict).toBe(true);
    expect(conflict.retryable).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('retries a 503 and returns the eventual acceptance', async () => {
    const { fetch, calls } = stubTransport([
      json(
        503,
        { error: { code: 'service_unavailable', message: 'try again' } },
        {
          'retry-after': '0',
        },
      ),
      json(202, ACCEPTED),
    ]);

    const result = await client(fetch).reports.create(REPORT);

    expect(result).toEqual(ACCEPTED);
    expect(calls).toHaveLength(2);
    // The retry is safe only because both attempts carry the same key.
    expect(calls[0]?.headers.get('idempotency-key')).toBe(calls[1]?.headers.get('idempotency-key'));
  });

  it('gives up after the configured attempts but still says the work is retryable', async () => {
    const { fetch, calls } = stubTransport([
      json(
        503,
        { error: { code: 'service_unavailable', message: 'down' } },
        { 'retry-after': '0' },
      ),
      json(
        503,
        { error: { code: 'service_unavailable', message: 'down' } },
        { 'retry-after': '0' },
      ),
    ]);

    const failure = await client(fetch, { maxAttempts: 2 })
      .reports.create(REPORT)
      .catch((error: unknown) => error);

    expect(calls).toHaveLength(2);
    expect((failure as CrowdSourceApiError).retryable).toBe(true);
  });

  it.each([
    ['a rejected envelope', 422, 'unprocessable_envelope'],
    ['a missing scope', 403, 'forbidden'],
    ['a revoked credential', 401, 'unauthorized'],
  ])('does not retry %s', async (_name, status, code) => {
    const { fetch, calls } = stubTransport([json(status, { error: { code, message: 'no' } })]);

    const failure = await client(fetch)
      .reports.create(REPORT)
      .catch((error: unknown) => error);

    expect(calls).toHaveLength(1);
    expect((failure as CrowdSourceApiError).retryable).toBe(false);
    expect((failure as CrowdSourceApiError).code).toBe(code);
  });

  it('derives a code from the status when a proxy answers instead of the service', async () => {
    const { fetch } = stubTransport([new Response('<html>502</html>', { status: 502 })]);

    const failure = await client(fetch, { maxAttempts: 1 })
      .reports.create(REPORT)
      .catch((error: unknown) => error);

    expect((failure as CrowdSourceApiError).code).toBe('internal_error');
    expect((failure as CrowdSourceApiError).retryable).toBe(true);
  });

  it('treats a connection failure as retryable', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));

    const failure = await client(fetchImpl as unknown as typeof globalThis.fetch, {
      maxAttempts: 1,
    })
      .reports.create(REPORT)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(CrowdSourceTransportError);
    expect((failure as CrowdSourceTransportError).retryable).toBe(true);
  });

  it('never sends a report the contract would reject', async () => {
    const { fetch, calls } = stubTransport([json(202, ACCEPTED)]);

    await expect(client(fetch).reports.create({ ...REPORT, allegations: [] })).rejects.toThrow(
      /allegations/,
    );
    expect(calls).toHaveLength(0);
  });
});

describe('read paths', () => {
  it('reads a report receipt', async () => {
    const { fetch, calls } = stubTransport([
      json(200, {
        reportId: 'rpt_1',
        externalReportId: 'report_1',
        caseId: 'case_1',
        status: 'received',
        receivedAt: '2026-07-29T10:00:00.000Z',
      }),
    ]);

    const receipt = await client(fetch).reports.get('rpt_1');

    expect(calls[0]?.url).toBe('https://api.crowdsource.test/v1/reports/rpt_1');
    expect(calls[0]?.headers.get('idempotency-key')).toBeNull();
    expect(receipt.caseId).toBe('case_1');
  });

  it('reads a case without breaking on a field it has never seen', async () => {
    const { fetch } = stubTransport([
      json(200, {
        caseId: 'case_1',
        status: 'awaiting_review',
        subject: { externalId: 'post_1', type: 'social.post' },
        policy: { policySetId: 'crowdsource.baseline', version: '2026.07' },
        taxonomyVersion: '2026.1',
        allegationCodes: ['integrity.spam'],
        reportCount: 2,
        sensitivityClass: 'standard',
        currentRevision: 0,
        createdAt: '2026-07-29T10:00:00.000Z',
        updatedAt: '2026-07-29T10:05:00.000Z',
        somethingAddedLater: { nested: true },
      }),
    ]);

    const view = await client(fetch).cases.get('case_1');

    expect(view.reportCount).toBe(2);
    expect(view.status).toBe('awaiting_review');
  });

  it('reports a decision body it cannot recognise rather than returning a half-parsed one', async () => {
    const { fetch } = stubTransport([json(200, { id: 'dec_1' })]);

    await expect(client(fetch).decisions.get('dec_1')).rejects.toThrow(CrowdSourceTransportError);
  });
});

/**
 * The credential-free path (oxy ADR 0026).
 *
 * A first-party service holds no CrowdSource key: it presents an Oxy service
 * token and CrowdSource resolves the tenant. Three properties decide whether
 * that works in a long-running process rather than just in a first request.
 */
describe('authenticating with an Oxy service token', () => {
  const identityResponse = (applicationId: string) =>
    new Response(JSON.stringify({ applicationId, organizationId: 'org_x' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  it('needs no service key at all', () => {
    expect(
      () =>
        new CrowdSource({
          oxyToken: () => 'header.payload.signature',
          fetch: async () => new Response('{}'),
        }),
    ).not.toThrow();
  });

  it('asks for the token on EVERY attempt, so an expiring one is refreshed', async () => {
    let issued = 0;
    const seen: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).authorization));
      // The shape `shown` expects; this case is about the header, not the body.
      return new Response(JSON.stringify({ notes: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const crowdsource = new CrowdSource({
      oxyToken: () => `token-${++issued}`,
      fetch: fetchImpl,
    });
    await crowdsource.communityNotes.shown(['p1']);
    await crowdsource.communityNotes.shown(['p2']);

    // Two calls, two tokens: nothing captured the first one for the process's
    // life. And exactly two — reading notes never asks who we are.
    expect(seen).toEqual(['Bearer token-1', 'Bearer token-2']);
  });

  it('learns which application it is from CrowdSource, once', async () => {
    let identityCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (String(url).endsWith('/v1/applications/me')) {
        identityCalls += 1;
        return identityResponse('app_resolved');
      }
      return new Response(JSON.stringify({ notes: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const crowdsource = new CrowdSource({
      oxyToken: () => 'header.payload.signature',
      fetch: fetchImpl,
    });

    await crowdsource.communityNotes.shown(['p1']);
    // Nobody has asked who we are yet, so nobody has been asked.
    expect(identityCalls).toBe(0);

    await expect(crowdsource.applicationId).resolves.toBe('app_resolved');
    await expect(crowdsource.applicationId).resolves.toBe('app_resolved');
    expect(identityCalls).toBe(1);
  });

  it('asks again after a failed lookup, waiting longer each time', async () => {
    vi.useFakeTimers();
    try {
      let identityCalls = 0;
      const fetchImpl = (async () => {
        identityCalls += 1;
        return identityCalls < 3
          ? new Response('{}', { status: 503 })
          : identityResponse('app_resolved');
      }) as unknown as typeof fetch;
      const crowdsource = new CrowdSource({
        oxyToken: () => 'header.payload.signature',
        fetch: fetchImpl,
        maxAttempts: 1,
      });
      const ask = async (): Promise<string> => await crowdsource.applicationId;

      await expect(ask()).rejects.toThrow();
      // Within the wait the failure is answered again, without a request.
      vi.advanceTimersByTime(999);
      await expect(ask()).rejects.toThrow();
      expect(identityCalls).toBe(1);

      vi.advanceTimersByTime(1);
      await expect(ask()).rejects.toThrow();
      expect(identityCalls).toBe(2);

      vi.advanceTimersByTime(1_999);
      await expect(ask()).rejects.toThrow();
      expect(identityCalls).toBe(2);

      vi.advanceTimersByTime(1);
      await expect(ask()).resolves.toBe('app_resolved');
      vi.advanceTimersByTime(60_000);
      await expect(ask()).resolves.toBe('app_resolved');
      expect(identityCalls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never waits more than 30s between lookups', async () => {
    vi.useFakeTimers();
    try {
      let identityCalls = 0;
      const crowdsource = new CrowdSource({
        oxyToken: () => 'header.payload.signature',
        fetch: (async () => {
          identityCalls += 1;
          return new Response('{}', { status: 503 });
        }) as unknown as typeof fetch,
        maxAttempts: 1,
      });
      const ask = async (): Promise<string> => await crowdsource.applicationId;
      for (let failure = 0; failure < 8; failure += 1) {
        await expect(ask()).rejects.toThrow();
        vi.advanceTimersByTime(30_000);
      }
      expect(identityCalls).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prefers the token when a deployment still holds a key, so removing it is cleanup', () => {
    const crowdsource = new CrowdSource({
      serviceKey: 'app_1:cred_1:secret',
      oxyToken: () => 'header.payload.signature',
      fetch: async () => new Response('{}'),
    });
    // A resolved id would mean the key won; a promise means the token did.
    expect(typeof (crowdsource.applicationId as Promise<string>).then).toBe('function');
  });
});
