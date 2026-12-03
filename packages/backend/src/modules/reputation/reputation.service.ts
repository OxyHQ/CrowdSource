import type {
  ReputationAward,
  ReputationBalance,
  ReputationBalanceSummary,
  ReputationBreakdown,
  ReputationInfluenceContext,
  ReputationInfluenceResult,
  ReputationReporter,
} from '@crowdsource.you/contracts';

import {
  countByApplicationSince,
  countByUserAndSourceSince,
  countPaying,
  eraseReputationSubject,
  findBalance,
  findBySourceEvent,
  findEarned,
  findReversalOf,
  findSubject,
  findTransactionById,
  hasActiveSince,
  insertTransaction,
  ledgerLinesOf,
  lockKeys,
  markReversed,
  pageTransactions,
  setVerifiedFromLedger,
  upsertBalance,
  type ReputationErasureCounts,
} from '../../db/postgres/repositories/reputation';
import { isUniqueViolation } from '@oxy.so/db';

import { getPostgresDatabase } from '../../db/postgres/database';
import type {
  ReputationBalanceRow,
  ReputationTransactionRow,
} from '../../db/postgres/schema/reputation';
import type { PgHandle, PgTransactionHandle } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { ApiError } from '../../http/apiError';
import { newPublicId } from '../../utils/identifiers';
import {
  mayProduceGlobalReputationEffects,
  applicationTrustFor,
} from '../trust/applicationTrust.service';
import { raiseAnomaly } from './anomaly';
import { ACTIVE_CATALOG, findRule, requiresDecision, type CatalogRule } from './catalog';
import { deriveBalance } from './balance';
import {
  ANOMALY_APPLICATION_ROWS_PER_HOUR,
  ANOMALY_PERSON_ROWS_PER_SOURCE_PER_DAY,
  APPEAL_WINDOW_DAYS,
  PERSONHOOD_VERIFIED_ACTION,
} from './constants';
import { requireJuryDecision } from './decisionAuthority';

/**
 * The reputation ledger.
 *
 * Moved from Oxy Trust (`services/reputation.service.ts`), V1 half. The model is
 * unchanged: an append-only ledger, a balance that is a pure function of it, and
 * corrections as compensating reversals, never edits.
 *
 * What differs from where it came from, and why:
 *
 *  - **One transaction does everything.** The award, its limits, the balance
 *    recomputation and the verification fact commit together.
 *  - **The idempotency index is the arbiter.** The insert is
 *    `ON CONFLICT DO NOTHING` and a lost race reads the winner, rather than a
 *    read-then-write that two retries could both pass.
 *  - **A reused key with a different payload is a 409**, as everywhere else in this
 *    API (§10.5), not a silent answer with somebody else's row.
 *  - **The ledger enforces its own limits** (lifetime, daily, per actor, once per
 *    pair), under advisory locks, rather than each application counting. An award
 *    past a limit is RECORDED at zero points with the reason, so a retry is still
 *    idempotent and the person can see why.
 *  - **A deduction needs a jury decision**, and a gain that is not objectively
 *    verifiable does too (`decisionAuthority.ts`).
 *  - **A self-claim earns nothing**, and an application that is not trusted cannot
 *    move anyone's points at all.
 *  - **A read never writes.** A missing balance is derived on the fly.
 */

export interface Reporter {
  /** The tenant, from the credential. Never from a body. */
  readonly tenant: TenantContext;
  readonly credentialId: string;
  readonly authority: ReputationReporter;
}

