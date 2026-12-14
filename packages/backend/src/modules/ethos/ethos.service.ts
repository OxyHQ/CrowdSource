import type {
  EthosAward,
  EthosBalance,
  EthosBalanceSummary,
  EthosBreakdown,
  EthosInfluenceContext,
  EthosInfluenceResult,
  EthosReporter,
  EthosRestoration,
  EthosRestorationReason,
} from '@crowdsource.you/contracts';

import {
  countByApplicationSince,
  countByUserAndSourceSince,
  countPaying,
  eraseEthosSubject,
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
  sumPositiveFromSource,
  upsertBalance,
  type EthosErasureCounts,
} from '../../db/postgres/repositories/ethos';
import {
  appliedEffectsBeforeRevision,
  effectsOfPerson,
  eraseConductOfPerson,
  findBindingBefore,
  reverseEffectOfTransaction,
} from '../../db/postgres/repositories/ethosConduct';
import { eraseCivicOfPerson } from '../../db/postgres/repositories/ethosCivic';
import { isUniqueViolation } from '@oxy.so/db';

import { getPostgresDatabase } from '../../db/postgres/database';
import type { EthosBalanceRow, EthosTransactionRow } from '../../db/postgres/schema/ethos';
import type { PgHandle, PgTransactionHandle } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { withTransaction } from '../../db/transaction';
import { ApiError } from '../../http/apiError';
import { isControlTenant } from '../controls/controlTenant';
import { newPublicId } from '../../utils/identifiers';
import {
  mayProduceGlobalEthosEffects,
  applicationTrustFor,
} from '../trust/applicationTrust.service';
import { raiseAnomaly } from './anomaly';
import { findSourceWeight, findTenantTerms } from '../../db/postgres/repositories/ethosTrust';
import {
  readEthosSettings,
  type EthosSettings,
} from '../../db/postgres/repositories/ethosSettings';
import type { EthosReversalBasis } from '../../db/postgres/schema/ethos';
import {
  catalogAt,
  findRule,
  requiresDecision,
  type CatalogFile,
  type CatalogRule,
} from './catalog';
import { priceAward, type PricingContext } from './formula';
import { eligiblePeople, requireRegionEligible } from './region';
import { DAY_MS, findCounterparts, judgeAward, lockKeysFor, type StopKind } from './ledgerRules';
import { deriveBalance } from './balance';
import {
  ANOMALY_APPLICATION_ROWS_PER_HOUR,
  ANOMALY_PERSON_ROWS_PER_SOURCE_PER_DAY,
  APPEAL_WINDOW_DAYS,
  PERSONHOOD_VERIFIED_ACTION,
} from './constants';
import { recordConductEffect, type DecisionFacts } from './conduct/effects.service';
import { requireDecisionAbout } from './decisionAuthority';
import { sourceHasFraudFinding } from './integrity.service';

/**
 * The Ethos ledger.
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
 *  - **The region gate comes before any person's data** (`region.ts`): an award, a
 *    reversal or a read of somebody in a closed region is refused, not recorded.
 */

export interface Reporter {
  /** The tenant, from the credential. Never from a body. */
  readonly tenant: TenantContext;
  readonly credentialId: string;
  readonly authority: EthosReporter;
}

export interface AwardOutcome {
  readonly transaction: EthosTransactionRow;
  /** `false` when the idempotency key had already been used. */
  readonly created: boolean;
}

/** The catalog in force at `now`, as the settings schedule it. */
export function catalogInForce(settings: EthosSettings, now: Date = new Date()): CatalogFile {
  return catalogAt(now, settings.nextCatalogEffectiveFrom);
}

