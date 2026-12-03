import type { ReputationVouch } from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../../db/postgres/database';
import { upsertVouch } from '../../../db/postgres/repositories/reputationCivic';
import { ApiError } from '../../../http/apiError';
import type { ServiceCredentialCaller } from '../../tenancy/credential.service';
import { requireIdentitySource } from './source';

/** Keep the vouch graph as the identity service reports it. Idempotent by vouch id. */
export async function recordVouch(
  caller: ServiceCredentialCaller,
  vouchId: string,
  vouch: ReputationVouch,
): Promise<void> {
  await requireIdentitySource(caller);
  const stored = await upsertVouch(getPostgresDatabase(), {
    vouchId,
    voucherUserId: vouch.voucherUserId,
    subjectUserId: vouch.subjectUserId,
    stake: vouch.stake,
    status: vouch.status,
    vouchedAt: new Date(vouch.vouchedAt),
    endedAt: vouch.endedAt ? new Date(vouch.endedAt) : null,
  });
  if (stored === 'refused') {
    throw new ApiError(
      'conflict',
      'This vouch id names other people or another stake, or the vouch was already slashed.',
    );
  }
}
