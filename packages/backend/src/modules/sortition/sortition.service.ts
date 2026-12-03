import type { TransactionSession } from '../../db/collections';
import { minimumPanelRound } from '../reputation/civic/source';
import {
  taxonomyFamilyOf,
  type TaxonomyCode,
  type TaxonomyFamily,
} from '@crowdsource.you/contracts';

import { withTransaction } from '../../db/transaction';
import type { TenantContext } from '../../db/tenantScope';
import { getPostgresDatabase } from '../../db/postgres/database';
import {
  findAffinitiesAboveThreshold,
  findReviewerProfilesLinkedToPrincipals,
  findReviewerRelationsForPrincipals,
  recordCoService,
} from '../../db/postgres/repositories/reviewers';
import {
  findAssignmentsForCase,
  findAssignmentsForCaseRevision,
  findAssignmentsForIncident,
} from '../../db/postgres/repositories/sortition';
import { logger } from '../../utils/logger';
import { newPublicId } from '../../utils/identifiers';
import { cases, type CaseDocument } from '../cases/case.collection';
import {
  availabilityScore,
  eligibilityRejection,
  identityRejection,
  type CaseEligibilityCriteria,
  type ExposureFacts,
} from '../reviewer/eligibility';
import { calibrationRecency } from '../reviewer/calibration';
import { rereadJurorIdentity } from '../reviewer/reviewer.service';
import { issueControlCases } from '../controls/controlCases';
import type { ReviewPool } from '../triage/triage';
import {
  affinityPairKey,
  reviewerProfiles,
  type ReviewerProfileDocument,
} from '../reviewer/reviewer.collection';
import { assignments, type AssignmentDocument } from './assignment.collection';
import { mintAssignmentToken } from './assignmentToken';
import { gatherExposure } from './exposure';
import { sampleCandidates } from './candidatePool';
import type { DrawKind } from '../../db/postgres/schema/sortition';
import {
  sortitionDraws,
  SORTITION_RULES_VERSION,
  type DrawCandidate,
  type DrawRejection,
  type DrawSeat,
} from './draw.collection';
import { exclusionFor, MAX_CO_SERVICE, type CaseParties } from './exclusions';
import {
  MAX_PANEL_ROUND,
  panelRoundFor,
  panelSpecFor,
  satisfiesSlot,
  SLOT_TYPES,
  type PanelSpec,
  type SlotType,
} from './panelSpec';
import { encodeSeed, newSortitionSeed } from './seededRandom';
import { selectionWeight } from './selectionWeight';
import {
  drawPanel,
  type PanelDrawOutcome,
  type PanelRefusalReason,
  type SeatedReviewer,
  type WeightedCandidate,
} from './weightedSampling';

/**
 * The Sortition Service (§8.5) — assembling a jury for a case.
 *
 * Everything the plan asks for in one sequence: gather the eligible pool, remove
 * everybody entangled with the case, draw a seed, sample by slot with weights,
 * PERSIST the seed and the candidate snapshot, and only then issue temporary
 * assignments. The order at the end is not stylistic. A draw whose seed is
 * written after the panel is a draw somebody could have re-rolled; here the
 * record is written first and the assignments join it in the same transaction,
 * so a panel without its own audit record cannot exist.
 *
 * ## Refusing is a feature
 *
 * `openPanel` returns a refusal rather than a small panel. The system this
 * replaces has no minimum-pool guard: it opens whatever it can and the result
 * expires, which is why twenty of twenty-one civic validation requests in
 * production expired without a single vote. A panel below its own threshold
 * cannot decide anything — it only consumes the case's clock while reporting
 * progress — so refusing is both more honest and more recoverable. The refusal
 * is recorded with its reason and its counts, and the case stays where it was,
 * and the worker asks for it again later (`drawRetry.ts`).
 *
 * ## How much a draw costs
 *
 * Counted rather than estimated, for an initial draw on a case with no incident
 * and no incumbents — nine reads at most:
 *
 *   1. the case;
 *   2. the panel's existing seats;
 *   3. prior jurors on the case (+1 more when it belongs to an incident);
 *   4. declared relations against the case's principals;
 *   5. participants who are also reviewers, for the subject and cluster checks;
 *   6. the candidate window (+1 when it wraps past zero);
 *   7. open and recent assignments across the sampled candidates;
 *   8. high-affinity pairs within the sampled set.
 *
 * A replacement adds one more, for the incumbents' profiles. NONE of them is per
 * candidate, and every one is indexed. §8.8 warns that the civic selector runs
 * about ten sequential round trips PER CANDIDATE over an unordered `limit(500)`;
 * the shape here is constant in the size of the reviewer population and linear
 * only in the sample size, which is configuration.
 */