/** Everything about an award that is decided before the ledger transaction. */
async function admit(
  reporter: Reporter,
  award: EthosAward,
  catalog: CatalogFile,
): Promise<{ rule: CatalogRule; decision: DecisionFacts | null }> {
  const rule = findRule(catalog, award.ruleId);
  if (!rule) {
    throw new ApiError('invalid_request', 'Unknown Ethos rule.', { ruleId: award.ruleId });
  }
  const details = { ruleId: rule.ruleId };
  if (rule.reportableBy === 'first_party' && reporter.authority !== 'first_party') {
    throw new ApiError('forbidden', 'This action can be reported only by an Oxy service.', details);
  }
  // §11.13, §16.2: an application that has not been trusted cannot move a global
  // figure. Refused, not recorded at zero: an unverified tenant has no business
  // writing rows into a person's ledger at all. The control tenant is this
  // service itself, not an application: no credential resolves to it.
  if (
    !isControlTenant(reporter.tenant) &&
    !mayProduceGlobalEthosEffects(await applicationTrustFor(reporter.tenant))
  ) {
    throw new ApiError('forbidden', 'This application cannot yet produce Ethos effects.');
  }
  // A fraud finding stops the whole operator, whichever catalog prices.
  if (await sourceHasFraudFinding(reporter.tenant.organizationId)) {
    throw new ApiError('forbidden', 'This application\u2019s operator is under a fraud finding.');
  }
  // A third party is bound by the signed terms; without them it moves nothing,
  // whatever credential it holds.
  if (
    reporter.authority !== 'first_party' &&
    !(await findTenantTerms(getPostgresDatabase(), reporter.tenant.applicationId))
  ) {
    throw new ApiError('forbidden', 'This application has no signed Ethos terms.');
  }
  const refuse = (message: string): never => {
    throw new ApiError('invalid_request', message, details);
  };
  if (rule.requiresActor && !award.actorId)
    refuse('This action names the person who caused it (actorId).');
  if (rule.requiresTarget && !award.targetEntityId) {
    refuse('This action names what it is about (targetEntityId).');
  }
  // Points are never about buying anything, whatever an application calls it.
  if (award.targetEntityType === 'purchase') refuse('Ethos is never about a purchase.');
  if (rule.evidence && !rule.evidence.kinds.includes(award.evidence.kind)) {
    refuse('This kind of evidence is not accepted for this action.');
  }
  const required = rule.attestations ?? [];
  const attested = new Set(award.attestations ?? []);
  if (required.some((a) => !attested.has(a)))
    refuse(`This action must attest: ${required.join(', ')}.`);
  if (attested.size > 0 && required.length === 0) refuse('This action takes no attestations.');

  // Everybody the award names, before anything about any of them is read.
  await requireRegionEligible(
    getPostgresDatabase(),
    award.userId,
    award.actorId,
    award.targetEntityType === 'user' ? award.targetEntityId : null,
  );

  let decision: DecisionFacts | null = null;
  if (requiresDecision(rule)) {
    if (!award.decisionId || !award.caseId) {
      refuse('This action needs the decisionId of a jury decision and the caseId it decided.');
    }
    const verified = await requireDecisionAbout(reporter.tenant, {
      decisionId: award.decisionId as string,
      caseId: award.caseId as string,
      userId: award.userId,
      deduction: rule.points < 0,
      role: rule.subjectRole ?? 'author',
      findingCodes: rule.findingCodes,
    });
    if (rule.points < 0) {
      // No binding proof, no Ethos effect: an application naming an id in its own
      // report is not proof that the person ever used it.
      const binding = await findBindingBefore(
        getPostgresDatabase(),
        reporter.tenant.applicationId,
        award.userId,
        verified.occurredAt,
      );
      if (!binding) {
        throw new ApiError(
          'unprocessable_envelope',
          'No identity binding proves this person used the application when this happened.',
          details,
        );
      }
      decision = verified;
    }
  } else if (award.decisionId || award.caseId) {
    refuse('This action is automatic and takes no decision.');
  }
  return { rule, decision };
}

