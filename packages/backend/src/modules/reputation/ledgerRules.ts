import type { ReputationAward } from '@crowdsource.you/contracts';

import {
  attendeesOf,
  countPairPaying,
  countPaying,
  countPayingOnTarget,
  dependentsOf,
  findBalance,
  findSubject,
  firstSeenAt,
  sumDeductions,
  verifiedAmong,
} from '../../db/postgres/repositories/reputation';
import type { PgTransactionHandle } from '../../db/postgres/withTenant';
import type { CatalogRule } from './catalog/catalogSchema';
import { pairPeriod, pairWindowStart } from './catalog/pairWindow';
import { accountsOfPerson } from './person';
import { fromCenti, toCenti } from './points';

/**
 * Whether an award pays, and how much of it, before the formula.
 *
 * Every rule here is enforced in the ledger rather than trusted to the reporting
 * application, and each answer that stops points carries the words the person
 * reads. An award that is stopped is RECORDED at zero, so a retry stays
 * idempotent and the person can see why.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

export type StopKind =
  | 'self_claim'
  | 'counterparty_only'
  | 'perPersonLifetime'
  | 'perPersonPerDay'
  | 'perActorPerDay'
  | 'oncePerActorPerPerson'
  | 'oncePerTarget'
  | 'pair'
  | 'actor_not_eligible'
  | 'attendees'
  | 'deduction_cap'
  | 'no_deductions';

/** The pair reason names its rule's own period, so it is written where the rule is. */
const REASONS: Record<Exclude<StopKind, 'pair'>, string> = {
  self_claim: 'Reported by the person it is about. A self-reported action does not earn points.',
  counterparty_only:
    'The other party’s word alone does not count; this needs evidence from a third party.',
  perPersonLifetime: 'The lifetime limit for this action was reached; no points were awarded.',
  perPersonPerDay: 'The daily limit for this action was reached; no points were awarded.',
  perActorPerDay:
    'The daily limit for what one person can award was reached; no points were awarded.',
  oncePerActorPerPerson:
    'This person has already been credited by the same person for this action; no points were awarded.',
  oncePerTarget: 'This was already counted; no points were awarded.',
  actor_not_eligible: 'The account that reported this cannot count yet; no points were awarded.',
  attendees: 'This needs at least five verified attendees who are independent of the organizer.',
  deduction_cap: 'The most this rule can take in 30 days was reached.',
  no_deductions: 'No deduction applies to this account.',
};

export interface Stop {
  readonly kind: StopKind;
  readonly reason: string;
}

export interface Verdict {
  /** `null`: price by the formula. Otherwise the row records this and no formula runs. */
  readonly stop: Stop | null;
  /** A deduction cap leaves only this much to take (positive figure), or `null`. */
  readonly deductionRoom: number | null;
}

const stop = (kind: Exclude<StopKind, 'pair'>): Verdict => ({
  stop: { kind, reason: REASONS[kind] },
  deductionRoom: null,
});
const PAYS: Verdict = { stop: null, deductionRoom: null };

async function deductionVerdict(
  tx: PgTransactionHandle,
  rule: CatalogRule,
  award: ReputationAward,
  now: Date,
): Promise<Verdict> {
  if ((await findSubject(tx, award.userId))?.noDeductions) return stop('no_deductions');
  const cap = rule.limits?.deductionCap;
  if (!cap) return PAYS;
  const lost = await sumDeductions(
    tx,
    award.userId,
    rule.ruleId,
    new Date(now.getTime() - cap.windowDays * DAY_MS),
  );
  const room = fromCenti(Math.max(0, toCenti(cap.points) - toCenti(lost)));
  return room === 0 ? stop('deduction_cap') : { stop: null, deductionRoom: room };
}

/** The two sides of a positive award that names an actor, each as a whole person. */
export interface Counterparts {
  readonly actorId: string;
  readonly actorAccounts: readonly string[];
  readonly subjectAccounts: readonly string[];
}

/** `null` where nothing asks: no actor, or a deduction, which no pair bounds. */
export async function findCounterparts(
  tx: PgTransactionHandle,
  rule: CatalogRule,
  award: ReputationAward,
): Promise<Counterparts | null> {
  const { actorId } = award;
  if (actorId === undefined || rule.points < 0) return null;
  return {
    actorId,
    actorAccounts: await accountsOfPerson(tx, actorId),
    subjectAccounts: await accountsOfPerson(tx, award.userId),
  };
}

/** Whether an organized event had enough verified attendees independent of the organizer. */
async function enoughIndependentAttendees(
  tx: PgTransactionHandle,
  rule: CatalogRule,
  award: ReputationAward,
  now: Date,
): Promise<boolean> {
  const requirement = rule.independentAttendees;
  if (!requirement) return true;
  const eventId = award.targetEntityId as string;
  const attendees = (
    await attendeesOf(tx, requirement.attendanceRuleId, eventId, award.userId)
  ).filter((id) => id !== award.userId);
  const verified = [...(await verifiedAmong(tx, attendees))];
  const dependents = await dependentsOf(
    tx,
    award.userId,
    verified,
    new Date(now.getTime() - requirement.reciprocalWindowDays * DAY_MS),
    requirement.attendanceRuleId,
  );
  // An organizer's own other accounts are not independent of them either.
  const own = new Set(await accountsOfPerson(tx, award.userId));
  return verified.filter((id) => !dependents.has(id) && !own.has(id)).length >= requirement.min;
}