/** How long a reviewer has to accept and complete an assignment (§8.7). */
export const ASSIGNMENT_TTL_HOURS = 24;

const HOUR_MS = 60 * 60 * 1000;

export interface PanelSeatSummary {
  readonly reviewerId: string;
  readonly assignmentId: string;
  readonly slotType: SlotType;
  readonly filledAs: SlotType;
}

export type PanelOutcome =
  | {
      readonly status: 'drawn';
      readonly drawId: string;
      readonly seats: readonly PanelSeatSummary[];
    }
  | {
      readonly status: 'refused';
      readonly drawId: string;
      readonly reason: PanelRefusalReason | 'legal_pool';
      readonly slot?: SlotType;
      readonly eligibleCount: number;
    };

/** The case facts a draw is a function of. Derived, never supplied. */
interface CaseFacts {
  readonly criteria: CaseEligibilityCriteria;
  /** The single family a specialist slot is about, when the case has one. */
  readonly specialistFamily: TaxonomyFamily | null;
}

/**
 * What the case is about, in the terms eligibility is expressed in.
 *
 * The specialist family is the STRICTEST family present rather than the most
 * common one, for the same reason `triage.ts` takes the strictest route: a case
 * carrying nine spam allegations and one child-safety allegation needs a
 * child-safety specialist. `null` when the case alleges nothing that maps to a
 * family, which makes specialist slots unfillable — correctly, since there is
 * nothing to specialise in.
 */
function caseFactsOf(stored: CaseDocument): CaseFacts {
  const families = [
    ...new Set(stored.allegationCodes.map((code) => taxonomyFamilyOf(code as TaxonomyCode))),
  ];

  const primary = stored.contentSnapshot.resources.find(
    (resource) => resource.id === stored.primaryResourceId,
  );
  const language =
    primary?.language ??
    stored.contentSnapshot.resources.find((resource) => resource.language !== undefined)
      ?.language ??
    null;

  if (stored.sensitivityClass === null) {
    throw new Error(`Case '${stored.caseId}' has not been triaged; it has no sensitivity class.`);
  }

  return {
    criteria: {
      families,
      language,
      sensitivity: stored.sensitivityClass,
    },
    // Sorted so the choice is deterministic rather than dependent on the order
    // allegations happened to merge in.
    specialistFamily: families.length === 0 ? null : [...families].sort()[0],
  };
}

/** Everybody already seated on this panel, whatever state their seat is in. */
async function panelAssignments(
  caseId: string,
  caseRevision: number,
): Promise<AssignmentDocument[]> {
  return (await findAssignmentsForCaseRevision(
    getPostgresDatabase(),
    caseId,
    caseRevision,
  )) as AssignmentDocument[];
}

/**
 * §8.5's parties, in four queries.
 *
 * Never one query per candidate. The whole set is assembled once and the
 * exclusion predicate then runs in memory over the sample, which is the
 * difference between a draw that costs the same at ten million profiles and one
 * that does not.
 */
