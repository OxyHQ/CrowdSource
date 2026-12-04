/**
 * Personhood confidence (§8.2) — the selection input about how established a
 * reviewer is.
 *
 * Whether somebody is one real, distinct person is not scored here: Oxy's civic
 * personhood decides it, and a draw refuses anybody Oxy does not hold to be real
 * (`eligibility.ts`). This number adds training and calibration to that, and
 * enters selection only through `selectionWeight`'s 0.05 coefficient (§8.4). It
 * is never a reputation and never touches the weight of a vote.
 */

/**
 * What the score is computed from. Every field is something CrowdSource either
 * observes directly or was told by Oxy — nothing is inferred.
 */
export interface PersonhoodSignals {
  readonly accountActive: boolean;
  /** Oxy civic personhood's `isRealPerson`. */
  readonly oxyRealPerson: boolean;
  readonly trainingCompletedAt: Date | null;
  readonly calibrationPassedAt: Date | null;
  /**
   * §8.2's sock puppet, shared device and coordinated cluster signals. A single
   * boolean because the DETECTION of those patterns is not this module's job;
   * what belongs here is that a flagged account scores zero regardless of every
   * other signal.
   */
  readonly suspectedSockPuppet: boolean;
}

/** The contribution of each signal. They sum to 1.0 exactly. */
export const PERSONHOOD_WEIGHTS = Object.freeze({
  authenticatedAccount: 0.3,
  oxyRealPerson: 0.4,
  training: 0.1,
  calibration: 0.2,
} as const);

/**
 * The score, in [0, 1].
 *
 * Pure, so the stored value on a profile can be re-derived and CHECKED rather
 * than trusted — `reviewer.service.ts` recomputes it on every write and the
 * suite asserts stored equals recomputed.
 */
export function personhoodConfidence(signals: PersonhoodSignals): number {
  if (!signals.accountActive) return 0;
  if (signals.suspectedSockPuppet) return 0;

  const score =
    PERSONHOOD_WEIGHTS.authenticatedAccount +
    (signals.oxyRealPerson ? PERSONHOOD_WEIGHTS.oxyRealPerson : 0) +
    (signals.trainingCompletedAt !== null ? PERSONHOOD_WEIGHTS.training : 0) +
    (signals.calibrationPassedAt !== null ? PERSONHOOD_WEIGHTS.calibration : 0);

  // Two places, so a stored value is stable across replays.
  return Math.round(score * 100) / 100;
}
