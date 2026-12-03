import type { ReputationIdentitySignals } from '@crowdsource.you/contracts';

import { findSubject } from '../../db/postgres/repositories/reputation';
import { markInsideEea } from '../../db/postgres/repositories/reputationRegion';
import { readReputationSettings } from '../../db/postgres/repositories/reputationSettings';
import {
  replaceAccountLinks,
  setIdentityBits,
} from '../../db/postgres/repositories/reputationTrust';
import { withTransaction } from '../../db/transaction';
import type { ServiceCredentialCaller } from '../tenancy/credential.service';
import { requireIdentitySource } from './civic/source';
import { regionAllows } from './gates';
import { eligiblePeople, regionNotEligible } from './region';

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
 *
 * This is where a person's region is resolved, and the region gate applies to it
 * too. While the EEA is closed, a signal about somebody inside it stores nothing:
 * "inside" only switches an existing record off, and a signal that leaves residency
 * unresolved is refused. A link to somebody who may not be processed is not kept.
 */
export async function ingestIdentitySignals(
  caller: ServiceCredentialCaller,
  userId: string,
  signals: ReputationIdentitySignals,
): Promise<void> {
  await requireIdentitySource(caller);
  await withTransaction(async (tx) => {
    const settings = await readReputationSettings(tx);
    const outsideEea = signals.outsideEea ?? (await findSubject(tx, userId))?.outsideEea ?? false;
    if (!regionAllows(settings, { outsideEea })) {
      if (signals.outsideEea === undefined) throw regionNotEligible();
      await markInsideEea(tx, userId);
      return;
    }
    await setIdentityBits(tx, userId, {
      ...(signals.underFourteen === undefined ? {} : { noDeductions: signals.underFourteen }),
      ...(signals.outsideEea === undefined ? {} : { outsideEea: signals.outsideEea }),
    });
    if (signals.linkedUserIds !== undefined) {
      const eligible = await eligiblePeople(tx, signals.linkedUserIds);
      await replaceAccountLinks(
        tx,
        userId,
        signals.linkedUserIds.filter((id) => eligible.has(id)),
      );
    }
  });
}