async function gatherParties(stored: CaseDocument): Promise<CaseParties> {
  const subjectPrincipalIds = new Set(
    stored.contentSnapshot.principals
      .map((principal) => principal.externalPrincipalId)
      .filter((id): id is string => id !== undefined),
  );

  const principalIds = [...subjectPrincipalIds];

  const [onThisCase, onThisIncident, relations, participants] = await Promise.all([
    findAssignmentsForCase(getPostgresDatabase(), stored.caseId) as Promise<AssignmentDocument[]>,
    stored.incidentId === null
      ? Promise.resolve<AssignmentDocument[]>([])
      : (findAssignmentsForIncident(getPostgresDatabase(), stored.incidentId) as Promise<
          AssignmentDocument[]
        >),
    principalIds.length === 0
      ? Promise.resolve([])
      : findReviewerRelationsForPrincipals(
          getPostgresDatabase(),
          stored.applicationId,
          principalIds,
        ),
    principalIds.length === 0
      ? Promise.resolve<ReviewerProfileDocument[]>([])
      : (findReviewerProfilesLinkedToPrincipals(
          getPostgresDatabase(),
          stored.applicationId,
          principalIds,
        ) as Promise<ReviewerProfileDocument[]>),
  ]);

  return {
    applicationId: stored.applicationId,
    subjectPrincipalIds,
    reporterFingerprints: new Set(stored.reporterFingerprints),
    priorJurorIds: new Set(
      [...onThisCase, ...onThisIncident].map((assignment) => assignment.reviewerId),
    ),
    partyRiskClusterIds: new Set(
      participants
        .map((participant) => participant.riskClusterId)
        .filter((cluster): cluster is string => cluster !== null),
    ),
    relatedReviewerIds: new Set(relations.map((relation) => relation.reviewerId)),
  };
}

/**
 * §8.5's high-affinity pairs, restricted to the people who could actually be
 * drawn together.
 *
 * One query over the sampled set rather than the whole affinity collection: a
 * pair matters only if both halves are in this draw.
 */
async function gatherAffinity(
  reviewerIds: readonly string[],
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const blocked = new Map<string, Set<string>>();
  if (reviewerIds.length < 2) return blocked;

  const pairs = await findAffinitiesAboveThreshold(
    getPostgresDatabase(),
    reviewerIds,
    MAX_CO_SERVICE,
  );

  const link = (from: string, to: string): void => {
    const set = blocked.get(from) ?? new Set<string>();
    set.add(to);
    blocked.set(from, set);
  };

  for (const pair of pairs) {
    link(pair.reviewerIdA, pair.reviewerIdB);
    link(pair.reviewerIdB, pair.reviewerIdA);
  }

  return blocked;
}

/** Which slot classes this profile could fill for this case. */
function eligibleSlotsFor(
  profile: ReviewerProfileDocument,
  facts: CaseFacts,
  family: TaxonomyFamily | null,
): SlotType[] {
  const slotFacts = {
    state: profile.state,
    reliability: reliabilityFor(profile, facts),
    completedReviewCount: profile.completedReviewCount,
    specialistCategories: profile.specialistCategories,
  };
  return SLOT_TYPES.filter((slot) => satisfiesSlot(slot, slotFacts, family));
}

/**
 * The reliability that counts for this case.
 *
 * The MINIMUM across the families alleged, not the mean. A reviewer who is
 * excellent on spam and poor on harassment should not fill a reliable slot on a
 * case that alleges both — averaging would let a strong score in an unrelated
 * family carry them onto a panel they are not ready for. A family with no
 * measurement contributes 0, which is the honest value: nobody has measured it.
 */
function reliabilityFor(profile: ReviewerProfileDocument, facts: CaseFacts): number {
  if (facts.criteria.families.length === 0) return 0;
  return facts.criteria.families.reduce(
    (lowest, family) => Math.min(lowest, profile.reliabilityByCategory[family] ?? 0),
    1,
  );
}

const IDLE_EXPOSURE: ExposureFacts = {
  openAssignments: 0,
  reviewsToday: 0,
  sensitiveReviewsInWindow: 0,
};

interface PreparedPool {
  readonly candidates: readonly WeightedCandidate[];
  readonly rejections: readonly DrawRejection[];
  readonly sampledCount: number;
  readonly profiles: ReadonlyMap<string, ReviewerProfileDocument>;
  readonly exposure: ReadonlyMap<string, ExposureFacts>;
}

