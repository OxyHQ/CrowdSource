import type { ReputationConsent, ReputationPurpose } from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../db/postgres/database';
import {
  findTenantTerms,
  listConsents,
  revokeConsent,
  upsertConsent,
} from '../../db/postgres/repositories/reputationTrust';
import { ApiError } from '../../http/apiError';
import { refuseThirdPartyPurposes } from './access';

/** A person's consents for third-party applications to read their summary. */

export async function consentsOf(userId: string): Promise<ReputationConsent[]> {
  return (await listConsents(getPostgresDatabase(), userId)).map((row) => ({
    applicationId: row.applicationId,
    purposes: row.purposes as ReputationPurpose[],
    grantedAt: row.grantedAt.toISOString(),
  }));
}

/**
 * Grant, for purposes the application declared in its signed terms and no others: a
 * person cannot be asked to consent to something the application never said it
 * would do. Consent is for third parties alone, and it cannot lift the prohibition
 * on using reputation for access to housing.
 */
export async function grantConsent(
  userId: string,
  applicationId: string,
  purposes: readonly ReputationPurpose[],
  now: Date = new Date(),
): Promise<void> {
  const db = getPostgresDatabase();
  const terms = await findTenantTerms(db, applicationId);
  if (!terms) throw new ApiError('not_found', 'No application of this id reads reputation.');
  refuseThirdPartyPurposes(purposes, 'invalid_request');
  const undeclared = purposes.filter((purpose) => !terms.purposes.includes(purpose));
  if (undeclared.length > 0) {
    throw new ApiError('invalid_request', 'The application did not declare these purposes.', {
      purposes: undeclared.join(', '),
    });
  }
  await upsertConsent(db, userId, applicationId, [...new Set(purposes)].sort(), now);
}

export async function withdrawConsent(
  userId: string,
  applicationId: string,
  now: Date = new Date(),
): Promise<void> {
  if (!(await revokeConsent(getPostgresDatabase(), userId, applicationId, now))) {
    throw new ApiError('not_found', 'There is no consent to withdraw.');
  }
}
