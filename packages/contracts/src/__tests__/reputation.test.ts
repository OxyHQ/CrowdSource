import { describe, expect, it } from 'bun:test';

import {
  REPUTATION_CATEGORIES,
  ReputationAwardSchema,
  ReputationBalanceSchema,
  ReputationBalanceSummarySchema,
  ReputationPointsSchema,
  ReputationRuleSchema,
  ReputationTransactionSchema,
  TRUST_TIERS,
} from '../reputation';

/**
 * The reputation wire shapes. The safety properties are all about what is ABSENT:
 * the award has no field that could name a figure, and the summary a third party
 * reads has no field that could carry a judgement about the person.
 */

const award = {
  userId: 'user_1',
  ruleId: 'lease_signed',
  sourceEventId: 'lease_1_signed',
  evidence: { kind: 'signed_event' as const, reference: 'lease_1' },
};

describe('ReputationAwardSchema', () => {
  it('accepts the report of an event with its evidence', () => {
    expect(ReputationAwardSchema.parse(award)).toEqual(award);
  });

  it.each([
    'points',
    'category',
    'reason',
    'metadata',
    'tier',
    'trustTier',
    'weight',
    'sourceWeight',
  ])('has no `%s` field, so an application cannot name one', (field) => {
    expect(ReputationAwardSchema.safeParse({ ...award, [field]: 1 }).success).toBe(false);
  });

  it('needs the idempotency key and the evidence', () => {
    expect(ReputationAwardSchema.safeParse({ ...award, sourceEventId: undefined }).success).toBe(
      false,
    );
    expect(ReputationAwardSchema.safeParse({ ...award, evidence: undefined }).success).toBe(false);
  });

  it('refuses a person or rule id that could break a `:`-joined key', () => {
    expect(ReputationAwardSchema.safeParse({ ...award, userId: 'a:b' }).success).toBe(false);
  });
});

describe('points', () => {
  it('carry at most two decimals', () => {
    for (const ok of [0, 0.01, 0.07, 1, -12, 49.99]) {
      expect(ReputationPointsSchema.safeParse(ok).success, String(ok)).toBe(true);
    }
    for (const bad of [0.001, 1.005, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(ReputationPointsSchema.safeParse(bad).success, String(bad)).toBe(false);
    }
  });
});

describe('the balance views', () => {
  const summary = { userId: 'user_1', total: 12.5, trustTier: 'new' as const };

  it('keeps the third party view to the total and the tier', () => {
    expect(Object.keys(ReputationBalanceSummarySchema.shape).sort()).toEqual([
      'total',
      'trustTier',
      'userId',
    ]);
    expect(ReputationBalanceSummarySchema.parse(summary)).toEqual(summary);
  });

  it('adds the judgements about a person only in the subject view', () => {
    const full = {
      ...summary,
      positive: 12.5,
      negative: 0,
      breakdown: { content: 0, social: 0, trust: 12.5, moderation: 0, physical: 0, penalties: 0 },
      influence: {
        defaultWeight: 0.1,
        reportWeight: 0.1,
        moderationWeight: 0.1,
        rankingFeedbackWeight: 0.1,
      },
      reliability: {
        accurateReports: 0,
        rejectedReports: 0,
        reportAccuracyScore: 0.5,
        abuseScore: 0,
      },
      recalculatedAt: '2026-12-03T10:00:00.000Z',
      updatedAt: '2026-12-03T10:00:00.000Z',
    };
    expect(ReputationBalanceSchema.parse(full)).toMatchObject(full);
    expect(ReputationBalanceSchema.safeParse(summary).success).toBe(false);
  });
});

describe('the closed value sets', () => {
  it('are the ones the ledger CHECKs render', () => {
    expect(REPUTATION_CATEGORIES).toEqual([
      'content',
      'social',
      'trust',
      'moderation',
      'physical',
      'penalty',
      'other',
    ]);
    expect(TRUST_TIERS).toEqual(['restricted', 'new', 'trusted', 'high_trust', 'verified']);
  });
});

describe('what is served', () => {
  it('lets a newer server add a field to a rule or a row without breaking an older client', () => {
    const rule = {
      ruleId: 'lease_signed',
      points: 10,
      category: 'trust',
      description: 'Lease fully signed',
      cooldownInMinutes: 0,
      oncePerUser: false,
      reportableBy: 'first_party',
      requiresDecision: false,
      addedLater: true,
    };
    expect(ReputationRuleSchema.parse(rule)).toMatchObject({ addedLater: true });
    const row = {
      id: 'rpx_1',
      userId: 'user_1',
      points: 10,
      ruleId: 'lease_signed',
      rulesVersion: 4,
      category: 'trust',
      status: 'active',
      reason: 'Lease fully signed',
      createdAt: '2026-12-03T10:00:00.000Z',
      updatedAt: '2026-12-03T10:00:00.000Z',
      addedLater: 1,
    };
    expect(ReputationTransactionSchema.parse(row)).toMatchObject({ addedLater: 1 });
  });

  it('requires a reason on every row: a change nobody can explain is not a row', () => {
    expect(
      ReputationTransactionSchema.safeParse({
        id: 'rpx_1',
        userId: 'user_1',
        points: 10,
        ruleId: 'lease_signed',
        rulesVersion: 4,
        category: 'trust',
        status: 'active',
        createdAt: '2026-12-03T10:00:00.000Z',
        updatedAt: '2026-12-03T10:00:00.000Z',
      }).success,
    ).toBe(false);
  });
});