/** Samples, filters and weights the pool. Pure once the queries have returned. */
async function preparePool(
  facts: CaseFacts,
  parties: CaseParties,
  now: Date,
): Promise<PreparedPool> {
  const sample = await sampleCandidates(facts.criteria, now);
  const exposure = await gatherExposure(
    sample.profiles.map((profile) => profile.reviewerId),
    now,
  );

  const candidates: WeightedCandidate[] = [];
  const rejections: DrawRejection[] = [];

  for (const profile of sample.profiles) {
    const carrying = exposure.get(profile.reviewerId) ?? IDLE_EXPOSURE;

    const ineligible = eligibilityRejection(profile, facts.criteria, carrying, now);
    if (ineligible !== null) {
      rejections.push({ reviewerId: profile.reviewerId, reason: ineligible });
      continue;
    }

    const excluded = exclusionFor(profile, parties);
    if (excluded !== null) {
      rejections.push({ reviewerId: profile.reviewerId, reason: excluded });
      continue;
    }

    const reliability = reliabilityFor(profile, facts);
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
      eligibleSlots: eligibleSlotsFor(profile, facts, facts.specialistFamily),
    });
  }

  return {
    candidates,
    rejections,
    sampledCount: sample.sampledCount,
    profiles: new Map(sample.profiles.map((profile) => [profile.reviewerId, profile])),
    exposure,
  };
}

type ConfirmedDraw = Pick<PreparedPool, 'candidates' | 'rejections'> & {
  readonly outcome: PanelDrawOutcome;
};

/**
 * Draws, and asks Oxy about everybody picked before any of them is seated.
 *
 * The stored answer that put them in the sample may be days old. Anybody Oxy now
 * refuses leaves the pool with the reason recorded, and the same seed draws again
 * over what is left, so the snapshot written afterwards still replays to the
 * panel that was seated. An unreachable Oxy throws: nobody is drawn unconfirmed,
 * and the outbox asks again.
 */
async function drawConfirmedPanel(
  pool: PreparedPool,
  incumbentIds: ReadonlySet<string>,
  draw: (candidates: readonly WeightedCandidate[]) => PanelDrawOutcome,
): Promise<ConfirmedDraw> {
  let candidates = pool.candidates;
  const rejections: DrawRejection[] = [...pool.rejections];
  const confirmed = new Set<string>();

  for (;;) {
    const outcome = draw(candidates);
    if (!outcome.ok) return { outcome, candidates, rejections };

    const unconfirmed = outcome.seats
      .map((seat) => seat.reviewerId)
      .filter((reviewerId) => !incumbentIds.has(reviewerId) && !confirmed.has(reviewerId));
    const answers = await Promise.all(
      unconfirmed.map(async (reviewerId) => {
        const profile = pool.profiles.get(reviewerId);
        if (!profile) throw new Error(`Drawn reviewer '${reviewerId}' was not in the sample.`);
        return { reviewerId, reason: identityRejection(await rereadJurorIdentity(profile)) };
      }),
    );

    const refused = new Set<string>();
    for (const { reviewerId, reason } of answers) {
      if (reason === null) confirmed.add(reviewerId);
      else {
        refused.add(reviewerId);
        rejections.push({ reviewerId, reason });
      }
    }
    if (refused.size === 0) return { outcome, candidates, rejections };
    candidates = candidates.filter((candidate) => !refused.has(candidate.reviewerId));
  }
}

/** The incumbents of a panel, as the draw needs to see them. */
async function seatedIncumbents(
  panel: readonly AssignmentDocument[],
  facts: CaseFacts,
): Promise<SeatedReviewer[]> {
  const serving = panel.filter(
    (assignment) => assignment.status !== 'recused' && assignment.status !== 'expired',
  );
  if (serving.length === 0) return [];

  const profiles = await reviewerProfiles.find({
    reviewerId: { $in: serving.map((assignment) => assignment.reviewerId) },
  });
  const byId = new Map(profiles.map((profile) => [profile.reviewerId, profile]));

  return serving.map((assignment) => {
    const profile = byId.get(assignment.reviewerId);
    return {
      reviewerId: assignment.reviewerId,
      slotType: assignment.slotType,
      filledAs: assignment.filledAs,
      reliability: profile ? reliabilityFor(profile, facts) : 0,
      riskClusterId: profile?.riskClusterId ?? null,
      community: profile?.communityLocale ?? null,
    };
  });
}