export async function judgeAward(
  tx: PgTransactionHandle,
  rule: CatalogRule,
  award: ReputationAward,
  counterparts: Counterparts | null,
  now: Date,
): Promise<Verdict> {
  // A deduction is bounded by the jury, the per-rule cap and the 50-point cap, and
  // never by repetition: a repeat offence is full price.
  if (rule.points < 0) return deductionVerdict(tx, rule, award, now);

  // A person cannot vouch for, endorse or attest themselves into points.
  // Neither can another account of theirs.
  if (counterparts?.subjectAccounts.includes(counterparts.actorId)) return stop('self_claim');
  if (
    rule.evidence &&
    !rule.evidence.counterpartyAloneCounts &&
    award.evidence.kind === 'counterparty_attestation'
  ) {
    return stop('counterparty_only');
  }

  const dayAgo = new Date(now.getTime() - DAY_MS);
  const limits = rule.limits ?? {};
  if (
    limits.perPersonLifetime !== undefined &&
    (await countPaying(tx, { ruleId: rule.ruleId, userId: award.userId })) >=
      limits.perPersonLifetime
  ) {
    return stop('perPersonLifetime');
  }
  if (
    limits.perPersonPerDay !== undefined &&
    (await countPaying(tx, { ruleId: rule.ruleId, userId: award.userId, since: dayAgo })) >=
      limits.perPersonPerDay
  ) {
    return stop('perPersonPerDay');
  }
  if (
    limits.oncePerTarget &&
    (await countPayingOnTarget(tx, rule.ruleId, award.userId, award.targetEntityId as string)) > 0
  ) {
    return stop('oncePerTarget');
  }
  if (counterparts) {
    const { actorId, actorAccounts, subjectAccounts } = counterparts;
    if (
      limits.perActorPerDay !== undefined &&
      (await countPaying(tx, { ruleId: rule.ruleId, actorId, since: dayAgo })) >=
        limits.perActorPerDay
    ) {
      return stop('perActorPerDay');
    }
    if (
      limits.oncePerActorPerPerson &&
      (await countPaying(tx, {
        ruleId: rule.ruleId,
        actorId,
        userId: award.userId,
      })) > 0
    ) {
      return stop('oncePerActorPerPerson');
    }
    if (rule.pair) {
      const since = pairWindowStart(rule.pair, now);
      if ((await countPairPaying(tx, rule.ruleId, subjectAccounts, actorAccounts, since)) > 0) {
        const reason = `These two people have already been counted for this action in the last ${pairPeriod(rule.pair)}.`;
        return { stop: { kind: 'pair', reason }, deductionRoom: null };
      }
    }
    if (rule.actor) {
      const tier = (await findBalance(tx, actorId))?.trustTier ?? 'new';
      const seen = await firstSeenAt(tx, actorId);
      const tenured =
        seen !== null && now.getTime() - seen.getTime() >= rule.actor.minTenureDays * DAY_MS;
      if ((rule.actor.excludeTiers as readonly string[]).includes(tier) || !tenured) {
        return stop('actor_not_eligible');
      }
    }
  }
  if (!(await enoughIndependentAttendees(tx, rule, award, now))) return stop('attendees');
  return PAYS;
}

/**
 * The keys a limit's read-then-write must serialise on. Taken in sorted order by
 * `lockKeys`, so two awards needing the same pair in opposite order cannot deadlock.
 */
export function lockKeysFor(
  rule: CatalogRule,
  award: ReputationAward,
  counterparts: Counterparts | null,
  sourceGroupId: string,
  weighted: boolean,
): string[] {
  const keys: string[] = [];
  const limits = rule.limits;
  if (
    rule.oncePerUser ||
    limits?.perPersonLifetime ||
    limits?.perPersonPerDay ||
    limits?.oncePerTarget ||
    limits?.deductionCap
  ) {
    keys.push(`person:${award.userId}:${rule.ruleId}`);
  }
  if (award.actorId) {
    if (limits?.perActorPerDay || limits?.oncePerActorPerPerson) {
      keys.push(`actor:${award.actorId}:${rule.ruleId}`);
      keys.push(`pair:${award.actorId}:${award.userId}:${rule.ruleId}`);
    }
  }
  // The pair is two PEOPLE: awards through any of their accounts queue on one key.
  if (rule.pair && counterparts) {
    const people = [counterparts.actorAccounts, counterparts.subjectAccounts]
      .map((accounts) => [...accounts].sort()[0])
      .sort();
    keys.push(`pair:${people.join(':')}:${rule.ruleId}`);
  }
  // The decays read what this person already got, so concurrent awards must queue.
  if (weighted) {
    keys.push(`person:${award.userId}:${rule.ruleId}`);
    keys.push(`source:${award.userId}:${sourceGroupId}`);
  }
  return keys;
}