/** What the formula needs, read inside the award's transaction under its locks. */
async function pricingContext(
  tx: PgTransactionHandle,
  catalog: CatalogFile,
  rule: CatalogRule,
  award: EthosAward,
  sourceGroupId: string,
  now: Date,
): Promise<PricingContext> {
  const generic = catalog.generic;
  if (!generic) return { sourceWeight: 1, priorToday: 0, positiveFromSource: 0 };
  // "Today" is the UTC day: strictly after the last millisecond of yesterday.
  const startOfDay = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 1,
  );
  const weight = await findSourceWeight(
    tx,
    sourceGroupId,
    rule.context as NonNullable<CatalogRule['context']>,
  );
  return {
    sourceWeight: weight ? weight.weight : generic.sourceWeight.newSource,
    priorToday: await countPaying(tx, {
      ruleId: rule.ruleId,
      userId: award.userId,
      since: startOfDay,
    }),
    positiveFromSource: await sumPositiveFromSource(
      tx,
      award.userId,
      sourceGroupId,
      new Date(now.getTime() - generic.perSourceDecay.windowDays * DAY_MS),
    ),
  };
}

function monthsAfter(date: Date, months: number): Date {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}

/**
 * Report an action. The figures come from the catalog and the fixed formula; the
 * caller says only what happened and shows the evidence.
 */
export async function awardEthos(
  reporter: Reporter,
  award: EthosAward,
  now: Date = new Date(),
): Promise<AwardOutcome> {
  const settings = await readEthosSettings(getPostgresDatabase());
  const catalog = catalogInForce(settings, now);
  const { rule, decision } = await admit(reporter, award, catalog);
  const { applicationId, organizationId } = reporter.tenant;
  const weighted = catalog.generic !== undefined;

  const outcome = await writeAward<AwardOutcome & { stopped?: StopKind }>(async (tx) => {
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

    const counterparts = await findCounterparts(tx, rule, award);
    const locks = lockKeysFor(rule, award, counterparts, organizationId, weighted);
    // One incident, one consequence, whatever rule names it; and the repetition count
    // reads this person's strikes, so their deductions queue.
    if (decision) locks.push(`conduct:${award.userId}`);
    if (locks.length > 0) await lockKeys(tx, locks);

    if (rule.oncePerUser) {
      const earned = await findEarned(tx, award.userId, rule.ruleId);
      if (earned) return { transaction: earned, created: false };
    }

    const verdict = await judgeAward(tx, rule, award, counterparts, now);
    const priced = verdict.stop
      ? { points: 0, sourceWeight: 1, sourceWeightVersion: 0, dailyDecay: 1, perSourceDecay: 1 }
      : priceAward(
          catalog,
          rule,
          await pricingContext(tx, catalog, rule, award, organizationId, now),
        );
    const points =
      verdict.deductionRoom === null
        ? priced.points
        : Math.max(priced.points, -verdict.deductionRoom);

    const inserted = await insertTransaction(tx, {
      id: newPublicId('ethosTransaction'),
      userId: award.userId,
      points,
      ruleId: rule.ruleId,
      rulesVersion: catalog.version,
      category: rule.category,
      applicationId,
      credentialId: reporter.credentialId,
      sourceEventId: award.sourceEventId,
      sourceActionType: award.sourceActionType ?? null,
      targetEntityId: award.targetEntityId ?? null,
      targetEntityType: award.targetEntityType ?? null,
      status: 'active',
      reason: verdict.stop?.reason ?? rule.description,
      decisionId: award.decisionId ?? null,
      caseId: award.caseId ?? null,
      attestations: award.attestations ?? null,
      evidenceKind: award.evidence.kind,
      evidenceReference: award.evidence.reference,
      evidenceDigest: award.evidence.digest ?? null,
      appealableUntil: points < 0 ? new Date(now.getTime() + APPEAL_WINDOW_DAYS * DAY_MS) : null,
      expiresAt:
        points < 0 && rule.expiresAfterMonths ? monthsAfter(now, rule.expiresAfterMonths) : null,
      createdByUserId: award.actorId ?? null,
      sourceGroupId: organizationId,
      sourceContext: rule.context ?? null,
      sourceWeight: priced.sourceWeight,
      sourceWeightVersion: priced.sourceWeightVersion,
      dailyDecay: priced.dailyDecay,
      perSourceDecay: priced.perSourceDecay,
      createdAt: now,
      updatedAt: now,
    });
    if (!inserted) {
      // A concurrent retry took the slot between our read and our insert. The
      // index decided; read the winner on this connection (a DO NOTHING conflict
      // does not abort the transaction).
      const winner = await findBySourceEvent(tx, applicationId, award.sourceEventId);
      /* v8 ignore next -- a conflict on the key means the winning row exists. */
      if (!winner) throw new Error('An Ethos award conflicted on its key and cannot be read back.');
      return replayOf(winner, award);
    }

    // A person no deduction applies to gets no strike either.
    if (decision && verdict.stop?.kind !== 'no_deductions') {
      // A later revision of the incident replaces what the earlier one did.
      const effects = await appliedEffectsBeforeRevision(
        tx,
        decision.incidentId,
        decision.revision,
      );
      // Somebody else's earlier effect in a closed region is left as it is.
      const eligible = await eligiblePeople(
        tx,
        effects.map((effect) => effect.userId),
      );
      for (const earlier of effects.filter((effect) => eligible.has(effect.userId))) {
        await reverseWithin(
          tx,
          earlier.transactionId,
          {
            reviewedByUserId: null,
            reason: 'A later decision replaced this one.',
            basis: 'decision',
            decisionId: decision.decisionId,
          },
          now,
        );
      }
      await recordConductEffect(
        tx,
        {
          rule,
          decision,
          userId: award.userId,
          applicationId,
          transactionId: inserted.id,
          points,
        },
        now,
      );
    }

    if (rule.ruleId === PERSONHOOD_VERIFIED_ACTION && verdict.stop === null) {
      await setVerifiedFromLedger(tx, award.userId, true);
    }
    await recalculateBalance(tx, award.userId, now);
    return { transaction: inserted, created: true, stopped: verdict.stop?.kind };
  });

  // Alerts read the committed state and never change the outcome.
  if (outcome.created) await raiseAlerts(reporter.tenant, award, outcome.stopped, now);
  return { transaction: outcome.transaction, created: outcome.created };
}

