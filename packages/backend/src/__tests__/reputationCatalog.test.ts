import { describe, expect, it } from 'bun:test';
import {
  ReputationAwardSchema,
  ReputationPointsSchema,
  ReputationRuleSchema,
} from '@crowdsource.you/contracts';

import {
  BASELINE_CATALOG,
  CATALOGS,
  findRule,
  LEGACY_CATALOG_VERSION,
  requiresDecision,
  toWireRule,
  validateCatalog,
  type CatalogFile,
} from '../modules/reputation/catalog';
import { CatalogRuleSchema, CatalogSchema } from '../modules/reputation/catalog/catalogSchema';
import { deriveBalance, type LedgerLine } from '../modules/reputation/balance';
import {
  CONDUCT_ACTION_TYPES,
  INFLUENCE_MAX,
  INFLUENCE_MIN,
} from '../modules/reputation/constants';
import {
  baseTrustWeight,
  computeReliability,
  deriveInfluence,
  deriveTrustTier,
} from '../modules/reputation/derive';
import { fromCenti, roundPoints, toCenti } from '../modules/reputation/points';
import { meetsJuryRule } from '../modules/reputation/decisionAuthority';

/**
 * The catalog and the derivations, pure.
 *
 * `EXPECTED_V4` is written out by hand, not read from the catalog, and that is the
 * test: it is Oxy Trust's `REPUTATION_RULES` at version 4, and history is only
 * intact if the file this service prices from still says exactly this. Changing a
 * number in `catalog.v4.json` fails here by rule name, which is the review gate
 * the "never re-price by accident" claim rests on.
 */

const EXPECTED_V4: Record<string, (number | string | boolean)[]> = {
  endorsement_received: [2, 'social', false],
  real_life_attested: [25, 'physical', false],
  peer_validated: [8, 'trust', false],
  validation_correct: [3, 'trust', false],
  validation_incorrect: [-10, 'penalty', false],
  personhood_verified: [10, 'trust', true],
  personhood_vouched: [5, 'trust', false],
  vouch_slashed: [-20, 'penalty', false],
  vouch_cascade_slashed: [-10, 'penalty', false],
  lease_signed: [10, 'trust', false],
  lease_completed: [15, 'trust', false],
  clean_moveout: [8, 'trust', false],
  lease_default: [-12, 'penalty', false],
};

describe('catalog v4', () => {
  it('prices exactly what Oxy Trust priced, and nothing else', () => {
    const actual: Record<string, (number | string | boolean)[]> = Object.fromEntries(
      BASELINE_CATALOG.rules.map((r) => [r.ruleId, [r.points, r.category, r.oncePerUser]]),
    );
    expect(actual).toEqual(EXPECTED_V4);
    expect(BASELINE_CATALOG.version).toBe(4);
    expect(LEGACY_CATALOG_VERSION).toBe(BASELINE_CATALOG.version);
  });

  it('has v4 as the one active baseline, and every catalog validates', () => {
    expect(CATALOGS.filter((catalog) => catalog.status === 'active')).toEqual([BASELINE_CATALOG]);
    for (const catalog of CATALOGS) expect(validateCatalog(catalog)).toEqual([]);
  });

  it('needs a human decision for every deduction, and a deduction is never automatic', () => {
    for (const rule of BASELINE_CATALOG.rules) {
      if (rule.points < 0) {
        expect(requiresDecision(rule), rule.ruleId).toBe(true);
        expect(rule.automatic, rule.ruleId).toBe(false);
        expect(rule.category, rule.ruleId).toBe('penalty');
      }
    }
    // A gain a jury produced is not objectively verifiable from signed evidence.
    expect(requiresDecision(findRule(BASELINE_CATALOG, 'peer_validated') as never)).toBe(true);
    expect(requiresDecision(findRule(BASELINE_CATALOG, 'lease_signed') as never)).toBe(false);
  });

  it('makes every rule reportable by a first-party service only', () => {
    expect(new Set(BASELINE_CATALOG.rules.map((rule) => rule.reportableBy))).toEqual(
      new Set(['first_party']),
    );
  });

  it('carries the endorsement limits Oxy enforced by counting, as ledger limits', () => {
    expect(findRule(BASELINE_CATALOG, 'endorsement_received')?.limits).toEqual({
      perPersonLifetime: 10,
      perActorPerDay: 300,
      oncePerActorPerPerson: true,
    });
  });

  it('serves every rule through the published contract', () => {
    for (const rule of BASELINE_CATALOG.rules) {
      expect(() => ReputationRuleSchema.parse(toWireRule(rule))).not.toThrow();
    }
  });

  it('refuses a catalog that could price a commercial relationship or move more than 50', () => {
    const rule = BASELINE_CATALOG.rules[0];
    expect(() => CatalogRuleSchema.parse({ ...rule, paysOxy: true })).toThrow();
    expect(() => CatalogRuleSchema.parse({ ...rule, isFirstParty: true })).toThrow();
    expect(validateCatalog({ ...BASELINE_CATALOG, formula: 'generic' }).join()).toContain(
      '`generic`',
    );

    const parse = (raw: unknown) => CatalogSchema.parse(raw) as CatalogFile;
    const tooBig = parse({
      ...BASELINE_CATALOG,
      rules: [{ ...rule, ruleId: 'too_big', points: 60 }],
    });
    expect(validateCatalog(tooBig).join()).toContain('more than 50');

    const automaticDeduction = parse({
      ...BASELINE_CATALOG,
      rules: [{ ...rule, ruleId: 'auto_cut', points: -1, category: 'penalty', automatic: true }],
    });
    expect(validateCatalog(automaticDeduction).join()).toContain('never be automatic');

    const twice = parse({ ...BASELINE_CATALOG, rules: [rule, rule] });
    expect(validateCatalog(twice).join()).toContain('listed twice');
  });
});

