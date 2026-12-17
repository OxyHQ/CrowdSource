import {
  AID_DECIDING_VOTES,
  AID_PANEL_SIZE,
  type AidCriterionFinding,
  type AidOutcome,
  type AidPosition,
  type AidReviewMaterial,
  type AidStatement,
} from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../db/postgres/database';
import { listAidAssignments } from '../../db/postgres/repositories/aidJury';
import {
  findAidReview,
  insertAidDecision,
  listAidDecisions,
  markAidReviewDecided,
} from '../../db/postgres/repositories/scoped/aid';
import { withTenant, withTenantTransaction } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { aidReviewRetentionDueAt } from '../../domain/retention';
import { newPublicId } from '../../utils/identifiers';
import { appendOutboxEvent, OUTBOX_EVENT_TYPES } from '../outbox/outbox.collection';
import { servingAidSeats } from './aidPanel';

/**
 * Counting an aid jury: three of five for one position decides, and only once
 * all five have voted, so no juror's vote is discarded because the result was
 * already known.
 *
 * Without three for any one position the outcome is `inconclusive`, which is
 * never read as the denial being upheld. Moderation thresholds are not here and
 * are not affected.
 */

export interface AidBallot {
  readonly position: AidPosition;
  readonly criteria: readonly { readonly ruleId: string; readonly finding: AidCriterionFinding }[];
}

const OUTCOME_OF: Readonly<Record<AidPosition, AidOutcome>> = Object.freeze({
  uphold_denial: 'denial_upheld',
  overturn_denial: 'denial_overturned',
  insufficient_information: 'insufficient_information',
});

const SUMMARY: Readonly<Record<AidOutcome, (votes: number) => string>> = Object.freeze({
  denial_upheld: (votes) =>
    `${votes} of ${AID_PANEL_SIZE} jurors found that the denial was correct.`,
  denial_overturned: (votes) =>
    `${votes} of ${AID_PANEL_SIZE} jurors found that the denial should be overturned.`,
  insufficient_information: (votes) =>
    `${votes} of ${AID_PANEL_SIZE} jurors found there was not enough information to decide.`,
  inconclusive: () =>
    `The jury of ${AID_PANEL_SIZE} did not reach the ${AID_DECIDING_VOTES} votes any answer needs. The denial has been neither upheld nor overturned.`,
});

/** The finding more than half of these ballots gave a criterion, or `unclear`. */
function agreedFinding(ballots: readonly AidBallot[], ruleId: string): AidCriterionFinding {
  const counts = new Map<AidCriterionFinding, number>();
  for (const ballot of ballots) {
    const finding = ballot.criteria.find((entry) => entry.ruleId === ruleId)?.finding;
    if (finding) counts.set(finding, (counts.get(finding) ?? 0) + 1);
  }
  const [agreed] = [...counts].find(([, votes]) => votes * 2 > ballots.length) ?? [];
  return agreed ?? 'unclear';
}

export function countAidBallots(
  ballots: readonly AidBallot[],
  ruleIds: readonly string[],
): { readonly outcome: AidOutcome; readonly statement: AidStatement } {
  const positions = new Map<AidPosition, AidBallot[]>();
  for (const ballot of ballots) {
    positions.set(ballot.position, [...(positions.get(ballot.position) ?? []), ballot]);
  }
  const [winner] = [...positions].filter(([, votes]) => votes.length >= AID_DECIDING_VOTES);
  const outcome: AidOutcome = winner ? OUTCOME_OF[winner[0]] : 'inconclusive';
  const agreeing = winner ? winner[1] : [];
  const votes = agreeing.length;
  return {
    outcome,
    statement: {
      summary: SUMMARY[outcome](votes),
      panelSize: AID_PANEL_SIZE,
      agreeingVotes: votes,
      criteria: ruleIds.map((ruleId) => ({
        ruleId,
        finding: agreedFinding(winner ? agreeing : ballots, ruleId),
      })),
    },
  };
}

/** Publishes the current jury's decision when all five have voted. Safe to replay. */
export async function decideAidReview(
  context: TenantContext,
  aidReviewId: string,
  now: Date = new Date(),
): Promise<'decided' | 'waiting' | 'already_decided'> {
  const db = getPostgresDatabase();
  const review = await withTenant(db, context, (tx) => findAidReview(tx, aidReviewId));
  if (!review) throw new Error(`Aid review '${aidReviewId}' does not exist for this tenant.`);
  if (review.status !== 'in_review') return 'already_decided';

  const seats = servingAidSeats(
    (await listAidAssignments(db, aidReviewId)).filter((seat) => seat.revision === review.revision),
  );
  const submitted = seats.filter((seat) => seat.status === 'submitted');
  if (submitted.length < AID_PANEL_SIZE) return 'waiting';

  const material = review.material as AidReviewMaterial;
  const { outcome, statement } = countAidBallots(
    submitted.map((seat) => ({
      position: seat.position as AidPosition,
      criteria: seat.findings as AidBallot['criteria'],
    })),
    material.criteria.map((criterion) => criterion.ruleId),
  );

  const aidDecisionId = newPublicId('aidDecision');
  return withTransaction((pooled) =>
    withTenantTransaction(pooled, context, async (tx) => {
      if (!(await markAidReviewDecided(tx, aidReviewId, review.revision, now))) {
        return 'already_decided';
      }
      // The retention clock starts at the FIRST decision's notice, not at an appeal's.
      const earlier = await listAidDecisions(tx, aidReviewId);
      await insertAidDecision(tx, {
        aidDecisionId,
        organizationId: context.organizationId,
        applicationId: context.applicationId,
        aidReviewId,
        revision: review.revision,
        outcome,
        panelSize: statement.panelSize,
        agreeingVotes: statement.agreeingVotes,
        statement,
        publishedAt: now,
      });
      await appendOutboxEvent(context, tx, {
        type: OUTBOX_EVENT_TYPES.aidDecided,
        payload: { aidReviewId, aidDecisionId },
      });
      await appendOutboxEvent(context, tx, {
        type: OUTBOX_EVENT_TYPES.aidRetentionDue,
        payload: { aidReviewId },
        availableAt: aidReviewRetentionDueAt([...earlier, { publishedAt: now, outcome }]),
      });
      return 'decided';
    }),
  );
}
