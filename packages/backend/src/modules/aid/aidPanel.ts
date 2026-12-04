import { AID_DECIDING_VOTES, AID_PANEL_SIZE } from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../db/postgres/database';
import {
  insertAidAssignments,
  insertAidDraw,
  listAidAssignments,
  listAidDraws,
  type AidAssignmentRow,
} from '../../db/postgres/repositories/aidJury';
import { findReviewerProfileByOxyUserId } from '../../db/postgres/repositories/reviewers';
import { findAidReview } from '../../db/postgres/repositories/scoped/aid';
import { withTenant } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { newPublicId } from '../../utils/identifiers';
import { logger } from '../../utils/logger';
import { appendOutboxEvent, OUTBOX_EVENT_TYPES } from '../outbox/outbox.collection';
import { calibrationRecency } from '../reviewer/calibration';
import {
  availabilityScore,
  eligibilityRejection,
  type CaseEligibilityCriteria,
  type ExposureFacts,
} from '../reviewer/eligibility';
import type { ReviewerProfileDocument } from '../reviewer/reviewer.collection';
import { bumpAffinities, gatherAffinity } from '../sortition/affinity';
import { mintAssignmentToken } from '../sortition/assignmentToken';
import { sampleCandidates } from '../sortition/candidatePool';
import { drawConfirmedPanel, type DrawPool } from '../sortition/confirmedDraw';
import type { DrawRejection } from '../sortition/draw.collection';
import { SORTITION_RULES_VERSION } from '../sortition/rulesVersion';
import { gatherExposure } from '../sortition/exposure';
import { satisfiesSlot, SLOT_TYPES, type PanelSpec, type SlotType } from '../sortition/panelSpec';
import { encodeSeed, newSortitionSeed } from '../sortition/seededRandom';
import { selectionWeight } from '../sortition/selectionWeight';
import {
  drawPanel,
  type SeatedReviewer,
  type WeightedCandidate,
} from '../sortition/weightedSampling';

/**
 * The jury of an aid review: five people, drawn like any jury and asked of Oxy
 * like any juror, from everybody who may judge and reads the language.
 *
 * Its own specification, and the only place three of five decides. The
 * moderation ladders (`sortition/panelSpec.ts`) are not touched by it. An appeal
 * draws a new five that nobody who judged the review before can sit on.
 */
export const AID_PANEL: PanelSpec = Object.freeze({
  panelSpecId: 'aid.panel',
  pool: 'community',
  round: 2,
  slots: Object.freeze<SlotType[]>([
    'reliable_general',
    'reliable_general',
    'reliable_general',
    'intermediate',
    'calibrated_newcomer',
  ]),
  constraints: Object.freeze({
    minReliableCount: 3,
    maxPerRiskCluster: 1,
    maxPerCommunity: AID_DECIDING_VOTES - 1,
  }),
});

/** Longer than a moderation seat's: a case waits on all five. */
export const AID_ASSIGNMENT_TTL_HOURS = 48;

/** How long until a draw that could not fill its seats is tried again. */
export const AID_REDRAW_HOURS = 6;

const HOUR_MS = 60 * 60 * 1000;

/** The seats that count toward a panel: nobody who left it. */
export function servingAidSeats(seats: readonly AidAssignmentRow[]): AidAssignmentRow[] {
  return seats.filter((seat) => ['offered', 'accepted', 'submitted'].includes(seat.status));
}

/**
 * A juror's measured judgement across the families they are measured in. An aid
 * review has no family of its own, and this is the juror's reliability, never
 * anybody's reputation.
 */
