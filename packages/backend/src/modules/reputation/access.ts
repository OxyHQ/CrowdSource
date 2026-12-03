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
 * party or third. Housing is allowed. Every service read is marked
 * `reviewableByJury`: an adverse decision taken on the figure must offer the person
 * a jury review. There is no anonymous read.
 */

const forbidden = (message: string, reason: string): never => {
  throw new ApiError('forbidden', message, { reason });
};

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