async function raiseAlerts(
  tenant: TenantContext,
  award: EthosAward,
  stopped: StopKind | undefined,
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
 * The two unique indexes whose violation is an answer. Each is named both ways: the
 * database still carries the name from before the Ethos rename, and the release that
 * renames them runs while this code is serving.
 */
const INCIDENT_KEY = [
  'reputation_conduct_effects_incident_key',
  'ethos_conduct_effects_incident_key',
] as const;
const DECISION_RULE_KEY = [
  'reputation_transactions_decision_user_rule_key',
  'ethos_transactions_decision_user_rule_key',
] as const;

const violates = (error: unknown, names: readonly string[]): boolean =>
  names.some((name) => isUniqueViolation(error, name));

/**
 * `withTransaction`, with the one unique violation that is an answer rather than a
 * failure: one decision may justify at most one change to one person under one
 * rule, so a second use of it is a 409, not a 500.
 */
async function writeAward<T>(operation: (tx: PgTransactionHandle) => Promise<T>): Promise<T> {
  try {
    return await withTransaction(operation);
  } catch (error: unknown) {
    if (violates(error, INCIDENT_KEY)) {
      throw new ApiError(
        'conflict',
        'This incident has already had its consequence for this person.',
      );
    }
    if (violates(error, DECISION_RULE_KEY)) {
      throw new ApiError(
        'conflict',
        'This decision has already changed this person\u2019s points under this rule.',
      );
    }
    throw error;
  }
}

/** A retry of the same award answers with the first row; a different award on the key is a 409. */
function replayOf(existing: EthosTransactionRow, award: EthosAward): AwardOutcome {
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
  /** What kind of reversal this is. See `ETHOS_REVERSAL_BASES`. */
  readonly basis: EthosReversalBasis;
  /** The jury decision behind a `decision` reversal that takes points away. */
  readonly decisionId?: string;
}

/**
 * Reverse a transaction: mark the original `reversed` and append a compensating
 * `active` row with negated points that names it. Never deletes, and the pair nets
 * to zero. Idempotent: reversing what is already reversed returns the existing pair.
 *
 * A reversal that restores points (it undoes a deduction) needs only its reason. One
 * that TAKES points away is a subtraction and needs a jury decision, except the two
 * integrity reversals, which remove points that were never earned (`collusion`,
 * `tenant_fraud`). There is no HTTP route that takes points away.
 */
export async function reverseTransaction(
  transactionId: string,
  review: ReviewInput,
  now: Date = new Date(),
): Promise<{ original: EthosTransactionRow; reversal: EthosTransactionRow }> {
  return withTransaction((tx) => reverseWithin(tx, transactionId, review, now));
}

export async function reverseWithin(
  tx: PgTransactionHandle,
  transactionId: string,
  review: ReviewInput,
  now: Date,
): Promise<{ original: EthosTransactionRow; reversal: EthosTransactionRow }> {
  const original = await findTransactionById(tx, transactionId);
  if (!original) throw new ApiError('not_found', 'No such transaction.');
  await requireRegionEligible(tx, original.userId);
  if (original.reversedTransactionId) {
    throw new ApiError('conflict', 'A reversal cannot itself be reversed.');
  }
  const takes = original.points > 0;
  const integrity = review.basis === 'collusion' || review.basis === 'tenant_fraud';
  if (takes && !integrity && !(review.basis === 'decision' && review.decisionId)) {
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
    if (!existing) throw new Error('A reversed Ethos transaction has no reversal.');
    return { original, reversal: existing };
  }

  // A person the original was ABOUT may since have left the region the ledger serves.
  // Theirs is not written again, and must not stop this person's reversal.
  const aboutClosed =
    original.targetEntityType === 'user' &&
    original.targetEntityId !== null &&
    !(await eligiblePeople(tx, [original.targetEntityId])).has(original.targetEntityId);

  const reversal = await insertTransaction(tx, {
    id: newPublicId('ethosTransaction'),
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
    targetEntityId: aboutClosed ? null : original.targetEntityId,
    targetEntityType: aboutClosed ? null : original.targetEntityType,
    status: 'active',
    reversedTransactionId: original.id,
    causedBy: original.causedBy,
    depth: original.depth,
    reason: review.reason,
    reversalBasis: review.basis,
    decisionId: review.decisionId ?? null,
    // The pair expires together, so an expired deduction never turns into a gain.
    expiresAt: original.expiresAt,
    createdByUserId: review.reviewedByUserId,
    reviewedByUserId: review.reviewedByUserId,
    reviewedAt: now,
  });
  /* v8 ignore next -- the reversal carries no source key, so it cannot collide. */
  if (!reversal) throw new Error('An Ethos reversal collided with an existing key.');

  if (original.ruleId === PERSONHOOD_VERIFIED_ACTION && original.points > 0) {
    await setVerifiedFromLedger(tx, original.userId, false);
  }
  await reverseEffectOfTransaction(tx, original.id, {
    reversalTransactionId: reversal.id,
    reason: review.reason,
    at: now,
  });
  await recalculateBalance(tx, original.userId, now);
  return { original: flipped, reversal };
}

const RESTORATION_REASONS: Record<EthosRestorationReason, string> = {
  obligation_settled: 'The obligation was settled, so the points were returned.',
  decision_overturned: 'The decision was overturned, so the points were returned.',
  appeal_upheld: 'Your appeal was upheld, so the points were returned.',
  reported_in_error: 'This was reported in error, so the points were returned.',
};

/**
 * Give back a deduction the same application reported. It can only RESTORE: a gain
 * cannot be taken back through here, and another application's row does not exist
 * for this caller.
 */
export async function restoreDeduction(
  reporter: Reporter,
  restoration: EthosRestoration,
  now: Date = new Date(),
): Promise<EthosTransactionRow> {
  return withTransaction(async (tx) => {
    const original = await findBySourceEvent(
      tx,
      reporter.tenant.applicationId,
      restoration.sourceEventId,
    );
    if (!original) throw new ApiError('not_found', 'No such report from this application.');
    if (original.points >= 0) {
      throw new ApiError('invalid_request', 'Only a deduction can be restored.');
    }
    const { reversal } = await reverseWithin(
      tx,
      original.id,
      {
        reviewedByUserId: null,
        reason: RESTORATION_REASONS[restoration.reason],
        basis: 'resolved',
      },
      now,
    );
    return reversal;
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
): Promise<EthosBalanceRow> {
  const lines = await ledgerLinesOf(tx, userId);
  const subject = await findSubject(tx, userId);
  const strikes = await effectsOfPerson(tx, userId);
  return upsertBalance(tx, userId, deriveBalance(lines, subject?.verified === true, now, strikes));
}

type BalanceView = Omit<EthosBalanceRow, 'createdAt'>;

/**
 * A person's balance, refused for a closed region. The cached row when there is one; otherwise derived on the
 * fly from the ledger and NOT written, so a `GET` can never create state, and a
 * person with no history reads as a plain `new` with zero.
 */
export async function getBalance(
  userId: string,
  db: PgHandle = getPostgresDatabase(),
  now: Date = new Date(),
): Promise<BalanceView> {
  await requireRegionEligible(db, userId);
  const cached = await findBalance(db, userId);
  // A cached snapshot whose earliest expiry has passed is stale: derive afresh.
  if (cached && !(cached.nextExpiryAt && cached.nextExpiryAt.getTime() <= now.getTime())) {
    return cached;
  }
  const lines = await ledgerLinesOf(db, userId);
  const subject = await findSubject(db, userId);
  const strikes = await effectsOfPerson(db, userId);
  return {
    userId,
    ...deriveBalance(lines, subject?.verified === true, now, strikes),
    updatedAt: now,
  };
}

/**
 * What a service or a third party is shown. The total never falls below the
 * catalog's floor, so a figure can never be low enough to shut a person out of an
 * essential service; the person's own view and the ledger are the true figures.
 */
export function toSummary(balance: BalanceView, floorTotal?: number): EthosBalanceSummary {
  return {
    userId: balance.userId,
    total: floorTotal === undefined ? balance.total : Math.max(balance.total, floorTotal),
    trustTier: balance.trustTier,
  };
}

/** The subject's own view, with the platform's internal judgements about them. */
export function toFullBalance(balance: BalanceView): EthosBalance {
  const breakdown: EthosBreakdown = {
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
  context: EthosInfluenceContext,
): Promise<EthosInfluenceResult> {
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
  const db = getPostgresDatabase();
  await requireRegionEligible(db, userId);
  return pageTransactions(db, userId, limit, offset);
}

/** Erase one person's Ethos on `account.deleted`. */
export async function eraseEthos(
  tx: PgTransactionHandle,
  userId: string,
  standIn: string,
): Promise<
  EthosErasureCounts & {
    effectsDeleted: number;
    bindingsDeleted: number;
    vouchesDeleted: number;
    civicHistoryDeleted: number;
  }
> {
  // Before the ledger rows: deleting those would cascade the effects away uncounted.
  const conduct = await eraseConductOfPerson(tx, userId);
  const civic = await eraseCivicOfPerson(tx, userId);
  return { ...(await eraseEthosSubject(tx, userId, standIn)), ...conduct, ...civic };
}
