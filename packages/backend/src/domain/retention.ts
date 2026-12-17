import { type DecisionDates, noticeDateOf } from './appealWindow';
import { monthsAfter } from './calendar';

/**
 * How long a moderation case's content and jury votes are kept (privacy notice
 * §7, Terms §9, DPA retention clause): seven calendar months from the date the
 * affected person is notified of the decision. That is the six-month right to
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
 * Control cases are synthetic items issued to jurors to measure them, not
 * somebody's content, and no decision is notified to anyone. They keep the short
 * period they always had. Aid reviews keep theirs too, until it is decided
 * separately (`docs/architecture/retention.md#aid-reviews`).
 */
export const CONTROL_CASE_RETENTION_DAYS = 30;
export const AID_REVIEW_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When a moderation case's content is due for deletion, from its decisions
 * (oldest first, at least one): seven months after the FIRST decision was
 * notified, or 30 days after the LAST one when an appeal made that later. Never
 * earlier than either, and so never earlier than seven months.
 */
export function caseRetentionDueAt(history: readonly DecisionDates[]): Date {
  const first = history[0];
  const last = history[history.length - 1];
  if (!first || !last) throw new Error('A case with no decision has no retention date.');
  const fromNotice = monthsAfter(noticeDateOf(first), CASE_RETENTION_MONTHS);
  const fromResolution = new Date(
    noticeDateOf(last).getTime() + CASE_RESOLUTION_GRACE_DAYS * DAY_MS,
  );
  return fromNotice > fromResolution ? fromNotice : fromResolution;
}

export function controlCaseRetentionDueAt(issuedAt: Date): Date {
  return new Date(issuedAt.getTime() + CONTROL_CASE_RETENTION_DAYS * DAY_MS);
}

export function aidReviewRetentionDueAt(decidedAt: Date): Date {
  return new Date(decidedAt.getTime() + AID_REVIEW_RETENTION_DAYS * DAY_MS);
}
