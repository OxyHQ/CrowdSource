import type { ConductStanding, Severity, TaxonomyCode } from '@crowdsource.you/contracts';
import { OXY_CONDUCT_POLICY_VERSION, SEVERITIES } from '@crowdsource.you/contracts';

/**
 * The Oxy Conduct Policy, as pinned data (moved from Oxy Trust's
 * `moderation_policies` tables and `utils/moderation.constants.ts`).
 *
 * It decides the CONDUCT axis only: how much active risk a confirmed finding
 * carries, for how long, and what standing the sum of it means. It prices NO
 * points: the catalog is the one price list, and a second one here would drift
 * from it. A published version is never edited; a change is a new version.
 *
 * The cutover refuses an Oxy database whose stored policy differs from this.
 */

export type ConductFamily =
  | 'harassment'
  | 'hate'
  | 'sexual_content'
  | 'child_safety'
  | 'violence'
  | 'self_harm'
  | 'spam'
  | 'fraud'
  | 'impersonation'
  | 'privacy'
  | 'platform_manipulation'
  | 'report_abuse'
  | 'review_abuse';

export interface SeverityRisk {
  readonly severity: Severity;
  readonly riskPoints: number;
  /** `null`: does not lapse on its own; it needs a recovery review. */
  readonly riskExpiryDays: number | null;
}

export const CONDUCT_POLICY = {
  version: OXY_CONDUCT_POLICY_VERSION,
  severityRisk: [
    { severity: 'low', riskPoints: 1, riskExpiryDays: 30 },
    { severity: 'medium', riskPoints: 3, riskExpiryDays: 90 },
    { severity: 'high', riskPoints: 8, riskExpiryDays: 180 },
    { severity: 'critical', riskPoints: 20, riskExpiryDays: null },
  ] satisfies readonly SeverityRisk[],
  /** By ordinal of a similar incident in the window; the last value holds. */
  repetitionMultipliers: [1, 1.5, 2, 2.5],
  repetitionWindowDays: 365,
  multiFindingSecondaryShare: 0.25,
  multiFindingCap: 1.5,
  /** Highest first. */
  standingThresholds: [
    { standing: 'restricted', minRisk: 20 },
    { standing: 'limited', minRisk: 8 },
    { standing: 'watch', minRisk: 1 },
    { standing: 'good', minRisk: 0 },
  ] satisfies readonly { standing: ConductStanding; minRisk: number }[],
} as const;

/**
 * The policy family of a universal code, or `null` where the policy names none.
 * Repetition is by family, so relabelling the same behaviour does not reset it.
 */
const FAMILY_BY_CODE: Readonly<Record<TaxonomyCode, ConductFamily | null>> = {
  'integrity.spam': 'spam',
  'integrity.scam': 'fraud',
  'integrity.fraud': 'fraud',
  'integrity.impersonation': 'impersonation',
  'integrity.coordinated_manipulation': 'platform_manipulation',
  'harassment.insult': 'harassment',
  'harassment.targeted_abuse': 'harassment',
  'harassment.sexual_harassment': 'harassment',
  'harassment.doxxing': 'harassment',
  'harassment.credible_threat': 'harassment',
  'hate.dehumanization': 'hate',
  'hate.slur': 'hate',
  'hate.incitement': 'hate',
  'hate.protected_targeting': 'hate',
  'violence.graphic': 'violence',
  'violence.threat': 'violence',
  'violence.instruction': 'violence',
  'violence.celebration': 'violence',
  'sexual_content.nudity': 'sexual_content',
  'sexual_content.explicit_activity': 'sexual_content',
  'sexual_content.non_consensual': 'sexual_content',
  'sexual_content.exploitation': 'sexual_content',
  'child_safety.sexualization': 'child_safety',
  'child_safety.grooming': 'child_safety',
  'child_safety.exploitation': 'child_safety',
  'self_harm.promotion': 'self_harm',
  'self_harm.instruction': 'self_harm',
  'self_harm.imminent_risk': 'self_harm',
  'privacy.personal_information': 'privacy',
  'privacy.intimate_media': 'privacy',
  'privacy.location_exposure': 'privacy',
  'commerce.prohibited_item': null,
  'commerce.counterfeit': 'fraud',
  'commerce.misleading_listing': 'fraud',
  'commerce.unsafe_product': null,
  'platform_abuse.ban_evasion': 'platform_manipulation',
  'platform_abuse.report_abuse': 'report_abuse',
  'platform_abuse.automation_abuse': 'platform_manipulation',
  'other.policy_specific': null,
  'other.unclassifiable': null,
};

export function conductFamilyOf(code: TaxonomyCode): ConductFamily | null {
  return FAMILY_BY_CODE[code];
}

export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}

export function riskOf(severity: Severity): SeverityRisk {
  const rule = CONDUCT_POLICY.severityRisk.find((entry) => entry.severity === severity);
  /* v8 ignore next -- the policy names every severity the contract has. */
  if (!rule) throw new Error(`The conduct policy has no rule for severity ${severity}.`);
  return rule;
}

export function conductStandingFor(activeRisk: number): ConductStanding {
  return (
    CONDUCT_POLICY.standingThresholds.find((entry) => activeRisk >= entry.minRisk)?.standing ??
    'good'
  );
}
