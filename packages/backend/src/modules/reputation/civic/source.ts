import { getPostgresDatabase } from '../../../db/postgres/database';
import { readReputationSettings } from '../../../db/postgres/repositories/reputationSettings';
import { ApiError } from '../../../http/apiError';
import type { ServiceCredentialCaller } from '../../tenancy/credential.service';

/**
 * Oxy's identity service is the ONE application Trust & Safety names in
 * `reputation_settings`. It alone reports what only it can verify, and the cases it
 * files are the civic ones. With none named, there is no identity source.
 */

export async function isIdentitySource(applicationId: string): Promise<boolean> {
  const { identitySourceApplicationId } = await readReputationSettings(getPostgresDatabase());
  return identitySourceApplicationId === applicationId;
}

export async function requireIdentitySource(caller: ServiceCredentialCaller): Promise<void> {
  if (
    caller.authority !== 'first_party' ||
    !(await isIdentitySource(caller.tenant.applicationId))
  ) {
    throw new ApiError('forbidden', 'This application is not the identity source.');
  }
}

/** A personhood audit: the identity source asking a jury whether a profile is a real person. */
export async function isPersonhoodAudit(
  applicationId: string,
  subjectType: string,
): Promise<boolean> {
  return subjectType === 'identity.profile' && (await isIdentitySource(applicationId));
}

/**
 * The smallest panel round for a case. A personhood audit can take points from
 * vouchers, and that needs five jurors, so it never opens with three.
 */
export async function minimumPanelRound(
  applicationId: string,
  subjectType: string,
): Promise<number> {
  return (await isPersonhoodAudit(applicationId, subjectType)) ? 2 : 1;
}
