import {
  AidConsentSchema,
  AidReviewSchema,
  AID_CONSENT_VERSION,
  type AidAppealRequest,
  type AidConsent,
  type AidReview,
  type AidReviewRequest,
} from '@crowdsource.you/contracts';
import type { z } from 'zod';

import { sha256Digest } from './digest.js';
import { CrowdSourceTransportError } from './errors.js';
import type { Transport } from './transport.js';

/**
 * Aid reviews (`docs/architecture/aid-reviews.md`): a person asks a jury to look
 * again at a denial of aid.
 *
 * Every call here is made FOR THE APPLICANT. Build the client with
 * `crowdSourceForOxyService(oxy, { actingFor: { accountId: applicantUserId } })`
 * (oxy ADR 0066); CrowdSource refuses a call that names nobody, and any caller
 * that is not an Oxy service. There is no applicant field to fill in.
 *
 * The material is the denial reason, the need criteria applied and the activity
 * the applicant chose to submit. There is no field for a name, a handle, a
 * profile, a photo or any reputation figure, and the texts must not carry one
 * either.
 */

export interface AidReviewRequestOptions {
  readonly signal?: AbortSignal;
}

function digestOf(...parts: readonly string[]): string {
  return sha256Digest(JSON.stringify(parts)).replace('sha256:', '');
}

export class AidReviews {
  private readonly transport: Transport;

  constructor(transport: Transport) {
    this.transport = transport;
  }

  /** Records the applicant's consent. Required before a review can be opened. */
  async consent(options: AidReviewRequestOptions = {}): Promise<AidConsent> {
    return this.parse(
      AidConsentSchema,
      await this.transport.request<unknown>({
        method: 'POST',
        path: '/v1/aid-reviews/consents',
        body: { consentVersion: AID_CONSENT_VERSION, accepted: true },
        // A retry returns the applicant's open consent rather than a second one.
        idempotencyKey: `aid-consent.${AID_CONSENT_VERSION}`,
        signal: options.signal,
      }),
      'a consent',
    );
  }

  /** Opens a review. A retry with the same `externalReviewId` returns it. */
  async open(review: AidReviewRequest, options: AidReviewRequestOptions = {}): Promise<AidReview> {
    return this.parse(
      AidReviewSchema,
      await this.transport.request<unknown>({
        method: 'POST',
        path: '/v1/aid-reviews',
        body: review,
        idempotencyKey: `aid-review.${digestOf(review.externalReviewId)}`,
        signal: options.signal,
      }),
      'an aid review',
    );
  }

  /** The review with the decision in force and its statement of reasons. */
  async get(aidReviewId: string, options: AidReviewRequestOptions = {}): Promise<AidReview> {
    return this.parse(
      AidReviewSchema,
      await this.transport.request<unknown>({
        method: 'GET',
        path: `/v1/aid-reviews/${encodeURIComponent(aidReviewId)}`,
        signal: options.signal,
      }),
      'an aid review',
    );
  }

  /** The applicant's appeal to a new jury, once, within the appeal window. */
  async appeal(
    aidReviewId: string,
    appeal: AidAppealRequest = {},
    options: AidReviewRequestOptions = {},
  ): Promise<AidReview> {
    return this.parse(
      AidReviewSchema,
      await this.transport.request<unknown>({
        method: 'POST',
        path: `/v1/aid-reviews/${encodeURIComponent(aidReviewId)}/appeal`,
        body: appeal,
        idempotencyKey: `aid-appeal.${digestOf(aidReviewId)}`,
        signal: options.signal,
      }),
      'an aid review',
    );
  }

  private parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new CrowdSourceTransportError(`CrowdSource did not answer with ${what}.`, {
        retryable: false,
      });
    }
    return parsed.data;
  }
}