export interface OpenPanelInput {
  readonly context: TenantContext;
  readonly caseId: string;
  readonly kind: DrawKind;
  /** For a replacement: the slot the departing juror held. */
  readonly slots?: readonly SlotType[];
  /** For an expansion: the round to reach. Defaults to the current one. */
  readonly round?: number;
  /**
   * A fixed seed. Only a test supplies one — production always draws a fresh
   * CSPRNG seed, because a seed anybody can choose is a panel anybody can pick.
   */
  readonly seed?: Buffer;
}

/**
 * Draws a panel for a case, or refuses.
 *
 * The transaction covers the draw record, the assignments, the case's state and
 * the affinity counters, which is what makes a replayed event safe: either all
 * of it happened or none of it did, and the unique index on
 * `caseId + reviewerId + caseRevision` rejects a second attempt to seat the same
 * person.
 */
export async function openPanel(input: OpenPanelInput): Promise<PanelOutcome> {
  const { context, caseId, kind } = input;
  const now = new Date();

  const stored = await cases.findOne(context, { caseId });
  if (!stored) {
    throw new Error(`Sortition was asked for case '${caseId}', which this tenant does not own.`);
  }
  const reviewPool = stored.reviewPool;
  if (reviewPool === null) {
    throw new Error(`Case '${caseId}' has no review pool; it has not been triaged.`);
  }

  const drawId = newPublicId('sortitionDraw');

  /**
   * §7.5 row 1: material routed to the legal pool is never delivered to a jury.
   *
   * Recorded as a refused draw rather than silently skipped, because "no panel
   * was ever opened for this case" and "this case is waiting for a specialist
   * team under legal protocol" look identical from the outside otherwise, and
   * only one of them is correct.
   */
  if (reviewPool === 'legal') {
    await recordRefusal({
      drawId,
      stored,
      pool: 'legal',
      round: input.round ?? 1,
      kind,
      panelSpecId: 'none.legal',
      slots: [],
      seed: encodeSeed(newSortitionSeed()),
      candidates: [],
      rejections: [],
      sampledCount: 0,
      reason: 'legal_pool',
      now,
    });
    return { status: 'refused', drawId, reason: 'legal_pool', eligibleCount: 0 };
  }

  const panel = await panelAssignments(stored.caseId, stored.currentRevision);
  /**
   * §9.9: every revision past the first exists because an appeal created it, so
   * the revision number IS the appeal flag — derived here rather than passed in,
   * because a caller that could pass `false` for an appeal revision would draw
   * §9.4's forbidden panel of three, and every draw for the revision (initial,
   * replacement, expansion, replay) has to agree about which ladder it is on.
   */
  const appeal = stored.currentRevision > 1;
  // A personhood audit never opens with fewer than five jurors.
  const round =
    input.round ??
    Math.max(
      await minimumPanelRound(stored.applicationId, stored.subjectType),
      currentRound(reviewPool, panel, kind, appeal),
    );
  if (round > MAX_PANEL_ROUND) {
    throw new Error(`Case '${caseId}' cannot expand past round ${MAX_PANEL_ROUND} (§8.6).`);
  }

  const spec = panelSpecFor(reviewPool, round, appeal);
  const facts = caseFactsOf(stored);
  const parties = await gatherParties(stored);
  const incumbents = await seatedIncumbents(panel, facts);
  const slots = input.slots ?? slotsStillToFill(spec, incumbents);

  if (slots.length === 0) {
    throw new Error(`Case '${caseId}' has no seat to fill at round ${round}.`);
  }

  const pool = await preparePool(facts, parties, now);
  const affinityBlocked = await gatherAffinity([
    ...pool.candidates.map((candidate) => candidate.reviewerId),
    ...incumbents.map((seat) => seat.reviewerId),
  ]);

  /**
   * §8.5's order, and the only order that is auditable: the seed is drawn here
   * and written below BEFORE any assignment exists. Everything the draw depends
   * on is already fixed by this point.
   */
  const seed = input.seed ?? newSortitionSeed();
  const incumbentIds = new Set(incumbents.map((seat) => seat.reviewerId));
  const { outcome, candidates, rejections } = await drawConfirmedPanel(
    pool,
    incumbentIds,
    (remaining) =>
      drawPanel({ spec, candidates: remaining, seed, slots, incumbents, affinityBlocked }),
  );

  const snapshot: DrawCandidate[] = candidates.map((candidate) => ({
    reviewerId: candidate.reviewerId,
    selectionWeight: candidate.selectionWeight,
    reliability: candidate.reliability,
    eligibleSlots: candidate.eligibleSlots,
    riskClusterId: candidate.riskClusterId,
    community: candidate.community,
  }));

  if (!outcome.ok) {
    await recordRefusal({
      drawId,
      stored,
      pool: reviewPool,
      round,
      kind,
      panelSpecId: spec.panelSpecId,
      slots,
      seed: encodeSeed(seed),
      candidates: snapshot,
      rejections,
      sampledCount: pool.sampledCount,
      reason: outcome.reason,
      now,
    });

    logger.warn(
      {
        caseId,
        drawId,
        reason: outcome.reason,
        slot: outcome.slot,
        eligibleCount: snapshot.length,
        sampledCount: pool.sampledCount,
      },
      'Sortition refused to open a panel',
    );

    return {
      status: 'refused',
      drawId,
      reason: outcome.reason,
      ...(outcome.slot ? { slot: outcome.slot } : {}),
      eligibleCount: snapshot.length,
    };
  }

  const drawn = outcome.seats.filter((seat) => !incumbentIds.has(seat.reviewerId));

  const issued = drawn.map((seat) => ({
    seat,
    assignmentId: newPublicId('assignment'),
    token: mintAssignmentToken(),
  }));

  const selected: DrawSeat[] = issued.map((entry) => ({
    reviewerId: entry.seat.reviewerId,
    slotType: entry.seat.slotType,
    filledAs: entry.seat.filledAs,
    assignmentId: entry.assignmentId,
  }));

  await withTransaction(async (session) => {
    await sortitionDraws.insertOne(
      {
        drawId,
        organizationId: stored.organizationId,
        applicationId: stored.applicationId,
        caseId: stored.caseId,
        caseRevision: stored.currentRevision,
        pool: reviewPool,
        round,
        kind,
        panelSpecId: spec.panelSpecId,
        rulesVersion: SORTITION_RULES_VERSION,
        seed: encodeSeed(seed),
        requestedSlots: [...slots],
        candidateSnapshot: snapshot,
        rejections: [...rejections],
        selected,
        sampledCount: pool.sampledCount,
        eligibleCount: snapshot.length,
        status: 'drawn',
        refusalReason: null,
        drawnAt: now,
        createdAt: now,
        updatedAt: now,
      },
      session,
    );

    for (const entry of issued) {
      await assignments.insertOne(
        {
          assignmentId: entry.assignmentId,
          organizationId: stored.organizationId,
          applicationId: stored.applicationId,
          caseId: stored.caseId,
          caseRevision: stored.currentRevision,
          drawId,
          incidentId: stored.incidentId,
          reviewerId: entry.seat.reviewerId,
          slotType: entry.seat.slotType,
          filledAs: entry.seat.filledAs,
          status: 'offered',
          tokenHash: entry.token.tokenHash,
          sensitivityClass: facts.criteria.sensitivity,
          offeredAt: now,
          acceptedAt: null,
          expiresAt: new Date(now.getTime() + ASSIGNMENT_TTL_HOURS * HOUR_MS),
          completedAt: null,
          recusalReason: null,
          replacementAssignmentId: null,
          createdAt: now,
          updatedAt: now,
        },
        session,
      );
    }

    await bumpAffinities(outcome.seats, now, session);

    /**
     * The case moves to `awaiting_review` only from a state that has not
     * already moved past it. A replacement draw for a case somebody is already
     * reviewing must not drag its lifecycle backwards.
     *
     * `appealed` is on the list because §9.9's second revision starts there: the
     * previous decision has been superseded and a fresh panel is being drawn, so
     * the case genuinely is awaiting review again. Without it a revision-2 panel
     * would be seated on a case still reporting itself as under appeal.
     */
    await cases.updateOne(
      context,
      { caseId, status: { $in: ['triaged', 'escalated', 'appealed'] } },
      { set: { status: 'awaiting_review', updatedAt: now } },
      session,
    );
  });

  await issueControlCases({
    drawId,
    seed,
    jurors: issued.map((entry) => {
      const profile = pool.profiles.get(entry.seat.reviewerId);
      if (!profile) throw new Error(`Drawn reviewer '${entry.seat.reviewerId}' was not sampled.`);
      return {
        profile,
        slotType: entry.seat.slotType,
        filledAs: entry.seat.filledAs,
        exposure: pool.exposure.get(entry.seat.reviewerId) ?? IDLE_EXPOSURE,
      };
    }),
    language: facts.criteria.language,
    families: facts.criteria.families,
    offeredAt: now,
    ttlMs: ASSIGNMENT_TTL_HOURS * HOUR_MS,
  });

  return {
    status: 'drawn',
    drawId,
    seats: issued.map((entry) => ({
      reviewerId: entry.seat.reviewerId,
      assignmentId: entry.assignmentId,
      slotType: entry.seat.slotType,
      filledAs: entry.seat.filledAs,
    })),
  };
}

