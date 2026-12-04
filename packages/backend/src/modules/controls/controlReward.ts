import { getPostgresDatabase } from '../../db/postgres/database';
import { findReviewerProfilesByIds } from '../../db/postgres/repositories/reviewers';
import { readReputationSettings } from '../../db/postgres/repositories/reputationSettings';
import { findRule } from '../reputation/catalog';
import { eligiblePeople } from '../reputation/region';
import { awardReputation, catalogInForce } from '../reputation/reputation.service';
import { CONTROL_TENANT } from './controlTenant';

/**
 * Good jury work raises reputation: a juror whose vote matched a control case is
 * reported to the ledger as `juror_vote_accurate`, through the same catalog-priced
 * path as every other award.
 *
 * Control cases only. Voting with a panel majority earns nothing, and a wrong
 * answer costs nothing: no points are taken without a jury decision about that
 * person.
 *
 * Nothing here turns scoring on. While the ledger is off, scoring is not active,
 * the catalog in force has no such rule (before v6 takes effect) or the juror is
 * in a closed region, nothing is written and nothing is kept to replay later.
 */
export const CONTROL_REWARD_RULE = 'juror_vote_accurate';

export async function rewardAccurateControl(
  reviewerId: string,
  /** Random per answer, so a ledger row never points at which case was the control. */
  reference: string,
  now: Date = new Date(),
): Promise<void> {
  const db = getPostgresDatabase();
  const settings = await readReputationSettings(db);
  if (!settings.ledgerEnabled || !settings.active) return;
  const rule = findRule(catalogInForce(settings, now), CONTROL_REWARD_RULE);
  if (!rule) return;

  const [juror] = await findReviewerProfilesByIds(db, [reviewerId]);
  if (!juror?.accountActive) return;
  if (!(await eligiblePeople(db, [juror.oxyUserId])).has(juror.oxyUserId)) return;

  await awardReputation(
    { tenant: CONTROL_TENANT, credentialId: 'internal:controls', authority: 'first_party' },
    {
      userId: juror.oxyUserId,
      ruleId: rule.ruleId,
      sourceEventId: `control.juror.${reference}`,
      evidence: { kind: 'signed_event', reference },
    },
    now,
  );
}