describe('the award contract', () => {
  const valid = {
    userId: 'user_1',
    ruleId: 'lease_signed',
    sourceEventId: 'lease_1_signed',
    evidence: { kind: 'signed_event', reference: 'lease_1' },
  };

  it('has no field for points, a reason or free-form metadata', () => {
    expect(ReputationAwardSchema.safeParse(valid).success).toBe(true);
    for (const forbidden of [
      { points: 100 },
      { category: 'trust' },
      { reason: 'because' },
      { metadata: { note: 'case text' } },
      { sourceWeight: 1.5 },
      { trustTier: 'verified' },
    ]) {
      expect(ReputationAwardSchema.safeParse({ ...valid, ...forbidden }).success).toBe(false);
    }
  });

  it('requires the idempotency key and the evidence', () => {
    const { sourceEventId: _a, ...withoutKey } = valid;
    const { evidence: _b, ...withoutEvidence } = valid;
    expect(ReputationAwardSchema.safeParse(withoutKey).success).toBe(false);
    expect(ReputationAwardSchema.safeParse(withoutEvidence).success).toBe(false);
  });

  it('accepts at most two decimals of points', () => {
    expect(ReputationPointsSchema.safeParse(0.01).success).toBe(true);
    expect(ReputationPointsSchema.safeParse(0.07).success).toBe(true);
    expect(ReputationPointsSchema.safeParse(12.5).success).toBe(true);
    expect(ReputationPointsSchema.safeParse(0.001).success).toBe(false);
    expect(ReputationPointsSchema.safeParse(Number.NaN).success).toBe(false);
  });
});

describe('points arithmetic', () => {
  it('sums a thousand 0.01 awards to exactly 10', () => {
    let float = 0;
    let centi = 0;
    for (let i = 0; i < 1000; i += 1) {
      float += 0.01;
      centi += toCenti(0.01);
    }
    expect(float).not.toBe(10);
    expect(fromCenti(centi)).toBe(10);
  });

  it('rounds to what the ledger stores', () => {
    expect(roundPoints(0.07)).toBe(0.07);
    expect(roundPoints(1.005 * 100)).toBe(100.5);
    expect(toCenti(-12)).toBe(-1200);
  });
});

describe('the jury rule', () => {
  it('needs five jurors and three of every five agreeing, not a bare majority', () => {
    expect(meetsJuryRule(5, 3)).toBe(true);
    expect(meetsJuryRule(5, 5)).toBe(true);
    expect(meetsJuryRule(5, 2)).toBe(false);
    expect(meetsJuryRule(3, 3)).toBe(false); // too few jurors
    expect(meetsJuryRule(7, 4)).toBe(false); // 57% is a majority and is not enough
    expect(meetsJuryRule(7, 5)).toBe(true); // 71%
    expect(meetsJuryRule(10, 6)).toBe(true); // exactly 60%
    expect(meetsJuryRule(10, 5)).toBe(false);
  });
});

