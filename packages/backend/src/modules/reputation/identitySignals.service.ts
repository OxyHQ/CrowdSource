import type { ReputationIdentitySignals } from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../db/postgres/database';
import { readReputationSettings } from '../../db/postgres/repositories/reputationSettings';
import {
  replaceAccountLinks,
  setIdentityBits,
} from '../../db/postgres/repositories/reputationTrust';
import { withTransaction } from '../../db/transaction';
import { ApiError } from '../../http/apiError';
import type { ServiceCredentialCaller } from '../tenancy/credential.service';

/**
 * The ingestion path for what only Oxy's identity service knows about a person:
 * whether they are under 14 (no deductions apply to them), whether they live outside
 * the EEA (the activation guard), and which other accounts are theirs (independence).
 *
 * Accepted from ONE application only, the one Trust & Safety designated in the
 * settings record, authenticated as a first-party service. Any other application,
 * Oxy's included, is refused: being outside the EEA turns scoring ON for a person,
 * and that must not be something a product can assert about its own users. With no
 * application designated, nobody's signals are accepted and every protection stays
 * at its safe default.
 */
export async function ingestIdentitySignals(
  caller: ServiceCredentialCaller,
  userId: string,
  signals: ReputationIdentitySignals,
): Promise<void> {
  const { identitySourceApplicationId } = await readReputationSettings(getPostgresDatabase());
  if (
    caller.authority !== 'first_party' ||
    identitySourceApplicationId === null ||
    caller.tenant.applicationId !== identitySourceApplicationId
  ) {
    throw new ApiError('forbidden', 'This application is not the identity source.');
  }
  await withTransaction(async (tx) => {
    await setIdentityBits(tx, userId, {
      ...(signals.underFourteen === undefined ? {} : { noDeductions: signals.underFourteen }),
      ...(signals.outsideEea === undefined ? {} : { outsideEea: signals.outsideEea }),
    });
    if (signals.linkedUserIds !== undefined) {
      await replaceAccountLinks(tx, userId, signals.linkedUserIds);
    }
  });
}