/**
 * The round this panel is at, from the seats it already has.
 *
 * `panelRoundFor` is shared with consensus, which needs the same answer to pick
 * §8.6's threshold: a second implementation that disagreed by one would either
 * expand a panel that is already full or hold a full panel to the previous
 * round's threshold.
 */
function currentRound(
  pool: ReviewPool,
  panel: readonly AssignmentDocument[],
  kind: DrawKind,
  appeal: boolean,
): number {
  const seated = panel.filter(
    (assignment) => assignment.status !== 'recused' && assignment.status !== 'expired',
  ).length;

  const reached = panelRoundFor(pool, seated, appeal);
  return kind === 'expansion' ? Math.min(MAX_PANEL_ROUND, reached + 1) : reached;
}

/** The slots of `spec` that nobody is sitting in. */
function slotsStillToFill(
  spec: PanelSpec,
  incumbents: readonly SeatedReviewer[],
): readonly SlotType[] {
  const remaining = [...spec.slots];
  for (const seat of incumbents) {
    const index = remaining.indexOf(seat.slotType);
    if (index >= 0) remaining.splice(index, 1);
  }
  return remaining;
}

/**
 * §8.5's affinity counters, incremented for every pair on the finished panel.
 *
 * Both the newly drawn and the incumbents, because affinity is about who SAT
 * TOGETHER — a replacement who joins two people who always serve together has
 * served with both of them.
 */
