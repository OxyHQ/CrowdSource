import { describe, expect, it } from 'bun:test';

import { AID_APPEAL_WINDOW_MONTHS, AID_OUTCOMES } from '@crowdsource.you/contracts';

import { appealDeadlineFrom, noticeDateOf } from '../domain/appealWindow';
import {
  AID_OUTCOME_RETENTION_CLASS,
  aidReviewRetentionDueAt,
  CASE_RESOLUTION_GRACE_DAYS,
  CASE_RETENTION_MONTHS,
  caseRetentionDueAt,
  controlCaseHeld,
  controlCaseRetentionClass,
  controlCaseRetentionDueAt,
  NO_USER_EFFECT_RETENTION_DAYS,
  retentionDueAt,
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
});

/**
 * Legan, 2026-12-17, on aid reviews and control cases: a decision that affects a user (a
 * restriction, a penalty, refused aid, a score or feature change) is kept like a moderation
 * case; one that touches nobody (an internal quality check, a calibration) stays at 30 days.
 */
describe('what a decision does to a person decides how long it is kept', () => {
  const noticed = new Date('2026-12-17T10:00:00.000Z');

  it('treats every aid outcome as affecting the applicant, who was refused aid', () => {
    // Exhaustive over the outcomes the contract defines: a new one has to be classified.
    expect(Object.keys(AID_OUTCOME_RETENTION_CLASS).sort()).toEqual([...AID_OUTCOMES].sort());
    for (const outcome of AID_OUTCOMES) {
      expect(AID_OUTCOME_RETENTION_CLASS[outcome]).toBe('user_affecting');
    }
  });

  it('keeps an aid review seven months from notice, like a moderation case', () => {
    for (const outcome of AID_OUTCOMES) {
      expect(aidReviewRetentionDueAt([{ publishedAt: noticed, outcome }]).toISOString()).toBe(
        '2027-07-17T10:00:00.000Z',
      );
    }
    // From when the application was told, not from publication.
    const told = new Date('2026-12-18T06:00:00.000Z');
    expect(
      aidReviewRetentionDueAt([
        { publishedAt: noticed, notifiedAt: told, outcome: 'denial_upheld' },
      ]).toISOString(),
    ).toBe('2027-07-18T06:00:00.000Z');
  });

  it('keeps an aid review longer while its appeal is open: 30 days after it is resolved', () => {
    const resolved = new Date('2027-06-20T10:00:00.000Z');
    expect(
      aidReviewRetentionDueAt([
        { publishedAt: noticed, outcome: 'denial_upheld' },
        { publishedAt: resolved, outcome: 'denial_overturned' },
      ]).toISOString(),
    ).toBe('2027-07-20T10:00:00.000Z');
    // An early appeal never brings it below seven months from the first notice.
    expect(
      aidReviewRetentionDueAt([
        { publishedAt: noticed, outcome: 'denial_upheld' },
        { publishedAt: new Date('2027-01-20T10:00:00.000Z'), outcome: 'inconclusive' },
      ]).toISOString(),
    ).toBe('2027-07-17T10:00:00.000Z');
  });

  it('never gives an outcome it does not know the shorter period', () => {
    expect(
      aidReviewRetentionDueAt([
        { publishedAt: noticed, outcome: 'a_future_outcome' },
      ]).toISOString(),
    ).toBe('2027-07-17T10:00:00.000Z');
  });

  it('keeps a record with no effect on anybody 30 days, from its last decision or issue', () => {
    expect(NO_USER_EFFECT_RETENTION_DAYS).toBe(30);
    expect(retentionDueAt('no_user_effect', [{ publishedAt: noticed }]).toISOString()).toBe(
      '2027-01-16T10:00:00.000Z',
    );
    // The same history, kept as one that affects somebody, is kept far longer.
    expect(retentionDueAt('user_affecting', [{ publishedAt: noticed }]).getTime()).toBeGreaterThan(
      retentionDueAt('no_user_effect', [{ publishedAt: noticed }]).getTime(),
    );
  });

  it('classes a control case by whether a settlement moved anybody’s figures', () => {
    // Legan: a graded vote that moves a juror's reliability or Ethos affects that juror.
    expect(controlCaseRetentionClass([])).toBe('no_user_effect');
    expect(controlCaseRetentionClass([null])).toBe('no_user_effect');
    expect(controlCaseRetentionClass([new Date('2026-12-21T00:00:00.000Z')])).toBe(
      'user_affecting',
    );
    expect(controlCaseRetentionClass([null, new Date('2026-12-21T00:00:00.000Z')])).toBe(
      'user_affecting',
    );
  });

  it('keeps a control case that moved nothing 30 days from issue', () => {
    expect(controlCaseRetentionDueAt(noticed).toISOString()).toBe('2027-01-16T10:00:00.000Z');
    expect(controlCaseRetentionDueAt(noticed, [null]).toISOString()).toBe(
      '2027-01-16T10:00:00.000Z',
    );
  });

  it('keeps one that moved a figure seven months from the settlement, not from issue', () => {
    const monday = new Date('2026-12-21T00:00:00.000Z');
    expect(controlCaseRetentionDueAt(noticed, [monday]).toISOString()).toBe(
      '2027-07-21T00:00:00.000Z',
    );
  });

  it('counts from the LATEST settlement that moved a figure, never from an earlier one', () => {
    const early = new Date('2026-12-21T00:00:00.000Z');
    const late = new Date('2027-01-04T00:00:00.000Z');
    for (const order of [
      [early, late],
      [late, early],
      [early, null, late],
    ]) {
      expect(controlCaseRetentionDueAt(noticed, order).toISOString()).toBe(
        '2027-08-04T00:00:00.000Z',
      );
    }
    // Never shorter than the 30 days it had.
    expect(
      controlCaseRetentionDueAt(noticed, [early]).getTime() >=
        controlCaseRetentionDueAt(noticed).getTime(),
    ).toBe(true);
  });

  it('holds a control case whose graded vote has not been settled yet', () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    expect(controlCaseHeld([{ gradedAt: now, settledAt: null }])).toBe(true);
    expect(controlCaseHeld([{ gradedAt: now, settledAt: now }])).toBe(false);
    // Never answered: nothing is waiting to be applied.
    expect(controlCaseHeld([{ gradedAt: null, settledAt: null }])).toBe(false);
    expect(controlCaseHeld([])).toBe(false);
    // One settled and one waiting: held until the second applies.
    expect(
      controlCaseHeld([
        { gradedAt: now, settledAt: now },
        { gradedAt: now, settledAt: null },
      ]),
    ).toBe(true);
  });
});
