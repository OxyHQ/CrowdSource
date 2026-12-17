/**
 * Ethos tunables.
 *
 * Moved from Oxy Trust (`packages/api/src/utils/reputation.constants.ts`) with
 * every value unchanged: the tier thresholds, the influence clamps and factors and
 * the reliability smoothing. The per-action point values moved to the catalog as
 * data (`catalog/catalog.v4.json`). Nothing in the Ethos module may hardcode
 * one of these; import it from here so the documented defaults stay in one
 * auditable place.
 *
 * The CLOSED VALUE SETS (categories, tiers, statuses, target types) are not here:
 * they are wire contract and live in `@crowdsource.you/contracts`, so the column
 * `CHECK`s, the route schemas and the SDK's unions are one tuple.
 *
 * Every export is frozen so a value cannot drift at runtime.
 */
import type { TrustTier } from '@crowdsource.you/contracts';

// ── Trust-tier thresholds ────────────────────────────────────────────────────
//
// Evaluated TOP-DOWN:
//   1. restricted — the non-conduct total is negative, OR the abuse score is at
//                   or above ABUSE_RESTRICT_THRESHOLD
//   2. verified   — the subject carries the verification fact
//   3. high_trust — total >= TRUST_TIER_HIGH_TRUST_MIN
//   4. trusted    — total >= TRUST_TIER_TRUSTED_MIN
//   5. new        — everything else

/** Minimum lifetime total to reach the `high_trust` tier. */
export const TRUST_TIER_HIGH_TRUST_MIN = 500;

/** Minimum lifetime total to reach the `trusted` tier. */
export const TRUST_TIER_TRUSTED_MIN = 100;

/** Abuse score (0..1) at or above which a person is forced into `restricted`. */
export const ABUSE_RESTRICT_THRESHOLD = 0.5;

// ── Influence weights ────────────────────────────────────────────────────────
//
// Every weight is CLAMPED to [INFLUENCE_MIN, INFLUENCE_MAX] so no single person,
// however high their total, can dominate ranking, moderation or reporting.
// A restricted person is floored to INFLUENCE_MIN across the board.

/** Hard lower bound on any influence weight. */
export const INFLUENCE_MIN = 0.1;

/** Hard upper bound on any influence weight. */
export const INFLUENCE_MAX = 3.0;

/**
 * `baseTrustWeight = clamp(INFLUENCE_BASE_OFFSET + total / INFLUENCE_TOTAL_DIVISOR, MIN, MAX)`.
 * At total 0 that is 0.1; at 500 about 1.1.
 */
export const INFLUENCE_TOTAL_DIVISOR = 500;

/** Constant offset added to `total / INFLUENCE_TOTAL_DIVISOR`. */
export const INFLUENCE_BASE_OFFSET = 0.1;

/**
 * `reportWeight = clamp(base * (0.5 + accuracy), MIN, MAX)`: a neutral accuracy
 * of 0.5 is a factor of 1, a perfect reporter is boosted 1.5x, a chronically
 * inaccurate one is halved.
 */
export const REPORT_WEIGHT_ACCURACY_OFFSET = 0.5;

/** Ranking feedback is damped relative to the base weight so nudges stay conservative. */
export const RANKING_FEEDBACK_FACTOR = 0.8;

/** Per-tier multiplier on the base weight for the moderation weight. */
export const MODERATION_TIER_FACTOR: Readonly<Record<TrustTier, number>> = Object.freeze({
  restricted: 0,
  new: 0.5,
  trusted: 1.0,
  high_trust: 1.25,
  verified: 1.5,
});

// ── Reliability ──────────────────────────────────────────────────────────────
//
//   reportAccuracyScore = (accurate + rejected === 0) ? NEUTRAL : accurate / (accurate + rejected)
//   abuseScore = clamp((rejected + ABUSE_PENALTY_WEIGHT * reportAbuse) /
//                      (accurate + rejected + reportAbuse + ABUSE_SMOOTHING), 0, 1)

/** `sourceActionType` an application stamps on a confirmed (accurate) report. */
export const REPORT_CONFIRMED_ACTION = 'report_confirmed';

/** `sourceActionType` an application stamps on a rejected (inaccurate) report. */
export const REPORT_REJECTED_ACTION = 'report_rejected';

/** Accuracy assigned to a person with no report history: neither boosted nor penalised. */
export const NEUTRAL_REPORT_ACCURACY = 0.5;

