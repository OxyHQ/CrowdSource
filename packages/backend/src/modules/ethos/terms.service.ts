import type { EthosTerms } from '@crowdsource.you/contracts';

import { insertEthosStaffAudit } from '../../db/postgres/repositories/ethosSettings';
import { upsertTenantTerms } from '../../db/postgres/repositories/ethosTrust';
import { withTransaction } from '../../db/transaction';
import { ApiError } from '../../http/apiError';
import { newPublicId } from '../../utils/identifiers';
import { applications } from '../tenancy/tenancy.collections';
import { refuseThirdPartyPurposes } from './access';

/**
 * Record the signed API terms and DPA of a third-party application, with the
 * purposes it declared. Only an Oxy administrator does this; it is what makes a
 * Ethos credential issuable. Terms exist for third parties alone, so a purpose
 * reserved to Oxy's own services (`housing`) cannot be declared in them.
 */
export async function recordTenantTerms(
  applicationId: string,
  terms: EthosTerms,
  actor: { readonly oxyUserId: string; readonly roles: readonly string[] },
  now: Date = new Date(),
): Promise<void> {
  if (!(await applications.findOne({ applicationId }))) {
    throw new ApiError('not_found', 'No such application.');
  }
  refuseThirdPartyPurposes(terms.purposes, 'invalid_request');
  await withTransaction(async (tx) => {
    await upsertTenantTerms(tx, {
      applicationId,
      apiTermsVersion: terms.apiTermsVersion,
      dpaVersion: terms.dpaVersion,
      signedAt: new Date(terms.signedAt),
      signerName: terms.signerName,
      signerEmail: terms.signerEmail,
      purposes: [...new Set(terms.purposes)].sort(),
      recordedByOxyUserId: actor.oxyUserId,
    });
    await insertEthosStaffAudit(tx, {
      staffAuditId: newPublicId('auditEvent'),
      action: 'staff.ethos.terms.recorded',
      actorOxyUserId: actor.oxyUserId,
      roles: [...actor.roles],
      applicationId,
      occurredAt: now,
    });
  });
}
