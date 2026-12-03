/**
 * Pure derivation of reliability, trust tier and influence weights.
 *
 * Moved from Oxy Trust (`utils/reputationDerive.ts`) with every formula
 * unchanged. The conduct standing is derived beside it, in `conduct/standing.ts`. DB-free and side-effect-free so each can be tested in
 * isolation; the service feeds them counts aggregated from the ledger and
 * persists what they return.
 *
 * Two separations this file enforces, both inherited:
 *
 *  - `abuseScore` counts only CONFIRMED REPORT ABUSE. It used to count every
 *    negative transaction at double weight, so a penalty for unrelated conduct
 *    drove a report-abuse verdict, and that verdict forces `restricted`.
 *  - The tier's `restricted` clause reads the NON-CONDUCT total, so a conduct
 *    penalty is judged once, on the conduct axis, rather than also forcing a
 *    restriction through a negative total.
 *
 * What it deliberately does not contain: a vote weight. Influence here is the
 * weight of a person's reports, their ranking nudges and how often they are
 * drawn; a vote inside a jury is never weighted.
 */
import type {
  ConductStanding,
  ReputationInfluence,
  ReputationReliability,
  TrustTier,
} from '@crowdsource.you/contracts';

import {
  ABUSE_PENALTY_WEIGHT,
  ABUSE_RESTRICT_THRESHOLD,
  ABUSE_SMOOTHING,
  clamp,
  INFLUENCE_BASE_OFFSET,
  INFLUENCE_MAX,
  INFLUENCE_MIN,
  INFLUENCE_TOTAL_DIVISOR,
  MODERATION_TIER_FACTOR,
  NEUTRAL_REPORT_ACCURACY,
  RANKING_FEEDBACK_FACTOR,
  REPORT_WEIGHT_ACCURACY_OFFSET,
  TRUST_TIER_HIGH_TRUST_MIN,
  TRUST_TIER_TRUSTED_MIN,
} from './constants';

/** Raw counts pulled from the active ledger for one person. */
export interface ReliabilityCounts {
  accurateReports: number;
  rejectedReports: number;
  /** Confirmed report abuse only: not every penalty. */
  reportAbuseCount: number;
}

/**
 * The reliability block from raw REPORTING counts.
 *
 * `reportAccuracyScore` is a neutral 0.5 when nothing was filed, otherwise
 * accurate / (accurate + rejected). `abuseScore` is the Laplace-smoothed ratio of
 * bad reporting signals to all reporting events, clamped to [0, 1].
 */
export function computeReliability(counts: ReliabilityCounts): ReputationReliability {
  const { accurateReports, rejectedReports, reportAbuseCount } = counts;

  const reportTotal = accurateReports + rejectedReports;
  const reportAccuracyScore =
    reportTotal === 0 ? NEUTRAL_REPORT_ACCURACY : accurateReports / reportTotal;

  const abuseNumerator = rejectedReports + ABUSE_PENALTY_WEIGHT * reportAbuseCount;
  const abuseDenominator = accurateReports + rejectedReports + reportAbuseCount + ABUSE_SMOOTHING;
  const abuseScore = clamp(abuseNumerator / abuseDenominator, 0, 1);

  return { accurateReports, rejectedReports, reportAccuracyScore, abuseScore };
}

/** Everything the trust tier is derived from. */
export interface TrustTierInput {
  /** Lifetime total. Drives the positive ladder. */
  total: number;
  /** Net of every row OUTSIDE the conduct axis. The `restricted` clause reads this. */
  nonConductTotal: number;
  /** The subject's verification fact (see `reputation_subjects`). */
  verified: boolean;
  reliability: ReputationReliability;
  /** `restricted` here forces the tier to match, so a tier-only caller sees it. */
  conductStanding?: ConductStanding;
}

/**
 * The trust tier, strictly top-down: restricted, verified, high_trust, trusted,
 * new.
 */
export function deriveTrustTier(input: TrustTierInput): TrustTier {
  const { total, nonConductTotal, verified, reliability, conductStanding } = input;
  if (
    conductStanding === 'restricted' ||
    nonConductTotal < 0 ||
    reliability.abuseScore >= ABUSE_RESTRICT_THRESHOLD
  ) {
    return 'restricted';
  }
  if (verified) return 'verified';
  if (total >= TRUST_TIER_HIGH_TRUST_MIN) return 'high_trust';
  if (total >= TRUST_TIER_TRUSTED_MIN) return 'trusted';
  return 'new';
}

/** `clamp(INFLUENCE_BASE_OFFSET + total / INFLUENCE_TOTAL_DIVISOR, MIN, MAX)`. */
export function baseTrustWeight(total: number): number {
  return clamp(
    INFLUENCE_BASE_OFFSET + total / INFLUENCE_TOTAL_DIVISOR,
    INFLUENCE_MIN,
    INFLUENCE_MAX,
  );
}

/**
 * All four capped influence weights. A restricted person is floored to
 * INFLUENCE_MIN on every axis regardless of their total.
 */
export function deriveInfluence(
  total: number,
  tier: TrustTier,
  reliability: ReputationReliability,
): ReputationInfluence {
  if (tier === 'restricted') {
    return {
      defaultWeight: INFLUENCE_MIN,
      reportWeight: INFLUENCE_MIN,
      moderationWeight: INFLUENCE_MIN,
      rankingFeedbackWeight: INFLUENCE_MIN,
    };
  }

  const base = baseTrustWeight(total);
  return {
    defaultWeight: base,
    reportWeight: clamp(
      base * (REPORT_WEIGHT_ACCURACY_OFFSET + reliability.reportAccuracyScore),
      INFLUENCE_MIN,
      INFLUENCE_MAX,
    ),
    moderationWeight: clamp(base * MODERATION_TIER_FACTOR[tier], INFLUENCE_MIN, INFLUENCE_MAX),
    rankingFeedbackWeight: clamp(base * RANKING_FEEDBACK_FACTOR, INFLUENCE_MIN, INFLUENCE_MAX),
  };
}
