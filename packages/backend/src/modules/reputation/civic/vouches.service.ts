import type { ReputationVouch } from '@crowdsource.you/contracts';

import { upsertVouch } from '../../../db/postgres/repositories/reputationCivic';
import { withTransaction } from '../../../db/transaction';
import { ApiError } from '../../../http/apiError';
import type { ServiceCredentialCaller } from '../../tenancy/credential.service';
import { requireRegionEligibleForWrite } from '../region';
import { requireIdentitySource } from './source';

/** Keep the vouch graph as the identity service reports it. Idempotent by vouch id. */
export async function recordVouch(
  caller: ServiceCredentialCaller,
  vouchId: string,
  vouch: ReputationVouch,
): Promise<void> {
  await requireIdentitySource(caller);
  const stored = await withTransaction(async (tx) => {
    // A vouch is data about both ends of it.
    await requireRegionEligibleForWrite(tx, vouch.voucherUserId, vouch.subjectUserId);
    return upsertVouch(tx, {
      vouchId,
      voucherUserId: vouch.voucherUserId,
      subjectUserId: vouch.subjectUserId,
      stake: vouch.stake,
      status: vouch.status,
      vouchedAt: new Date(vouch.vouchedAt),
      endedAt: vouch.endedAt ? new Date(vouch.endedAt) : null,
    });
  });
  if (stored === 'refused') {
    throw new ApiError(
      'conflict',
      'This vouch id names other people or another stake, or the vouch was already slashed.',
    );
  }
}
