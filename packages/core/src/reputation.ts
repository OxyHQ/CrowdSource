import {
  ReputationAwardResultSchema,
  ReputationAwardSchema,
  ReputationIdentitySignalsSchema,
  ReputationRestorationSchema,
  ReputationRulesResponseSchema,
  ReputationSubjectReadSchema,
  ReputationTransactionSchema,
  ReputationVouchSchema,
  type ReputationAward,
  type ReputationAwardResult,
  type ReputationIdentitySignals,
  type ReputationPurpose,
  type ReputationRestoration,
  type ReputationRulesResponse,
  type ReputationSubjectRead,
  type ReputationTransaction,
  type ReputationVouch,
} from '@crowdsource.you/contracts';
import type { z } from 'zod';

import { sha256Digest } from './digest.js';
import { CrowdSourceError, CrowdSourceTransportError } from './errors.js';
import type { Transport } from './transport.js';

/**
 * Reputation (`docs/reputation/`): an application says WHAT HAPPENED and shows its
 * evidence. It never says what that is worth — there is no field for points, and an
 * input carrying one is refused here, before it leaves the process. The catalog
 * prices every action, a person's own claim about themselves earns nothing, and the
 * service limits how fast one application may report (a `429` is retried after the
 * interval it names).
 *
 * Deliver from your own outbox, like a report: `sourceEventId` is the idempotency
 * key, so re-delivering an event returns the first row and never pays twice.
 *
 * The service answers `503` while reputation is switched off, which is a retryable
 * refusal: keep the event queued rather than dropping it. A person whose region is not
 * eligible is a `403` whose `isRegionNotEligible` is `true`: nothing was recorded, no
 * retry changes it, so drop the event.
 */

export interface ReputationRequestOptions {
  readonly signal?: AbortSignal;
}

/** An input the contract refuses: an unknown field, a missing proof. Never retryable. */
export class CrowdSourceReputationInputError extends CrowdSourceError {
  constructor(message: string) {
    super(message, false);
  }
}

export class Reputation {
  private readonly transport: Transport;
  private readonly applicationId: string | Promise<string>;
  /** A transport that authenticates as the PERSON: no service credential travels on it. */
  private readonly asPerson: (userAccessToken: string) => Transport;

  constructor(input: {
    transport: Transport;
    applicationId: string | Promise<string>;
    asPerson: (userAccessToken: string) => Transport;
  }) {
    this.transport = input.transport;
    this.applicationId = input.applicationId;
    this.asPerson = input.asPerson;
  }

  /** The catalog in force: the actions that can be reported and what each is worth. */
  async rules(options: ReputationRequestOptions = {}): Promise<ReputationRulesResponse> {
    return this.parse(
      ReputationRulesResponseSchema,
      await this.transport.request<unknown>({
        method: 'GET',
        path: '/v1/reputation/rules',
        signal: options.signal,
      }),
      'the reputation rules',
    );
  }

  /**
   * Report that an action happened. `evidence` is required: a reference to your
   * signed record of the event, never its content.
   */
  async report(
    event: ReputationAward,
    options: ReputationRequestOptions = {},
  ): Promise<ReputationAwardResult> {
    const body = this.input(ReputationAwardSchema, event, 'reputation event');
    return this.parse(
      ReputationAwardResultSchema,
      await this.transport.request<unknown>({
        method: 'POST',
        path: '/v1/reputation/awards',
        body,
        idempotencyKey: `reputation-event.${digestOf(body.sourceEventId)}`,
        signal: options.signal,
      }),
      'a reputation result',
    );
  }

  /** Give back a deduction this application reported. It can only restore. */
  async restore(
    restoration: ReputationRestoration,
    options: ReputationRequestOptions = {},
  ): Promise<ReputationTransaction> {
    const body = this.input(ReputationRestorationSchema, restoration, 'restoration');
    return this.parse(
      ReputationTransactionSchema,
      await this.transport.request<unknown>({
        method: 'POST',
        path: '/v1/reputation/restorations',
        body,
        idempotencyKey: `reputation-restoration.${digestOf(body.sourceEventId)}`,
        signal: options.signal,
      }),
      'a reputation row',
    );
  }

