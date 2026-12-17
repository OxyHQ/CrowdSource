import { monthsAfter } from './calendar';

/**
 * How long a person can appeal a moderation decision: at least six calendar
 * months from the date they are notified of it (Oxy Terms §9.1, DSA art. 20(1)).
 * Months, never a number of days: see `calendar.ts`.
 *
 * CrowdSource never sees the moment an application tells its user, so the notice
 * date it can stand behind is the decision's `publishedAt`, which is also when
 * `case.decided` is sent to the application.
 */
export const APPEAL_WINDOW_MONTHS = 6;

/** The last moment an appeal against a decision published at `noticeAt` is accepted. */
export function appealDeadlineFrom(noticeAt: Date): Date {
  return monthsAfter(noticeAt, APPEAL_WINDOW_MONTHS);
}