async function bumpAffinities(
  seats: readonly SeatedReviewer[],
  now: Date,
  session: TransactionSession,
): Promise<void> {
  for (let left = 0; left < seats.length; left += 1) {
    for (let right = left + 1; right < seats.length; right += 1) {
      const a = seats[left].reviewerId;
      const b = seats[right].reviewerId;
      await recordCoService(session, affinityPairKey(a, b), a < b ? a : b, a < b ? b : a, now);
    }
  }
}

interface RefusalRecord {
  readonly drawId: string;
  readonly stored: CaseDocument;
  readonly pool: ReviewPool;
  readonly round: number;
  readonly kind: DrawKind;
  readonly panelSpecId: string;
  readonly slots: readonly SlotType[];
  readonly seed: string;
  readonly candidates: readonly DrawCandidate[];
  readonly rejections: readonly DrawRejection[];
  readonly sampledCount: number;
  readonly reason: PanelRefusalReason | 'legal_pool';
  readonly now: Date;
}

/**
 * Writes the record of a draw that produced no panel.
 *
 * Outside a transaction, on purpose: there is no domain write to be atomic
 * with, and a refusal that failed to record because a transaction aborted would
 * leave exactly the silence this is meant to break.
 */
async function recordRefusal(record: RefusalRecord): Promise<void> {
  await sortitionDraws.insertOne({
    drawId: record.drawId,
    organizationId: record.stored.organizationId,
    applicationId: record.stored.applicationId,
    caseId: record.stored.caseId,
    caseRevision: record.stored.currentRevision,
    pool: record.pool,
    round: record.round,
    kind: record.kind,
    panelSpecId: record.panelSpecId,
    rulesVersion: SORTITION_RULES_VERSION,
    seed: record.seed,
    requestedSlots: [...record.slots],
    candidateSnapshot: [...record.candidates],
    rejections: [...record.rejections],
    selected: [],
    sampledCount: record.sampledCount,
    eligibleCount: record.candidates.length,
    status: 'refused',
    refusalReason: record.reason,
    drawnAt: record.now,
    createdAt: record.now,
    updatedAt: record.now,
  });
}

