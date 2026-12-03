import {
  REPUTATION_PROHIBITED_PURPOSES,
  ReputationPurposeSchema,
  type ReputationPurpose,
} from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../db/postgres/database';
import { findConsent, findTenantTerms } from '../../db/postgres/repositories/reputationTrust';
import { ApiError } from '../../http/apiError';
import type { ServiceCredentialCaller } from '../tenancy/credential.service';

/**
 * Who may read whose reputation, and for what.
 *
 *  - **The person themselves** reads their own balance in full over an Oxy session
 *    (`/v1/me/reputation`). The person is the session's, never a path.
 *  - **A first-party Oxy service** reads a person's SUMMARY (`total`, `trustTier`).
 *    It follows the same catalog as everybody and gets no weight boost.
 *  - **A third party** reads a person's summary only when ALL of these hold: its
 *    signed terms are recorded; it names a `purpose` it declared in them; and THAT
 *    PERSON consented to THAT application for that purpose.
 *
 * Nobody reads for credit, employment, insurance, immigration or policing, first
 * party or third. Access to housing is prohibited to third parties too (catalog legal
 * rules §1.8, API terms §5): only Oxy's own services may use reputation for it, and
 * `refuseThirdPartyPurposes` is the one place that says so. Every service read is
 * marked `reviewableByJury`: an adverse decision taken on the figure must offer the
 * person a jury review, which is the condition Oxy's own use rests on. There is no
 * anonymous read.
 */

const forbidden = (message: string, reason: string): never => {
  throw new ApiError('forbidden', message, { reason });
};

/**
 * Purposes only a first-party Oxy service may use. First party is the authority Oxy's
 * workload identity proves (`oxyApplicationAuth.ts`), never anything a caller states.
 */
const FIRST_PARTY_ONLY_PURPOSES: readonly ReputationPurpose[] = ['housing'];

/**
 * Refuses a first-party-only purpose to a third party, wherever one could take it on:
 * declaring it in signed terms, being granted consent for it, or naming it on a read.
 * `forbidden` for the application's own request, `invalid_request` for a body that
 * somebody else (staff, the person) submits about it.
 */
export function refuseThirdPartyPurposes(
  purposes: readonly ReputationPurpose[],
  code: 'forbidden' | 'invalid_request',
): void {
  if (purposes.some((purpose) => FIRST_PARTY_ONLY_PURPOSES.includes(purpose))) {
    throw new ApiError(code, 'A third party may never use reputation for access to housing.', {
      reason: 'purpose_prohibited',
    });
  }
}

/** The purpose a caller named, refused outright when it is a prohibited one. */
export function readPurpose(value: unknown): ReputationPurpose | null {
  if (value === undefined) return null;
  if (
    typeof value === 'string' &&
    (REPUTATION_PROHIBITED_PURPOSES as readonly string[]).includes(value)
  ) {
    forbidden('Reputation may never be read for this purpose.', 'purpose_prohibited');
  }
  const parsed = ReputationPurposeSchema.safeParse(value);
  if (!parsed.success)
    throw new ApiError('invalid_request', 'The purpose is not one this API knows.');
  return parsed.data;
}

export async function requireSummaryReadAuthority(
  caller: ServiceCredentialCaller,
  subjectUserId: string,
  purpose: ReputationPurpose | null,
): Promise<void> {
  if (caller.authority === 'first_party') return;
  // Before the stored terms and consent: neither can open what the law closes.
  if (purpose) refuseThirdPartyPurposes([purpose], 'forbidden');
  const db = getPostgresDatabase();
  const { applicationId } = caller.tenant;

  const terms = await findTenantTerms(db, applicationId);
  if (!terms) forbidden('This application has no signed reputation terms.', 'terms_required');
  if (!purpose) forbidden('A third party names the purpose of every read.', 'purpose_required');
  if (!terms?.purposes.includes(purpose as string)) {
    forbidden('This application did not declare this purpose.', 'purpose_not_declared');
  }
  const consent = await findConsent(db, subjectUserId, applicationId);
  if (!consent?.purposes.includes(purpose as string)) {
    forbidden(
      'Reading a person’s reputation needs that person’s consent for this application and purpose.',
      'consent_required',
    );
  }
}
