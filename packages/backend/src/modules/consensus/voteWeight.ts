import { TRUST_TIER_HIGH_TRUST_MIN, TRUST_TIER_TRUSTED_MIN } from '../ethos/constants';

/**
 * How much one juror's ballot counts in a tally, as a function of their Ethos.
 * Pure, and the only definition of the figure: the engine, the tests and the
 * public documentation (`docs/ethos/weighted-juries.md`) all read it here.
 *
 * ## What it is
 *
 * A bounded, log-scaled multiplier on the juror's balance (the true signed total
 * in this service's ledger):
 *
 *   weight = 1 + (CAP - 1) * min(1, ln(1 + max(0, balance) / ANCHOR) / ln(1 + SATURATION / ANCHOR))
 *
 *  - **1.0 at Ethos 0, and at every balance below it.** The floor is 1.0, not
 *    something lower, on purpose: a juror below zero is not normally drawn at all,
 *    and one who still sits (a balance that fell after the draw) is not made to
 *    count for less than a newcomer. Ethos only ever adds weight here; it never
 *    takes a vote's weight away.
 *  - **Log-scaled**, so the first points matter most and nobody's weight runs away
 *    with their balance: 100 points is about 1.19, 500 points reaches the cap.
 *  - **Capped at 1.5** (`VOTE_WEIGHT_CAP`). No juror, however high their balance,
 *    counts for more than one and a half votes' worth in the weighted share.
 *
 * ## What it is not
 *
 * It is not a number of votes. A ballot is still one ballot: the headcount floors
 * of `consensus.ts` hold whatever the weights are, so a heavier vote can narrow the
 * margin a decision needs but never replace a person who did not vote.
 *
 * ## Inert while scoring is off
 *
 * `jurorVoteWeights` (`jurorVoteWeights.ts`) returns exactly 1.0 for every juror
 * while `ethos_settings.active` is off, so the engine sees the equal weights it saw
 * before this existed and decides identically.
 */

/** The policy a weighted tally was made under. Bump on any change to the figures below. */
export const VOTE_WEIGHT_POLICY_VERSION = 'ethos-vote-weight.v1';

/** The weight at Ethos 0 and below. Also the weight of every juror while scoring is off. */
export const VOTE_WEIGHT_FLOOR = 1;

/** The weight no balance can exceed. */
export const VOTE_WEIGHT_CAP = 1.5;

/** The balance at which the multiplier has risen by ln(2) of its span: the `trusted` tier's minimum. */
export const VOTE_WEIGHT_ANCHOR = TRUST_TIER_TRUSTED_MIN;

/** The balance at which the cap is reached: the `high_trust` tier's minimum. */
export const VOTE_WEIGHT_SATURATION = TRUST_TIER_HIGH_TRUST_MIN;

/**
 * Weights are compared as integers in these units, so the engine's arithmetic is
 * exact and a replayed tally cannot differ in the last float bit.
 */
export const VOTE_WEIGHT_UNIT = 10_000;

const SPAN = Math.log(1 + VOTE_WEIGHT_SATURATION / VOTE_WEIGHT_ANCHOR);

/** A juror's weight from their true signed Ethos balance, four places. */
export function voteWeightOf(balance: number): number {
  if (!Number.isFinite(balance) || balance <= 0) return VOTE_WEIGHT_FLOOR;
  const progress = Math.min(1, Math.log(1 + balance / VOTE_WEIGHT_ANCHOR) / SPAN);
  const weight = VOTE_WEIGHT_FLOOR + (VOTE_WEIGHT_CAP - VOTE_WEIGHT_FLOOR) * progress;
  return Math.round(weight * VOTE_WEIGHT_UNIT) / VOTE_WEIGHT_UNIT;
}

/**
 * A weight as integer units, clamped to [floor, cap].
 *
 * The engine applies this to whatever a ballot carries, so a caller that passed a
 * wrong figure (NaN, 40, -3) cannot make one juror decide a case: the bound holds
 * where the arithmetic is, not only where the weight is produced.
 */
export function weightUnitsOf(weight: number | undefined): number {
  if (weight === undefined || !Number.isFinite(weight)) return VOTE_WEIGHT_FLOOR * VOTE_WEIGHT_UNIT;
  const bounded = Math.min(VOTE_WEIGHT_CAP, Math.max(VOTE_WEIGHT_FLOOR, weight));
  return Math.round(bounded * VOTE_WEIGHT_UNIT);
}