/**
 * Re-runs a persisted draw and reports whether it reproduces (§16.3).
 *
 * The audit entry point, and the reason the snapshot stores weights and
 * eligible slots rather than only ids: everything `drawPanel` reads is in the
 * record, so this needs no access to the reviewer profiles as they are today —
 * which is essential, because they will have changed.
 */
export async function replayDraw(drawId: string): Promise<readonly string[] | null> {
  const record = await sortitionDraws.findOne({ drawId });
  if (record?.status !== 'drawn') return null;

  const panel = await assignments.find({
    caseId: record.caseId,
    caseRevision: record.caseRevision,
  });
  const drawnHere = new Set(record.selected.map((seat) => seat.reviewerId));
  // What each earlier seat looked like is in the snapshot of the draw that
  // seated it; this record's own snapshot does not hold the incumbents.
  const earlier = new Map<string, DrawCandidate>();
  for (const draw of await sortitionDraws.find({
    caseId: record.caseId,
    caseRevision: record.caseRevision,
  })) {
    for (const candidate of draw.candidateSnapshot) earlier.set(candidate.reviewerId, candidate);
  }
  const incumbents: SeatedReviewer[] = panel
    .filter(
      (assignment) => assignment.drawId !== record.drawId && !drawnHere.has(assignment.reviewerId),
    )
    .map((assignment) => {
      const seen =
        record.candidateSnapshot.find(
          (candidate) => candidate.reviewerId === assignment.reviewerId,
        ) ?? earlier.get(assignment.reviewerId);
      return {
        reviewerId: assignment.reviewerId,
        slotType: assignment.slotType,
        filledAs: assignment.filledAs,
        reliability: seen?.reliability ?? 1,
        riskClusterId: seen?.riskClusterId ?? null,
        community: seen?.community ?? null,
      };
    });

  const outcome = drawPanel({
    // The revision on the record is what says which ladder the draw was on, for
    // the same reason `openPanel` derives it: an audit that replayed an appeal
    // panel against the first-instance specification would report a mismatch
    // that says nothing about the draw.
    spec: panelSpecFor(record.pool, record.round, record.caseRevision > 1),
    candidates: record.candidateSnapshot.map((candidate) => ({
      reviewerId: candidate.reviewerId,
      selectionWeight: candidate.selectionWeight,
      reliability: candidate.reliability,
      riskClusterId: candidate.riskClusterId ?? null,
      community: candidate.community ?? null,
      eligibleSlots: candidate.eligibleSlots,
    })),
    seed: Buffer.from(record.seed, 'hex'),
    slots: record.requestedSlots,
    incumbents,
    affinityBlocked: new Map(),
  });

  if (!outcome.ok) return null;
  const incumbentIds = new Set(incumbents.map((seat) => seat.reviewerId));
  return outcome.seats
    .filter((seat) => !incumbentIds.has(seat.reviewerId))
    .map((seat) => seat.reviewerId);
}