  /**
   * One person's summary: `total`, `trustTier` and `reviewableByJury`. A third party
   * names the `purpose` it declared and needs that person's consent; `housing` is
   * refused to every third party. Any adverse decision taken on the figure must offer
   * the person a jury review.
   */
  async balanceOf(
    userId: string,
    options: ReputationRequestOptions & { readonly purpose?: ReputationPurpose } = {},
  ): Promise<ReputationSubjectRead> {
    const query = options.purpose ? `?purpose=${encodeURIComponent(options.purpose)}` : '';
    return this.parse(
      ReputationSubjectReadSchema,
      await this.transport.request<unknown>({
        method: 'GET',
        path: `/v1/reputation/subjects/${encodeURIComponent(userId)}/balance${query}`,
        signal: options.signal,
      }),
      'a reputation balance',
    );
  }

  /**
   * Prove that the person uses this application, with THEIR Oxy access token. Call it
   * when they sign in: no deduction can follow from an action that came before the
   * proof. The token is sent once, to this one route, and is not stored.
   */
  async bindIdentity(
    userAccessToken: string,
    options: ReputationRequestOptions = {},
  ): Promise<void> {
    if (!userAccessToken) {
      throw new CrowdSourceReputationInputError('A binding needs the person’s access token.');
    }
    const applicationId = await this.applicationId;
    await this.asPerson(userAccessToken).request<unknown>({
      method: 'PUT',
      path: `/v1/me/reputation/bindings/${encodeURIComponent(applicationId)}`,
      idempotencyKey: `reputation-binding.${digestOf(applicationId, userAccessToken)}`,
      signal: options.signal,
    });
  }

  /**
   * Oxy's identity service only: what only it knows about a person (under 14, outside
   * the EEA, linked accounts). Any other caller is refused with `403`.
   */
  async reportIdentitySignals(
    userId: string,
    signals: ReputationIdentitySignals,
    options: ReputationRequestOptions = {},
  ): Promise<void> {
    const body = this.input(ReputationIdentitySignalsSchema, signals, 'set of identity signals');
    await this.transport.request<unknown>({
      method: 'PUT',
      path: `/v1/reputation/subjects/${encodeURIComponent(userId)}/identity-signals`,
      body,
      idempotencyKey: `reputation-signals.${digestOf(userId, JSON.stringify(body))}`,
      signal: options.signal,
    });
  }

  /**
   * Oxy's identity service only: a signed, staked vouch it verified, or its
   * withdrawal. Idempotent by `vouchId`.
   */
  async reportVouch(
    vouchId: string,
    vouch: ReputationVouch,
    options: ReputationRequestOptions = {},
  ): Promise<void> {
    const body = this.input(ReputationVouchSchema, vouch, 'vouch');
    await this.transport.request<unknown>({
      method: 'PUT',
      path: `/v1/reputation/vouches/${encodeURIComponent(vouchId)}`,
      body,
      idempotencyKey: `reputation-vouch.${digestOf(vouchId, JSON.stringify(body))}`,
      signal: options.signal,
    });
  }

  /** Refused here so an unknown field, `points` above all, never reaches the network. */
  private input<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((issue) => issue.path.join('.') || issue.message);
      throw new CrowdSourceReputationInputError(`Not a valid ${what}: ${fields.join(', ')}.`);
    }
    return parsed.data;
  }

  private parse<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new CrowdSourceTransportError(`CrowdSource did not answer with ${what}.`, {
        cause: parsed.error,
        retryable: false,
      });
    }
    return parsed.data;
  }
}

function digestOf(...parts: readonly string[]): string {
  return sha256Digest(parts.join('\u0000')).replace('sha256:', '');
}