describe('trust tier and influence, unchanged from Oxy Trust', () => {
  const neutral = computeReliability({
    accurateReports: 0,
    rejectedReports: 0,
    reportAbuseCount: 0,
  });
  const tier = (total: number, over: Partial<Parameters<typeof deriveTrustTier>[0]> = {}) =>
    deriveTrustTier({
      total,
      nonConductTotal: total,
      verified: false,
      reliability: neutral,
      ...over,
    });

  it('walks the tiers top-down on the documented thresholds', () => {
    expect(tier(0)).toBe('new');
    expect(tier(99.99)).toBe('new');
    expect(tier(100)).toBe('trusted');
    expect(tier(499.99)).toBe('trusted');
    expect(tier(500)).toBe('high_trust');
    expect(tier(1, { verified: true })).toBe('verified');
    expect(tier(900, { verified: true })).toBe('verified');
    expect(tier(-0.01)).toBe('restricted');
    expect(tier(900, { nonConductTotal: -1, verified: true })).toBe('restricted');
  });

  it('forces `restricted` from a high abuse score, and only from confirmed report abuse', () => {
    const abusive = computeReliability({
      accurateReports: 0,
      rejectedReports: 5,
      reportAbuseCount: 0,
    });
    expect(abusive.abuseScore).toBe(0.5);
    expect(tier(300, { reliability: abusive })).toBe('restricted');
    // Penalties for unrelated conduct never feed the report-abuse verdict.
    expect(neutral.abuseScore).toBe(0);
    expect(neutral.reportAccuracyScore).toBe(0.5);
  });

  it('caps every weight and floors a restricted person', () => {
    expect(baseTrustWeight(0)).toBe(0.1);
    expect(baseTrustWeight(500)).toBeCloseTo(1.1, 10);
    expect(baseTrustWeight(1_000_000)).toBe(INFLUENCE_MAX);
    const floor = deriveInfluence(900, 'restricted', neutral);
    expect(Object.values(floor)).toEqual([
      INFLUENCE_MIN,
      INFLUENCE_MIN,
      INFLUENCE_MIN,
      INFLUENCE_MIN,
    ]);
    const verified = deriveInfluence(500, 'verified', neutral);
    expect(verified.moderationWeight).toBeCloseTo(1.1 * 1.5, 10);
    expect(verified.rankingFeedbackWeight).toBeCloseTo(1.1 * 0.8, 10);
  });
});

describe('deriveBalance', () => {
  let n = 0;
  const line = (over: Partial<LedgerLine> & { points: number }): LedgerLine => {
    n += 1;
    return {
      id: `line_${n}`,
      ruleId: 'lease_signed',
      category: 'trust',
      status: 'active',
      sourceActionType: null,
      reversedTransactionId: null,
      createdAt: new Date(1_000 * n),
      ...over,
    };
  };
  const at = new Date(0);

  it('sums every row, in hundredths, and splits the penalties out', () => {
    const lines = [
      line({ points: 10 }),
      line({ points: 0.01, category: 'content', ruleId: 'content_published' }),
      line({ points: -12, category: 'penalty', ruleId: 'lease_default' }),
    ];
    const balance = deriveBalance(lines, false, at);
    expect(balance.total).toBe(-1.99);
    expect(balance.positive).toBe(10.01);
    expect(balance.negative).toBe(-12);
    expect(balance.breakdownTrust).toBe(10);
    expect(balance.breakdownContent).toBe(0.01);
    expect(balance.breakdownPenalties).toBe(12);
    expect(balance.trustTier).toBe('restricted');
  });

  it('nets a reversal pair to zero and forgets the report the reversal cancels', () => {
    const original = line({ points: 3, status: 'reversed', sourceActionType: 'report_confirmed' });
    const compensation = line({
      points: -3,
      sourceActionType: 'report_confirmed',
      reversedTransactionId: original.id,
    });
    const balance = deriveBalance([original, compensation], false, at);
    expect(balance.total).toBe(0);
    expect(balance.reliabilityAccurateReports).toBe(0);
  });

  it('judges a conduct penalty on the conduct axis, not by restricting through a negative total', () => {
    const conductKey = [...CONDUCT_ACTION_TYPES][0] as string;
    const balance = deriveBalance(
      [line({ points: 5 }), line({ points: -20, category: 'penalty', ruleId: conductKey })],
      false,
      at,
    );
    expect(balance.total).toBe(-15);
    expect(balance.trustTier).toBe('new');
  });

  it('lets verification lift the tier, and never above a restriction', () => {
    expect(deriveBalance([], true, at).trustTier).toBe('verified');
    expect(deriveBalance([], false, at).trustTier).toBe('new');
  });

  it('points the balance at its newest row', () => {
    const lines = [line({ points: 1 }), line({ points: 1 }), line({ points: 1 })];
    expect(deriveBalance(lines, false, at).lastTransactionId).toBe(lines[2]?.id);
  });
});