function generalReliability(profile: ReviewerProfileDocument): number {
  const values = Object.values(profile.reliabilityByCategory);
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

const IDLE: ExposureFacts = { openAssignments: 0, reviewsToday: 0, sensitiveReviewsInWindow: 0 };

interface AidParties {
  readonly applicantUserId: string;
  readonly applicantClusterId: string | null;
  readonly priorJurorIds: ReadonlySet<string>;
}

async function aidPool(
  criteria: CaseEligibilityCriteria,
  parties: AidParties,
  now: Date,
): Promise<DrawPool> {
  const sample = await sampleCandidates(criteria, now);
  const exposure = await gatherExposure(
    sample.profiles.map((profile) => profile.reviewerId),
    now,
  );
  const candidates: WeightedCandidate[] = [];
  const rejections: DrawRejection[] = [];

  for (const profile of sample.profiles) {
    const carrying = exposure.get(profile.reviewerId) ?? IDLE;
    const ineligible = eligibilityRejection(profile, criteria, carrying, now);
    const excluded =
      profile.oxyUserId === parties.applicantUserId
        ? 'subject_principal'
        : parties.priorJurorIds.has(profile.reviewerId)
          ? 'prior_juror'
          : profile.riskClusterId !== null && profile.riskClusterId === parties.applicantClusterId
            ? 'party_risk_cluster'
            : null;
    const reason = ineligible ?? excluded;
    if (reason !== null) {
      rejections.push({ reviewerId: profile.reviewerId, reason });
      continue;
    }

    const reliability = generalReliability(profile);
    candidates.push({
      reviewerId: profile.reviewerId,
      selectionWeight: selectionWeight({
        categoryReliability: reliability,
        recentCalibration: calibrationRecency(profile.calibrationPassedAt, now),
        personhoodConfidence: profile.personhoodConfidence,
        availabilityScore: availabilityScore(profile, carrying),
      }),
      reliability,
      riskClusterId: profile.riskClusterId,
      community: profile.communityLocale,
      eligibleSlots: SLOT_TYPES.filter((slot) =>
        satisfiesSlot(
          slot,
          {
            state: profile.state,
            reliability,
            completedReviewCount: profile.completedReviewCount,
            specialistCategories: profile.specialistCategories,
          },
          null,
        ),
      ),
    });
  }

  return {
    candidates,
    rejections,
    profiles: new Map(sample.profiles.map((profile) => [profile.reviewerId, profile])),
  };
}

function seatsStillToFill(incumbents: readonly SeatedReviewer[]): SlotType[] {
  const remaining = [...AID_PANEL.slots];
  for (const seat of incumbents) {
    const index = remaining.indexOf(seat.slotType);
    if (index >= 0) remaining.splice(index, 1);
  }
  return remaining;
}

/**
 * Fills whatever seats the review's current jury is missing: all five for a new
 * jury, one for a recusal or an expiry. Safe to run any number of times.
 *
 * A pool too small to fill them is recorded and tried again later, so a review
 * waits visibly and is never decided by fewer than five.
 */
export async function fillAidPanel(
  context: TenantContext,
  aidReviewId: string,
  now: Date = new Date(),
): Promise<'filled' | 'nothing_to_fill' | 'refused'> {
  const db = getPostgresDatabase();
  const review = await withTenant(db, context, (tx) => findAidReview(tx, aidReviewId));
  if (!review || review.status !== 'in_review') return 'nothing_to_fill';

  const everySeat = await listAidAssignments(db, aidReviewId);
  const current = everySeat.filter((seat) => seat.revision === review.revision);
  const serving = servingAidSeats(current);
  if (serving.length >= AID_PANEL_SIZE) return 'nothing_to_fill';

  const language = review.language;
  const criteria: CaseEligibilityCriteria = {
    families: [],
    anyCategory: true,
    language,
    sensitivity: 'standard',
  };

  const draws = await listAidDraws(db, aidReviewId, review.revision);
  const seen = new Map(
    draws.flatMap((draw) =>
      (draw.candidateSnapshot as WeightedCandidate[]).map((c) => [c.reviewerId, c] as const),
    ),
  );
  const incumbents: SeatedReviewer[] = serving.map((seat) => ({
    reviewerId: seat.reviewerId,
    slotType: seat.slotType as SlotType,
    filledAs: seat.filledAs as SlotType,
    reliability: seen.get(seat.reviewerId)?.reliability ?? 1,
    riskClusterId: seen.get(seat.reviewerId)?.riskClusterId ?? null,
    community: seen.get(seat.reviewerId)?.community ?? null,
  }));

  const applicant = await reviewerClusterOf(review.applicantUserId);
  const pool = await aidPool(
    criteria,
    {
      applicantUserId: review.applicantUserId,
      applicantClusterId: applicant,
      priorJurorIds: new Set(everySeat.map((seat) => seat.reviewerId)),
    },
    now,
  );
  const affinityBlocked = await gatherAffinity([
    ...pool.candidates.map((candidate) => candidate.reviewerId),
    ...incumbents.map((seat) => seat.reviewerId),
  ]);
  const seed = newSortitionSeed();
  const slots = seatsStillToFill(incumbents);
  const incumbentIds = new Set(incumbents.map((seat) => seat.reviewerId));
  const { outcome, candidates, rejections } = await drawConfirmedPanel(
    pool,
    incumbentIds,
    (remaining) =>
      drawPanel({
        spec: AID_PANEL,
        candidates: remaining,
        seed,
        slots,
        incumbents,
        affinityBlocked,
      }),
  );

  const drawId = newPublicId('aidDraw');
  const drawn = outcome.ok
    ? outcome.seats.filter((seat) => !incumbentIds.has(seat.reviewerId))
    : [];
  const issued = drawn.map((seat) => ({
    seat,
    assignmentId: newPublicId('aidAssignment'),
    token: mintAssignmentToken(),
  }));
  const kind = current.length === 0 ? 'initial' : 'replacement';
  const tenantKeys = {
    organizationId: review.organizationId,
    applicationId: review.applicationId,
  };

  await withTransaction(async (tx) => {
    await insertAidDraw(tx, {
      drawId,
      ...tenantKeys,
      aidReviewId,
      revision: review.revision,
      kind,
      rulesVersion: SORTITION_RULES_VERSION,
      seed: encodeSeed(seed),
      candidateSnapshot: candidates,
      rejections,
      selected: issued.map((entry) => ({
        reviewerId: entry.seat.reviewerId,
        slotType: entry.seat.slotType,
        filledAs: entry.seat.filledAs,
        assignmentId: entry.assignmentId,
      })),
      status: outcome.ok ? 'drawn' : 'refused',
      refusalReason: outcome.ok ? null : outcome.reason,
      drawnAt: now,
    });
    if (!outcome.ok) {
      await appendOutboxEvent(context, tx, {
        type: OUTBOX_EVENT_TYPES.aidPanelNeeded,
        payload: { aidReviewId },
        availableAt: new Date(now.getTime() + AID_REDRAW_HOURS * HOUR_MS),
      });
      return;
    }
    await insertAidAssignments(
      tx,
      issued.map((entry) => ({
        assignmentId: entry.assignmentId,
        ...tenantKeys,
        aidReviewId,
        revision: review.revision,
        drawId,
        reviewerId: entry.seat.reviewerId,
        slotType: entry.seat.slotType,
        filledAs: entry.seat.filledAs,
        status: 'offered',
        tokenHash: entry.token.tokenHash,
        offeredAt: now,
        expiresAt: new Date(now.getTime() + AID_ASSIGNMENT_TTL_HOURS * HOUR_MS),
      })),
    );
    await bumpAffinities(outcome.seats, now, tx);
  });

  if (!outcome.ok) {
    logger.warn(
      { aidReviewId, drawId, reason: outcome.reason },
      'No panel could be filled for an aid review',
    );
    return 'refused';
  }
  return 'filled';
}

/** The applicant's own coordination cluster, if they are also a reviewer. */
async function reviewerClusterOf(oxyUserId: string): Promise<string | null> {
  const db = getPostgresDatabase();
  const own = await findReviewerProfileByOxyUserId(db, oxyUserId);
  return own?.riskClusterId ?? null;
}
