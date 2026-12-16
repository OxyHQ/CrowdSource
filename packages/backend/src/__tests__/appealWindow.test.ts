import { describe, expect, it } from 'bun:test';

import { AID_APPEAL_WINDOW_MONTHS } from '@crowdsource.you/contracts';

import { CASE_RETENTION_DAYS } from '../domain/retention';
import { monthsAfter } from '../domain/calendar';
import { APPEAL_WINDOW_MONTHS } from '../modules/ethos/constants';

/**
 * Oxy Terms §9.1 and DSA art. 20(1): a person can appeal for AT LEAST six months
 * from the decision. The window is months, not a number of days.
 */
describe('the appeal window', () => {
  it('is six calendar months, for a deduction and for aid alike', () => {
    expect(APPEAL_WINDOW_MONTHS).toBe(6);
    expect(AID_APPEAL_WINDOW_MONTHS).toBe(6);
  });

  it('adds calendar months, not 30-day blocks', () => {
    expect(monthsAfter(new Date('2026-12-03T10:00:00.000Z'), 6).toISOString()).toBe(
      '2027-06-03T10:00:00.000Z',
    );
    expect(monthsAfter(new Date('2026-01-31T00:00:00.000Z'), 6).toISOString()).toBe(
      '2026-07-31T00:00:00.000Z',
    );
  });

  it('is never shorter than six months when the day does not exist in the target month', () => {
    const from = new Date('2026-08-31T12:00:00.000Z');
    const until = monthsAfter(from, APPEAL_WINDOW_MONTHS);
    // 28 February 2027 would be shorter than six months; the next day that exists is not.
    expect(until.toISOString()).toBe('2027-03-03T12:00:00.000Z');
    expect(until.getTime()).toBeGreaterThan(new Date('2027-02-28T12:00:00.000Z').getTime());
  });

  it('is at least 181 days, whatever the start date', () => {
    for (let day = 0; day < 366; day += 1) {
      const from = new Date(Date.UTC(2026, 0, 1 + day, 9));
      const days =
        (monthsAfter(from, APPEAL_WINDOW_MONTHS).getTime() - from.getTime()) / 86_400_000;
      expect(days).toBeGreaterThanOrEqual(181);
    }
  });

  it('is a separate promise from retention, which is still 30 days', () => {
    // Known conflict, documented in docs/architecture/retention.md: content deleted
    // at 30 days cannot be re-judged on appeal. Changing retention is a privacy
    // decision of its own; this pins that nothing changed it by accident.
    expect(CASE_RETENTION_DAYS).toBe(30);
  });
});
