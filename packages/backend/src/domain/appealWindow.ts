import { monthsAfter } from './calendar';

/**
 * How long a person can appeal a moderation decision: at least six calendar
 * months from the date they are notified of it (Oxy Terms §9.1, DSA art. 20(1)).
 * Months, never a number of days: see `calendar.ts`.
 *
 * CrowdSource does not notify the person: the application does, after it receives
 * `case.decided`, which can be some time after the decision is published (the
 * delivery is retried for up to about 32 hours, and a dead letter can be replayed
 * by hand). It never sees that moment either, so the notice date it can stand
 * behind is `noticeDateOf`.
 */
export const APPEAL_WINDOW_MONTHS = 6;

export interface DecisionDates {
  readonly publishedAt: Date;
  /** When the application first acknowledged `case.decided`; null until then. */
  readonly notifiedAt?: Date | null;
}

/**
 * The date the person counts as notified of a decision: when the application first
 * acknowledged being told of it (`notifiedAt`), and the moment it was published when
 * that was never recorded. Never earlier than publication, so a deadline can only
 * move later than it would from `publishedAt` alone.
 */
export function noticeDateOf(decision: DecisionDates): Date {
  const { publishedAt, notifiedAt } = decision;
  return notifiedAt && notifiedAt > publishedAt ? notifiedAt : publishedAt;
}

/** The last moment an appeal against a decision notified at `noticeAt` is accepted. */
export function appealDeadlineFrom(noticeAt: Date): Date {
  return monthsAfter(noticeAt, APPEAL_WINDOW_MONTHS);
}