/** Laplace-style smoothing added to the abuse-score denominator. */
export const ABUSE_SMOOTHING = 5;

/** Weight of each confirmed report abuse in the abuse-score numerator. */
export const ABUSE_PENALTY_WEIGHT = 2;

// ── The conduct axis ─────────────────────────────────────────────────────────
//
// A classification, not a tunable: it decides which AXIS a ledger row belongs
// to, not how much it costs. A conduct row is judged once, on the conduct axis,
// and never also forces a restriction through a negative total or feeds the
// report-abuse verdict. The keys exist so rows moved from Oxy are classified
// exactly as Oxy classified them; no rule prices them, and none can be awarded
// over the API.

/** Ledger `actionType` of confirmed report abuse: the reporting axis. */
export const REPORT_ABUSE_CONFIRMED_ACTION = 'report_abuse_confirmed';

/** Ledger `actionType` of confirmed reviewer abuse (collusion, leaks, random voting). */
export const REVIEW_ABUSE_CONFIRMED_ACTION = 'review_abuse_confirmed';

/** One conduct penalty per severity band. */
export const MODERATION_VIOLATION_ACTIONS = Object.freeze({
  low: 'moderation_violation_low',
  medium: 'moderation_violation_medium',
  high: 'moderation_violation_high',
  critical: 'moderation_violation_critical',
} as const);

/** Every action key that belongs to the conduct axis. */
export const CONDUCT_ACTION_TYPES: ReadonlySet<string> = new Set<string>([
  ...Object.values(MODERATION_VIOLATION_ACTIONS),
  REPORT_ABUSE_CONFIRMED_ACTION,
  REVIEW_ABUSE_CONFIRMED_ACTION,
]);

/** The action keys that count toward the report-abuse signal: confirmed abuse only. */
export const REPORT_ABUSE_ACTION_TYPES: ReadonlySet<string> = new Set<string>([
  REPORT_ABUSE_CONFIRMED_ACTION,
]);

// ── Rule keys the code itself must name ─────────────────────────────────────
//
// The rules and their points are DATA (`catalog/catalog.v4.json`). Only a key the
// code branches on is a constant.

/** Earned once, and the only rule that sets the subject's verification fact. */
export const PERSONHOOD_VERIFIED_ACTION = 'personhood_verified';

// ── Bounds the ledger enforces whatever the catalog says ─────────────────────

/** One event moves at most this many points, either way. Also a `CHECK`. */
export const ETHOS_SINGLE_EVENT_CAP = 50;

/**
 * The human decision behind every deduction: a jury of at least five, and at
 * least three of every five of it agreeing. Three of five is 60%, deliberately
 * not a bare majority.
 */
export const DEDUCTION_JURY = Object.freeze({
  minJurors: 5,
  agreementNumerator: 3,
  agreementDenominator: 5,
});

/**
 * A person can appeal a deduction for at least this many calendar months from the
 * decision (Oxy Terms §9.1; DSA art. 20(1)). Months, not days: see `domain/calendar.ts`.
 * Defined in `domain/appealWindow.ts`, shared with case appeals. The case content
 * is kept seven months so the window can be used (`CASE_RETENTION_MONTHS`).
 */
export { APPEAL_WINDOW_MONTHS } from '../../domain/appealWindow';

/** A new catalog version is announced at least this long before it can be active. */
export const CATALOG_NOTICE_DAYS = 30;

// ── Anomaly thresholds ───────────────────────────────────────────────────────
//
// These only RAISE AN ALERT (a structured `ethos.anomaly` log line); none
// refuses a request. A refusal on a heuristic would turn a false positive into a
// lost event, and an alert turns it into a question for a person.

/** One application reporting this many rows in an hour is worth a look. */
export const ANOMALY_APPLICATION_ROWS_PER_HOUR = 2_000;

/** A person receiving this many rows from one source in a day is worth a look. */
export const ANOMALY_PERSON_ROWS_PER_SOURCE_PER_DAY = 100;

/** How far back a reciprocal award (A rewards B, B rewards A) is looked for. */
export const ANOMALY_RECIPROCAL_WINDOW_DAYS = 30;

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Clamp into [min, max]. Returns `min` for NaN so a degenerate input can never
 * escape the documented bounds.
 */
export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(Math.max(value, min), max);
}
