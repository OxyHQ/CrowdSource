import type { PairWindow } from './catalogSchema';

/** A rule's pair period: the words for it, and where the rolling window starts. */

const DAY_MS = 24 * 60 * 60 * 1000;

export function pairPeriod(pair: PairWindow): string {
  return 'windowMonths' in pair ? `${pair.windowMonths} months` : `${pair.windowDays} days`;
}

/**
 * The instant after which an earlier paying award still blocks one reported at `now`.
 * Months are calendar months: a day the earlier month lacks becomes its last day, so
 * 29 February reaches back to 28 February and never spills into March.
 */
export function pairWindowStart(pair: PairWindow, now: Date): Date {
  if ('windowDays' in pair) return new Date(now.getTime() - pair.windowDays * DAY_MS);
  const start = new Date(now);
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - pair.windowMonths);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
  start.setUTCDate(Math.min(now.getUTCDate(), lastDay.getUTCDate()));
  return start;
}
