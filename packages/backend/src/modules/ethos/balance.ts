import type { ConductStanding, TrustTier } from '@crowdsource.you/contracts';

import {
  CONDUCT_ACTION_TYPES,
  REPORT_ABUSE_ACTION_TYPES,
  REPORT_CONFIRMED_ACTION,
  REPORT_REJECTED_ACTION,
} from './constants';
import { computeReliability, deriveInfluence, deriveTrustTier } from './derive';
import { deriveConduct, type StrikeLine } from './conduct/standing';
import { fromCenti, toCenti } from './points';

/**
 * A person's balance as a pure function of their ledger and verification fact.
 *
 * No database, no config: the service persists what this returns, and the cutover
 * tool recomputes balances with it against a database it opened itself. Both going
 * through ONE function is what makes a reconciliation mean something: the balance
 * the tool verifies is the balance the service would have written.
 */

/** The columns of a ledger row a balance reads. Nothing about who or why. */
export interface LedgerLine {
  readonly id: string;
  readonly points: number;
  readonly ruleId: string;
  readonly category: string;
  readonly status: string;
  readonly sourceActionType: string | null;
  readonly reversedTransactionId: string | null;
  readonly createdAt: Date;
  /** When the row stops counting; absent or null never does. */
  readonly expiresAt?: Date | null;
}

/** Every column a recomputation sets. A snapshot is written whole. */
export interface BalanceSnapshot {
  total: number;
  positive: number;
  negative: number;
  breakdownContent: number;
  breakdownSocial: number;
  breakdownTrust: number;
  breakdownModeration: number;
  breakdownPhysical: number;
  breakdownPenalties: number;
  trustTier: TrustTier;
  influenceDefaultWeight: number;
  influenceReportWeight: number;
  influenceModerationWeight: number;
  influenceRankingFeedbackWeight: number;
  reliabilityAccurateReports: number;
  reliabilityRejectedReports: number;
  reliabilityReportAccuracyScore: number;
  reliabilityAbuseScore: number;
  conductStanding: ConductStanding;
  conductActiveRisk: number;
  conductActiveStrikes: number;
  conductNextExpiryAt: Date | null;
  lastTransactionId: string | null;
  nextExpiryAt: Date | null;
  recalculatedAt: Date;
}

/**
 * The whole snapshot as a pure function of a person's ledger, verification fact
 * and conduct strikes. Both the persisted cache and an on-the-fly read go through it, so they
 * cannot disagree.
 *
 * Counting model:
 *  - MONETARY aggregation (total, positive, negative, breakdown) sums EVERY row,
 *    in integer hundredths. A reversal is a pair, the `reversed` original with its
 *    points retained for audit and an `active` compensation with negated points,
 *    so the pair nets to zero.
 *  - RELIABILITY counts come from ACTIVE ORIGINAL rows only. A cancelled report no
 *    longer counts, and neither does its compensation, which is `active` and
 *    carries the original's `sourceActionType` (counting it put the reversed
 *    report straight back).
 */
export function deriveBalance(
  lines: readonly LedgerLine[],
  verified: boolean,
  now: Date,
  strikes: readonly StrikeLine[] = [],
): BalanceSnapshot {
  let total = 0;
  let positive = 0;
  let negative = 0;
  let nonConductTotal = 0;
  let accurateReports = 0;
  let rejectedReports = 0;
  let reportAbuseCount = 0;
  let last: LedgerLine | undefined;
  let nextExpiryAt: Date | null = null;

  const breakdown: Record<'content' | 'social' | 'trust' | 'moderation' | 'physical', number> = {
    content: 0,
    social: 0,
    trust: 0,
    moderation: 0,
    physical: 0,
  };

  for (const line of lines) {
    // An expired deduction stops counting, and so does its compensation (a
    // reversal carries the same expiry), so the pair never nets to a gain.
    if (line.expiresAt && line.expiresAt.getTime() <= now.getTime()) continue;
    if (line.expiresAt && (!nextExpiryAt || line.expiresAt < nextExpiryAt)) {
      nextExpiryAt = line.expiresAt;
    }
    const centi = toCenti(line.points);
    total += centi;
    if (centi > 0) positive += centi;
    else if (centi < 0) negative += centi;
    if (!CONDUCT_ACTION_TYPES.has(line.ruleId)) nonConductTotal += centi;

    // `penalty` and `other` fold into the dedicated `penalties` bucket below.
    if (line.category in breakdown) {
      breakdown[line.category as keyof typeof breakdown] += centi;
    }

    if (line.status === 'active' && !line.reversedTransactionId) {
      if (REPORT_ABUSE_ACTION_TYPES.has(line.ruleId)) reportAbuseCount += 1;
      if (line.sourceActionType === REPORT_CONFIRMED_ACTION) accurateReports += 1;
      else if (line.sourceActionType === REPORT_REJECTED_ACTION) rejectedReports += 1;
    }

    if (!last || line.createdAt.getTime() >= last.createdAt.getTime()) last = line;
  }

  const conduct = deriveConduct(strikes, now);
  // One expiry governs the cache: whichever of a row or a strike lapses first.
  if (conduct.nextExpiryAt && (!nextExpiryAt || conduct.nextExpiryAt < nextExpiryAt)) {
    nextExpiryAt = conduct.nextExpiryAt;
  }

  const reliability = computeReliability({ accurateReports, rejectedReports, reportAbuseCount });
  const tier = deriveTrustTier({
    total: fromCenti(total),
    nonConductTotal: fromCenti(nonConductTotal),
    verified,
    reliability,
    conductStanding: conduct.standing,
  });
  const influence = deriveInfluence(fromCenti(total), tier, reliability);

  return {
    total: fromCenti(total),
    positive: fromCenti(positive),
    negative: fromCenti(negative),
    breakdownContent: fromCenti(breakdown.content),
    breakdownSocial: fromCenti(breakdown.social),
    breakdownTrust: fromCenti(breakdown.trust),
    breakdownModeration: fromCenti(breakdown.moderation),
    breakdownPhysical: fromCenti(breakdown.physical),
    breakdownPenalties: fromCenti(-negative),
    trustTier: tier,
    influenceDefaultWeight: influence.defaultWeight,
    influenceReportWeight: influence.reportWeight,
    influenceModerationWeight: influence.moderationWeight,
    influenceRankingFeedbackWeight: influence.rankingFeedbackWeight,
    reliabilityAccurateReports: reliability.accurateReports,
    reliabilityRejectedReports: reliability.rejectedReports,
    reliabilityReportAccuracyScore: reliability.reportAccuracyScore,
    reliabilityAbuseScore: reliability.abuseScore,
    conductStanding: conduct.standing,
    conductActiveRisk: conduct.activeRisk,
    conductActiveStrikes: conduct.activeStrikes,
    conductNextExpiryAt: conduct.nextExpiryAt,
    lastTransactionId: last?.id ?? null,
    nextExpiryAt,
    recalculatedAt: now,
  };
}
