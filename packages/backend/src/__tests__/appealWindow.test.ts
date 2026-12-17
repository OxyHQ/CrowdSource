import { describe, expect, it } from 'bun:test';

import { AID_APPEAL_WINDOW_MONTHS } from '@crowdsource.you/contracts';

import { appealDeadlineFrom, noticeDateOf } from '../domain/appealWindow';
import {
  AID_REVIEW_RETENTION_DAYS,
  CASE_RESOLUTION_GRACE_DAYS,
  CASE_RETENTION_MONTHS,
  caseRetentionDueAt,
  CONTROL_CASE_RETENTION_DAYS,
} from '../domain/retention';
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

  it('counts from when the application was told, and never from before publication', () => {
    const publishedAt = new Date('2026-12-17T10:00:00.000Z');
    const told = new Date('2026-12-18T06:00:00.000Z');
    expect(noticeDateOf({ publishedAt, notifiedAt: told })).toEqual(told);
    // Never recorded (a dead letter, or a decision from before this was kept): publication.
    expect(noticeDateOf({ publishedAt, notifiedAt: null })).toEqual(publishedAt);
    expect(noticeDateOf({ publishedAt })).toEqual(publishedAt);
    // A notice dated before the decision cannot shorten anything.
    expect(noticeDateOf({ publishedAt, notifiedAt: new Date('2026-12-16T00:00:00.000Z') })).toEqual(
      publishedAt,
    );
    expect(appealDeadlineFrom(noticeDateOf({ publishedAt, notifiedAt: told })).toISOString()).toBe(
      '2027-06-18T06:00:00.000Z',
    );
  });

  it('accepts an appeal up to six months after notice and not a moment longer', () => {
    const noticedAt = new Date('2026-12-17T10:00:00.000Z');
    expect(appealDeadlineFrom(noticedAt).toISOString()).toBe('2027-06-17T10:00:00.000Z');
  });
});

/**
 * Legan, 2026-12-17: case content is kept seven months from the date the person is
 * notified; while an appeal is open, until 30 days after it is finally resolved;
 * then deleted. Seven is the six-month right to appeal plus a month's buffer.
 */
describe('case retention', () => {
  const noticed = new Date('2026-12-17T10:00:00.000Z');

  it('is seven calendar months, which covers the appeal window with room to spare', () => {
    expect(CASE_RETENTION_MONTHS).toBe(7);
    expect(CASE_RETENTION_MONTHS).toBeGreaterThan(APPEAL_WINDOW_MONTHS);
    expect(CASE_RESOLUTION_GRACE_DAYS).toBe(30);
    expect(caseRetentionDueAt([{ publishedAt: noticed }]).toISOString()).toBe(
      '2027-07-17T10:00:00.000Z',
    );
  });

  it('starts at the notice, not at publication, when the application was told later', () => {
    const told = new Date('2026-12-18T06:00:00.000Z');
    expect(caseRetentionDueAt([{ publishedAt: noticed, notifiedAt: told }]).toISOString()).toBe(
      '2027-07-18T06:00:00.000Z',
    );
  });

  it('is never shorter than the appeal window, whatever the notice date', () => {
    for (let day = 0; day < 366; day += 1) {
      const at = new Date(Date.UTC(2026, 0, 1 + day, 9));
      const due = caseRetentionDueAt([{ publishedAt: at }]);
      expect(due.getTime()).toBeGreaterThan(appealDeadlineFrom(at).getTime() + 27 * 86_400_000);
    }
  });

  it('waits 30 days past an appeal that is resolved late, never less than seven months from notice', () => {
    const resolvedLate = new Date('2027-06-20T10:00:00.000Z');
    expect(
      caseRetentionDueAt([{ publishedAt: noticed }, { publishedAt: resolvedLate }]).toISOString(),
    ).toBe('2027-07-20T10:00:00.000Z');
    const resolvedEarly = new Date('2027-01-20T10:00:00.000Z');
    expect(
      caseRetentionDueAt([{ publishedAt: noticed }, { publishedAt: resolvedEarly }]).toISOString(),
    ).toBe('2027-07-17T10:00:00.000Z');
  });

  it('keeps control cases and aid reviews at 30 days, as before', () => {
    expect(CONTROL_CASE_RETENTION_DAYS).toBe(30);
    expect(AID_REVIEW_RETENTION_DAYS).toBe(30);
  });
});