export interface AwardOutcome {
  readonly transaction: ReputationTransactionRow;
  /** `false` when the idempotency key had already been used. */
  readonly created: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The words a person reads when a limit stopped a row paying. */
const LIMIT_REASONS = {
  perPersonLifetime: 'The lifetime limit for this action was reached; no points were awarded.',
  perPersonPerDay: 'The daily limit for this action was reached; no points were awarded.',
  perActorPerDay:
    'The daily limit for what one person can award was reached; no points were awarded.',
  oncePerActorPerPerson:
    'This person has already been credited by the same person for this action; no points were awarded.',
} as const;

const SELF_CLAIM_REASON =
  'Reported by the person it is about. A self-reported action does not earn points.';

/** The catalog, as the rules endpoint serves it. */
export function activeRules(): { version: number; rules: readonly CatalogRule[] } {
  return { version: ACTIVE_CATALOG.version, rules: ACTIVE_CATALOG.rules };
}

/**
 * Report an action. The figures come from the rule; the caller says only what
 * happened and shows the evidence.
 */
export async function awardReputation(
  reporter: Reporter,
  award: ReputationAward,
  now: Date = new Date(),
): Promise<AwardOutcome> {
  const rule = findRule(award.ruleId);
  if (!rule) {
    throw new ApiError('invalid_request', 'Unknown reputation rule.', { ruleId: award.ruleId });
  }
  if (rule.reportableBy === 'first_party' && reporter.authority !== 'first_party') {
    throw new ApiError('forbidden', 'This action can be reported only by an Oxy service.', {
      ruleId: award.ruleId,
    });
  }
  // §11.13, §16.2: an application that has not been trusted cannot move a global
  // figure. Refused, not recorded at zero: an unverified tenant has no business
  // writing rows into a person's ledger at all.
  if (!mayProduceGlobalReputationEffects(await applicationTrustFor(reporter.tenant))) {
    throw new ApiError('forbidden', 'This application cannot yet produce reputation effects.');
  }

  const needsDecision = requiresDecision(rule);
  if (needsDecision) {
    if (!award.decisionId) {
      throw new ApiError(
        'invalid_request',
        'This action needs the decisionId of a jury decision.',
        {
          ruleId: award.ruleId,
        },
      );
    }
    await requireJuryDecision(reporter.tenant, award.decisionId, { deduction: rule.points < 0 });
  } else if (award.decisionId) {
    throw new ApiError('invalid_request', 'This action is automatic and takes no decisionId.', {
      ruleId: award.ruleId,
    });
  }

  const { applicationId, organizationId } = reporter.tenant;
  const outcome = await writeAward<AwardOutcome & { stopped?: Stop['limit'] }>(async (tx) => {
    const existing = await findBySourceEvent(tx, applicationId, award.sourceEventId);
    if (existing) return replayOf(existing, award);

    if (rule.cooldownInMinutes > 0) {
      const since = new Date(now.getTime() - rule.cooldownInMinutes * 60_000);
      if (await hasActiveSince(tx, award.userId, rule.ruleId, since)) {
        throw new ApiError('conflict', 'This action is on cooldown. Try again later.', {
          ruleId: rule.ruleId,
        });
      }
    }

    // Serialise everything a limit counts. A limit is a read then a write.
    const limits = rule.limits;
    const locks: string[] = [];
    if (rule.oncePerUser || limits?.perPersonLifetime || limits?.perPersonPerDay) {
      locks.push(`person:${award.userId}:${rule.ruleId}`);
    }
    if (award.actorId && (limits?.perActorPerDay || limits?.oncePerActorPerPerson)) {
      locks.push(`actor:${award.actorId}:${rule.ruleId}`);
      locks.push(`pair:${award.actorId}:${award.userId}:${rule.ruleId}`);
    }
    if (locks.length > 0) await lockKeys(tx, locks);

    if (rule.oncePerUser) {
      const earned = await findEarned(tx, award.userId, rule.ruleId);
      if (earned) return { transaction: earned, created: false };
    }

    const stopped = await stoppedBy(tx, rule, award, now);
    const pays = stopped === null;
    const points = pays ? rule.points : 0;

    const inserted = await insertTransaction(tx, {
      id: newPublicId('reputationTransaction'),
      userId: award.userId,
      points,
      ruleId: rule.ruleId,
      rulesVersion: ACTIVE_CATALOG.version,
      category: rule.category,
      applicationId,
      credentialId: reporter.credentialId,
      sourceEventId: award.sourceEventId,
      sourceActionType: award.sourceActionType ?? null,
      targetEntityId: award.targetEntityId ?? null,
      targetEntityType: award.targetEntityType ?? null,
      status: 'active',
      reason: stopped?.reason ?? rule.description,
      decisionId: award.decisionId ?? null,
      evidenceKind: award.evidence.kind,
      evidenceReference: award.evidence.reference,
      evidenceDigest: award.evidence.digest ?? null,
      appealableUntil: points < 0 ? new Date(now.getTime() + APPEAL_WINDOW_DAYS * DAY_MS) : null,
      createdByUserId: award.actorId ?? null,
      sourceGroupId: organizationId,
    });
    if (!inserted) {
      // A concurrent retry took the slot between our read and our insert. The
      // index decided; read the winner on this connection (a DO NOTHING conflict
      // does not abort the transaction).
      const winner = await findBySourceEvent(tx, applicationId, award.sourceEventId);
      /* v8 ignore next -- a conflict on the key means the winning row exists. */
      if (!winner)
        throw new Error('A reputation award conflicted on its key and cannot be read back.');
      return replayOf(winner, award);
    }

    if (rule.ruleId === PERSONHOOD_VERIFIED_ACTION && pays) {
      await setVerifiedFromLedger(tx, award.userId, true);
    }
    await recalculateBalance(tx, award.userId, now);
    return { transaction: inserted, created: true, stopped: stopped?.limit };
  });

  // Alerts read the committed state and never change the outcome.
  if (outcome.created) await raiseAlerts(reporter.tenant, award, outcome.stopped, now);
  return { transaction: outcome.transaction, created: outcome.created };
}

interface Stop {
  readonly limit: keyof typeof LIMIT_REASONS | 'self_claim';
  readonly reason: string;
}

/** Whether something stops this award from paying, and why. Counts PAYING rows only. */
async function stoppedBy(
  tx: PgTransactionHandle,
  rule: CatalogRule,
  award: ReputationAward,
  now: Date,
): Promise<Stop | null> {
  // A person cannot vouch for, endorse or attest themselves into points.
  if (award.actorId !== undefined && award.actorId === award.userId) {
    return { limit: 'self_claim', reason: SELF_CLAIM_REASON };
  }
  // Only a gain is capped. A deduction stops at the jury decision and the cap of
  // 50, never at a repetition limit: repeat offences stay at full price.
  if (rule.points <= 0) return null;

  const limits = rule.limits;
  if (!limits) return null;
  const dayAgo = new Date(now.getTime() - DAY_MS);

  if (
    limits.perPersonLifetime !== undefined &&
    (await countPaying(tx, { ruleId: rule.ruleId, userId: award.userId })) >=
      limits.perPersonLifetime
  ) {
    return { limit: 'perPersonLifetime', reason: LIMIT_REASONS.perPersonLifetime };
  }
  if (
    limits.perPersonPerDay !== undefined &&
    (await countPaying(tx, { ruleId: rule.ruleId, userId: award.userId, since: dayAgo })) >=
      limits.perPersonPerDay
  ) {
    return { limit: 'perPersonPerDay', reason: LIMIT_REASONS.perPersonPerDay };
  }
  if (award.actorId !== undefined) {
    if (
      limits.perActorPerDay !== undefined &&
      (await countPaying(tx, { ruleId: rule.ruleId, actorId: award.actorId, since: dayAgo })) >=
        limits.perActorPerDay
    ) {
      return { limit: 'perActorPerDay', reason: LIMIT_REASONS.perActorPerDay };
    }
    if (
      limits.oncePerActorPerPerson &&
      (await countPaying(tx, {
        ruleId: rule.ruleId,
        actorId: award.actorId,
        userId: award.userId,
      })) > 0
    ) {
      return { limit: 'oncePerActorPerPerson', reason: LIMIT_REASONS.oncePerActorPerPerson };
    }
  }
  return null;
}

async function raiseAlerts(
  tenant: TenantContext,
  award: ReputationAward,
  stopped: Stop['limit'] | undefined,
  now: Date,
): Promise<void> {
  const db = getPostgresDatabase();
  const { applicationId, organizationId } = tenant;
  if (stopped === 'self_claim') {
    raiseAnomaly({ kind: 'self_claim', applicationId, ruleId: award.ruleId });
  } else if (stopped) {
    raiseAnomaly({ kind: 'limit_reached', applicationId, ruleId: award.ruleId, limit: stopped });
  }
  const rowsLastHour = await countByApplicationSince(
    db,
    applicationId,
    new Date(now.getTime() - 60 * 60_000),
  );
  if (rowsLastHour === ANOMALY_APPLICATION_ROWS_PER_HOUR) {
    raiseAnomaly({
      kind: 'application_velocity',
      applicationId,
      rowsLastHour,
      threshold: ANOMALY_APPLICATION_ROWS_PER_HOUR,
    });
  }
  const rowsLastDay = await countByUserAndSourceSince(
    db,
    award.userId,
    organizationId,
    new Date(now.getTime() - DAY_MS),
  );
  if (rowsLastDay === ANOMALY_PERSON_ROWS_PER_SOURCE_PER_DAY) {
    raiseAnomaly({
      kind: 'person_source_velocity',
      applicationId,
      rowsLastDay,
      threshold: ANOMALY_PERSON_ROWS_PER_SOURCE_PER_DAY,
    });
  }
}

/**
 * `withTransaction`, with the one unique violation that is an answer rather than a
 * failure: one decision may justify at most one change to one person under one
 * rule, so a second use of it is a 409, not a 500.
 */
async function writeAward<T>(operation: (tx: PgTransactionHandle) => Promise<T>): Promise<T> {
  try {
    return await withTransaction(operation);
  } catch (error: unknown) {
    if (isUniqueViolation(error, 'reputation_transactions_decision_user_rule_key')) {
      throw new ApiError(
        'conflict',
        'This decision has already changed this person\u2019s points under this rule.',
      );
    }
    throw error;
  }
}

/** A retry of the same award answers with the first row; a different award on the key is a 409. */
function replayOf(existing: ReputationTransactionRow, award: ReputationAward): AwardOutcome {
  if (existing.userId !== award.userId || existing.ruleId !== award.ruleId) {
    throw new ApiError('conflict', 'This sourceEventId was already used for a different award.');
  }
  return { transaction: existing, created: false };
}

export interface ReviewInput {
  /** The principal whose policy-driven action reversed it. Null when automatic. */
  readonly reviewedByUserId: string | null;
  /** Why, in words the person can read. */
  readonly reason: string;
  /** The jury decision behind a reversal that TAKES points away. A restoring one needs none. */
  readonly decisionId?: string;
}

/**
 * Reverse a transaction: mark the original `reversed` and append a compensating
 * `active` row with negated points that names it. Never deletes, and the pair nets
 * to zero. Idempotent: reversing what is already reversed returns the existing pair.
 *
 * A reversal that restores points (it undoes a deduction) needs nothing but a
 * reason. One that takes points away is a subtraction like any other and needs the
 * decision behind it. There is deliberately no HTTP route to this: it is written
 * only by policy-driven code, because nobody reverses a person's standing by hand.
 */
export async function reverseTransaction(
  transactionId: string,
  review: ReviewInput,
  now: Date = new Date(),
): Promise<{ original: ReputationTransactionRow; reversal: ReputationTransactionRow }> {
  return withTransaction(async (tx) => {
    const original = await findTransactionById(tx, transactionId);
    if (!original) throw new ApiError('not_found', 'No such transaction.');
    if (original.reversedTransactionId) {
      throw new ApiError('conflict', 'A reversal cannot itself be reversed.');
    }
    if (original.points > 0 && !review.decisionId) {
      throw new ApiError('invalid_request', 'Taking points away needs the decision behind it.');
    }

    const flipped = await markReversed(tx, original.id, {
      reviewedByUserId: review.reviewedByUserId,
      reviewedAt: now,
      reason: review.reason,
    });
    if (!flipped) {
      const existing = await findReversalOf(tx, original.id);
      /* v8 ignore next -- a reversed original always has its reversal. */
      if (!existing) throw new Error('A reversed reputation transaction has no reversal.');
      return { original, reversal: existing };
    }

    const reversal = await insertTransaction(tx, {
      id: newPublicId('reputationTransaction'),
      userId: original.userId,
      points: -original.points,
      ruleId: original.ruleId,
      rulesVersion: original.rulesVersion,
      sourceWeight: original.sourceWeight,
      sourceWeightVersion: original.sourceWeightVersion,
      dailyDecay: original.dailyDecay,
      perSourceDecay: original.perSourceDecay,
      sourceGroupId: original.sourceGroupId,
      sourceContext: original.sourceContext,
      category: original.category,
      applicationId: original.applicationId,
      credentialId: original.credentialId,
      sourceActionType: original.sourceActionType,
      targetEntityId: original.targetEntityId,
      targetEntityType: original.targetEntityType,
      status: 'active',
      reversedTransactionId: original.id,
      causedBy: original.causedBy,
      depth: original.depth,
      reason: review.reason,
      decisionId: review.decisionId ?? null,
      createdByUserId: review.reviewedByUserId,
      reviewedByUserId: review.reviewedByUserId,
      reviewedAt: now,
    });
    /* v8 ignore next -- the reversal carries no source key, so it cannot collide. */
    if (!reversal) throw new Error('A reputation reversal collided with an existing key.');

    if (original.ruleId === PERSONHOOD_VERIFIED_ACTION && original.points > 0) {
      await setVerifiedFromLedger(tx, original.userId, false);
    }
    await recalculateBalance(tx, original.userId, now);
    return { original: flipped, reversal };
  });
}

/* -------------------------------------------------------------------------- */
/*  The balance                                                               */
/* -------------------------------------------------------------------------- */

/** Recompute and persist one person's balance. Inside the caller's transaction. */
export async function recalculateBalance(
  tx: PgTransactionHandle,
  userId: string,
  now: Date = new Date(),
): Promise<ReputationBalanceRow> {
  const lines = await ledgerLinesOf(tx, userId);
  const subject = await findSubject(tx, userId);
  return upsertBalance(tx, userId, deriveBalance(lines, subject?.verified === true, now));
}

type BalanceView = Omit<ReputationBalanceRow, 'createdAt'>;

/**
 * A person's balance. The cached row when there is one; otherwise derived on the
 * fly from the ledger and NOT written, so a `GET` can never create state, and a
 * person with no history reads as a plain `new` with zero.
 */
export async function getBalance(
  userId: string,
  db: PgHandle = getPostgresDatabase(),
  now: Date = new Date(),
): Promise<BalanceView> {
  const cached = await findBalance(db, userId);
  if (cached) return cached;
  const lines = await ledgerLinesOf(db, userId);
  const subject = await findSubject(db, userId);
  return { userId, ...deriveBalance(lines, subject?.verified === true, now), updatedAt: now };
}

export function toSummary(balance: BalanceView): ReputationBalanceSummary {
  return { userId: balance.userId, total: balance.total, trustTier: balance.trustTier };
}

/** The subject's own view, with the platform's internal judgements about them. */
export function toFullBalance(balance: BalanceView): ReputationBalance {
  const breakdown: ReputationBreakdown = {
    content: balance.breakdownContent,
    social: balance.breakdownSocial,
    trust: balance.breakdownTrust,
    moderation: balance.breakdownModeration,
    physical: balance.breakdownPhysical,
    penalties: balance.breakdownPenalties,
  };
  return {
    ...toSummary(balance),
    positive: balance.positive,
    negative: balance.negative,
    breakdown,
    influence: {
      defaultWeight: balance.influenceDefaultWeight,
      reportWeight: balance.influenceReportWeight,
      moderationWeight: balance.influenceModerationWeight,
      rankingFeedbackWeight: balance.influenceRankingFeedbackWeight,
    },
    reliability: {
      accurateReports: balance.reliabilityAccurateReports,
      rejectedReports: balance.reliabilityRejectedReports,
      reportAccuracyScore: balance.reliabilityReportAccuracyScore,
      abuseScore: balance.reliabilityAbuseScore,
    },
    recalculatedAt: balance.recalculatedAt.toISOString(),
    updatedAt: balance.updatedAt.toISOString(),
  };
}

/** The weight on one axis. `default` is the base trust weight. */
export async function getInfluence(
  userId: string,
  context: ReputationInfluenceContext,
): Promise<ReputationInfluenceResult> {
  const influence = toFullBalance(await getBalance(userId)).influence;
  const weight = {
    default: influence.defaultWeight,
    report: influence.reportWeight,
    moderation: influence.moderationWeight,
    ranking: influence.rankingFeedbackWeight,
  }[context];
  return { context, weight, influence };
}

export async function listTransactions(userId: string, limit: number, offset: number) {
  return pageTransactions(getPostgresDatabase(), userId, limit, offset);
}

/** Erase one person's reputation on `account.deleted`. */
export function eraseReputation(
  tx: PgTransactionHandle,
  userId: string,
): Promise<ReputationErasureCounts> {
  return eraseReputationSubject(tx, userId);
}
