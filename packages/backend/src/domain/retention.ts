import type { AidOutcome } from '@crowdsource.you/contracts';

import { type DecisionDates, noticeDateOf } from './appealWindow';
import { monthsAfter } from './calendar';

/**
 * How long a record that affects a person is kept: a moderation case's content
 * and jury votes, and an aid review (privacy notice §7, Terms §9, DPA retention
 * clause): seven calendar months from the date the affected person is notified
 * of the decision. That is the six-month right to
 * appeal (`appealWindow.ts`) plus a month's buffer, so an appeal filed on the
 * last day can still be heard.
 *
 * A constant, because it is a promise published to people; the envelope's
 * `retentionDays` neither shortens nor extends it.
 */
export const CASE_RETENTION_MONTHS = 7;

/**
 * While an appeal is open the content stays, and after it is finally resolved it
 * stays this many days more, then goes.
 */
export const CASE_RESOLUTION_GRACE_DAYS = 30;

/**
 * Whether a decision reaches a person, which decides how long its record is kept
 * (Legan, 2026-12-17): a decision that restricts, penalises, refuses aid, or changes
 * somebody's score or a feature they have is `user_affecting`, and its record is kept as
 * long as that person can contest it. One that touches nobody (an internal quality check,
 * a calibration) is `no_user_effect` and goes after 30 days.
 */
export type RetentionClass = 'user_affecting' | 'no_user_effect';

/** Days a `no_user_effect` record is kept, from when it was decided or issued. */
export const NO_USER_EFFECT_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Moderation cases are always `user_affecting`: they are decisions about somebody's
 * content or account (`caseRetentionDueAt`, below).
 *
 * An aid review is a person asking a jury to look again at aid they were REFUSED, so every
 * outcome answers that person and is `user_affecting`: the refusal is upheld, overturned,
 * or left standing for want of information, and in each case they can appeal it. No aid
 * review can end without an effect on the applicant. It is keyed by outcome and exhaustive
 * so that a new outcome cannot be added without somebody deciding which side of the line
 * it is on: the build fails first.
 */
export const AID_OUTCOME_RETENTION_CLASS: Readonly<Record<AidOutcome, RetentionClass>> =
  Object.freeze({
    denial_upheld: 'user_affecting',
    denial_overturned: 'user_affecting',
    insufficient_information: 'user_affecting',
    inconclusive: 'user_affecting',
  });

/**
 * When a record is due for deletion, from its decisions (oldest first, at least one).
 *
 * - `user_affecting`: seven calendar months after the FIRST decision was notified, or 30 days
 *   after the LAST one when an appeal made that later. Never earlier than either, so never
 *   earlier than seven months: the six-month appeal window plus a month's buffer.
 * - `no_user_effect`: 30 days after the last one.
 *
 * Notice is `noticeDateOf`: when the application first acknowledged being told, and the
 * moment of publication when that was never recorded.
 */
export function retentionDueAt(klass: RetentionClass, history: readonly DecisionDates[]): Date {
  const first = history[0];
  const last = history[history.length - 1];
  if (!first || !last) throw new Error('A record with no decision has no retention date.');
  const lastNotice = noticeDateOf(last);
  if (klass === 'no_user_effect') {
    return new Date(lastNotice.getTime() + NO_USER_EFFECT_RETENTION_DAYS * DAY_MS);
  }
  const fromNotice = monthsAfter(noticeDateOf(first), CASE_RETENTION_MONTHS);
  const fromResolution = new Date(lastNotice.getTime() + CASE_RESOLUTION_GRACE_DAYS * DAY_MS);
  return fromNotice > fromResolution ? fromNotice : fromResolution;
}

/** A moderation case: always `user_affecting`. */
export function caseRetentionDueAt(history: readonly DecisionDates[]): Date {
  return retentionDueAt('user_affecting', history);
}

/** An aid review: by the outcome of its latest decision (`AID_OUTCOME_RETENTION_CLASS`). */
export function aidReviewRetentionDueAt(
  history: readonly (DecisionDates & { readonly outcome: string })[],
): Date {
  const last = history[history.length - 1];
  if (!last) throw new Error('A record with no decision has no retention date.');
  // An outcome this build does not know is kept like the rest: never the shorter period.
  const klass = AID_OUTCOME_RETENTION_CLASS[last.outcome as AidOutcome] ?? 'user_affecting';
  return retentionDueAt(klass, history);
}

/**
 * A control case is synthetic material shown to a juror to measure them (§9.7). It never ends
 * in a decision and nothing is notified, but a graded vote does reach the juror: at the weekly
 * settlement it moves their reliability in the family, and a right answer reports the
 * `juror_vote_accurate` Ethos point. Legan (2026-12-17): treat that as a score change. So a
 * control case is `user_affecting` if ANY of its settlements changed a figure, and keeps the
 * vote and how it was graded for seven months from the LATEST such settlement. One that never
 * changed anybody's figures (never answered, or settled without moving anything) is
 * `no_user_effect`: 30 days from when it was issued.
 *
 * `figuresChangedAt` is one date per graded vote (`control_assignments.figures_changed_at`,
 * null where nothing moved). A vote graded but not yet settled holds the case (see
 * `controlCaseHeld`): the deletion must not fire before the settlement that applies it.
 */
export function controlCaseRetentionClass(
  figuresChangedAt: readonly (Date | null)[],
): RetentionClass {
  return figuresChangedAt.some((at) => at !== null) ? 'user_affecting' : 'no_user_effect';
}

export function controlCaseRetentionDueAt(
  issuedAt: Date,
  figuresChangedAt: readonly (Date | null)[] = [],
): Date {
  const settled = figuresChangedAt.filter((at): at is Date => at !== null);
  const fromIssue = retentionDueAt('no_user_effect', [{ publishedAt: issuedAt }]);
  if (settled.length === 0) return fromIssue;
  const latest = new Date(Math.max(...settled.map((at) => at.getTime())));
  const fromSettlement = retentionDueAt('user_affecting', [{ publishedAt: latest }]);
  return new Date(Math.max(fromSettlement.getTime(), fromIssue.getTime()));
}

/**
 * Whether a control case must not be deleted yet: some vote on it is graded but its settlement
 * has not applied it. The settlement is what moves the figures, so what it is about to change
 * must be kept until it has, and then for seven months.
 */
export function controlCaseHeld(
  assignments: readonly { readonly gradedAt: Date | null; readonly settledAt: Date | null }[],
): boolean {
  return assignments.some((row) => row.gradedAt !== null && row.settledAt === null);
}
