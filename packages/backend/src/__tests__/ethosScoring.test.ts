import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';

import { SETTINGS_OFF } from '../db/postgres/repositories/ethosSettings';
import {
  BASELINE_CATALOG,
  catalogAt,
  effectiveDateProblem,
  findRule,
  loadCatalog,
  NEXT_CATALOG,
  RETIRED_CATALOG_V5,
  validateCatalog,
  type CatalogFile,
  type CatalogRule,
} from '../modules/ethos/catalog';
import { SourceWeightSchema } from '../modules/ethos/catalog/catalogSchema';
import { catalogJson, catalogMarkdown } from '../modules/ethos/catalog/exportCatalog';
import { legalProblems } from '../modules/ethos/catalog/legalValidator';
import { pairWindowStart } from '../modules/ethos/catalog/pairWindow';
import { priceAward } from '../modules/ethos/formula';
import {
  effectiveSwitches,
  euEeaOpen,
  regionAllows,
  settingsProblem,
} from '../modules/ethos/gates';
import { detectRings, type Edge } from '../modules/ethos/reciprocity';
import { computeSourceWeight, smoothSourceWeight } from '../modules/ethos/sourceWeight';

/**
 * The generic catalog's arithmetic and rules, pure: the formula, `sw-v1`, the
 * collusion graph check, the legal validator, the activation gates and the copy of
 * the catalog sent to Legal.
 */

const generic = NEXT_CATALOG.generic;
if (!generic) throw new Error('v6 is the generic catalog.');
const weights = generic.sourceWeight;
const rule = (ruleId: string): CatalogRule => findRule(NEXT_CATALOG, ruleId) as CatalogRule;
const context = { sourceWeight: 1, priorToday: 0, positiveFromSource: 0 };

describe('source weight sw-v1', () => {
  const nothing = { upheld: 0, reviewed: 0, verifiedUsers90d: 0, ageMonths: 0 };

  it('starts a new source at x0.5', () => {
    expect(computeSourceWeight(weights, nothing)).toBe(0.5);
  });

  it('is 0.5 + 0.6F + 0.25U + 0.15A with F = upheld / (reviewed + 20)', () => {
    const metrics = { upheld: 20, reviewed: 20, verifiedUsers90d: 999, ageMonths: 36 };
    expect(computeSourceWeight(weights, metrics)).toBeCloseTo(
      0.5 + 0.6 * (20 / 40) + 0.25 * (3 / 6) + 0.15 * 1,
      10,
    );
  });

  it('saturates: a large, old, reliable source tops out at 1.5 and never above', () => {
    const huge = { upheld: 1e7, reviewed: 1e7, verifiedUsers90d: 1e12, ageMonths: 600 };
    expect(computeSourceWeight(weights, huge)).toBeLessThanOrEqual(1.5);
    expect(computeSourceWeight(weights, huge)).toBeGreaterThan(1.49);
  });

  it('cannot be won by size alone: reliability dominates', () => {
    const bigAndUnreliable = { upheld: 0, reviewed: 10_000, verifiedUsers90d: 1e9, ageMonths: 120 };
    const smallAndReliable = { upheld: 500, reviewed: 500, verifiedUsers90d: 50, ageMonths: 6 };
    expect(computeSourceWeight(weights, smallAndReliable)).toBeGreaterThan(
      computeSourceWeight(weights, bigAndUnreliable),
    );
  });

  it('has no input for money, plan or being an Oxy app: toggling them changes nothing', () => {
    const metrics = { upheld: 5, reviewed: 10, verifiedUsers90d: 100, ageMonths: 12 };
    const base = computeSourceWeight(weights, metrics);
    for (const commercial of [
      { paysOxy: true },
      { plan: 'plus' },
      { firstParty: true },
      { isOxyApp: true },
      { revenue: 1_000_000 },
    ]) {
      expect(computeSourceWeight(weights, { ...metrics, ...commercial })).toBe(base);
    }
    // Nor can the configuration express one.
    expect(() => SourceWeightSchema.parse({ ...weights, firstPartyBoost: 0.2 })).toThrow();
    expect(() => SourceWeightSchema.parse({ ...weights, paying: { coefficient: 1 } })).toThrow();
  });

  it('smooths a monthly recompute', () => {
    expect(smoothSourceWeight(weights, null, 1.2)).toBe(1.2);
    expect(smoothSourceWeight(weights, 0.5, 1.5)).toBe(1);
  });
});

describe('the formula', () => {
  it('applies every rule of v4 unchanged, whatever the context says', () => {
    for (const v4 of BASELINE_CATALOG.rules) {
      expect(
        priceAward(BASELINE_CATALOG, v4, {
          sourceWeight: 1.5,
          priorToday: 9,
          positiveFromSource: 500,
        }),
      ).toEqual({
        points: v4.points,
        sourceWeight: 1,
        sourceWeightVersion: 0,
        dailyDecay: 1,
        perSourceDecay: 1,
      });
    }
  });

  it('halves each further repeatable gain of the day', () => {
    const attended = rule('report_confirmed');
    expect(priceAward(NEXT_CATALOG, attended, context).points).toBe(1);
    expect(priceAward(NEXT_CATALOG, attended, { ...context, priorToday: 1 }).dailyDecay).toBe(0.5);
    expect(priceAward(NEXT_CATALOG, attended, { ...context, priorToday: 2 }).points).toBe(0.25);
  });

  it('never decays a penalty by repetition or by source', () => {
    const priced = priceAward(NEXT_CATALOG, rule('misconduct_serious'), {
      sourceWeight: 1,
      priorToday: 20,
      positiveFromSource: 5_000,
    });
    expect(priced).toMatchObject({ points: -10, dailyDecay: 1, perSourceDecay: 1 });
  });

  it('gives a one-off gain no daily decay', () => {
    for (const id of ['personhood_verified', 'agreement_formalized']) {
      expect(priceAward(NEXT_CATALOG, rule(id), { ...context, priorToday: 3 }).dailyDecay, id).toBe(
        1,
      );
    }
  });

  it('decays gains from one source: 1 / (1 + max(0, P - 1) / 50)', () => {
    const fulfilled = rule('agreement_fulfilled');
    expect(
      priceAward(NEXT_CATALOG, fulfilled, { ...context, positiveFromSource: 1 }).perSourceDecay,
    ).toBe(1);
    expect(
      priceAward(NEXT_CATALOG, fulfilled, { ...context, positiveFromSource: 51 }),
    ).toMatchObject({
      perSourceDecay: 0.5,
      points: 5,
    });
  });

  it('weights jury-confirmed deductions too, and clamps at 50 either way', () => {
    const heavy = { ...context, sourceWeight: 1.5 };
    expect(priceAward(NEXT_CATALOG, rule('content_breach_serious'), heavy).points).toBe(-15);
    expect(priceAward(NEXT_CATALOG, rule('content_breach_very_serious'), heavy).points).toBe(-50);
    expect(
      priceAward(NEXT_CATALOG, rule('content_breach_serious'), { ...context, sourceWeight: 0.5 })
        .points,
    ).toBe(-5);
  });

  it('records the weight version', () => {
    expect(priceAward(NEXT_CATALOG, rule('agreement_fulfilled'), context).sourceWeightVersion).toBe(
      1,
    );
  });
});

describe('the catalogs and the legal rules', () => {
  const synthetic = (over: Partial<CatalogRule>): CatalogFile => ({
    ...NEXT_CATALOG,
    generic: { ...generic, dailyDecay: { ...generic.dailyDecay, appliesTo: [] } },
    rules: [{ ...rule('agreement_fulfilled'), ...over }],
  });

  it('accepts v4, v6 and the retired v5 as they are', () => {
    expect(validateCatalog(BASELINE_CATALOG)).toEqual([]);
    expect(validateCatalog(NEXT_CATALOG)).toEqual([]);
    expect(validateCatalog(RETIRED_CATALOG_V5)).toEqual([]);
    expect(NEXT_CATALOG.legalReview).toEqual({
      reviewed: true,
      reviewedBy: 'Legal',
      reviewedOn: '2026-12-03',
    });
  });

  it.each([
    'item_purchase',
    'order_paid',
    'plus_subscription',
    'donation_made',
    'faircoin_holding',
    'council_fine',
    'municipal_debt',
    'tax_registration',
    'permit_procedure',
    'religion_declared',
    'criminal_record',
    'police_report',
    'court_ruling',
    'political_opinion',
    'health_status',
    'private_life',
    'being_reported',
    'jury_minority',
    'appeal_filed',
    'complaint_made',
    'consent_withdraw',
    'account_inactive',
    'login_streak',
  ])('rejects a rule about `%s`', (ruleId) => {
    expect(legalProblems(synthetic({ ruleId }))).not.toEqual([]);
  });

  it('rejects a rule with no lawful basis', () => {
    expect(legalProblems(synthetic({ basis: undefined })).join()).toContain('lawful basis');
  });

  it('only lets a report cost points on a finding of bad faith', () => {
    const lazy = { ...rule('report_bad_faith'), findingCodes: undefined };
    expect(legalProblems(synthetic(lazy)).join()).toContain('bad faith');
  });

  it('needs a certain, due, undisputed debt and prior notice for a default', () => {
    const rushed = { ...rule('agreement_default'), attestations: ['prior_notice_given' as const] };
    expect(legalProblems(synthetic(rushed)).join()).toContain('certain, due, undisputed');
  });

  it('expires every deduction after twelve months and never makes one automatic', () => {
    const forever = { ...rule('misconduct_minor'), expiresAfterMonths: undefined, automatic: true };
    expect(legalProblems(synthetic(forever)).join()).toMatch(
      /never automatic[\s\S]*expires after 12/,
    );
    for (const deduction of NEXT_CATALOG.rules.filter((r) => r.points < 0)) {
      expect(deduction.expiresAfterMonths, deduction.ruleId).toBe(12);
      expect(deduction.automatic, deduction.ruleId).toBe(false);
    }
  });

  it('carries only the four fixed tiers', () => {
    expect(new Set(NEXT_CATALOG.rules.map((r) => Math.abs(r.points)))).toEqual(
      new Set([0.01, 1, 10, 50]),
    );
  });

  it('takes effect only from a recorded date, at least 30 days after the announcement', () => {
    expect(effectiveDateProblem(new Date('2027-01-01T23:59:59.000Z'))).toContain('30 days');
    expect(effectiveDateProblem(new Date('2027-01-02T00:00:00.000Z'))).toBeNull();
    const from = new Date('2027-01-02T00:00:00.000Z');
    expect(catalogAt(new Date('2027-01-01T00:00:00.000Z'), from).version).toBe(4);
    expect(catalogAt(from, from).version).toBe(6);
    expect(catalogAt(new Date('2030-01-01T00:00:00.000Z'), null).version).toBe(4);
  });

  const PAIRED = [
    'agreement_formalized',
    'agreement_fulfilled',
    'agreement_fulfilled_clean',
    'interaction_attested',
  ];

  it('counts a pair once per rolling 12 months on agreements and counterpart attestations', () => {
    const paired = NEXT_CATALOG.rules.filter((r) => r.pair);
    expect(paired.map((r) => r.ruleId).sort()).toEqual(PAIRED);
    for (const r of paired) expect(r.pair, r.ruleId).toEqual({ windowMonths: 12 });
  });

  it('refuses any other pair period in a catalog still in use', () => {
    for (const pair of [{ windowDays: 90 }, { windowDays: 365 }, { windowMonths: 3 }]) {
      expect(legalProblems(synthetic({ pair })).join()).toContain('rolling 12 months');
    }
    expect(legalProblems(synthetic({ pair: { windowMonths: 12 } }))).toEqual([]);
  });

  it('changes nothing from v5 but the pair period', () => {
    const rulesWithoutPair = (catalog: CatalogFile) =>
      catalog.rules.map(({ pair: _pair, ...rest }) => rest);
    expect(rulesWithoutPair(NEXT_CATALOG)).toEqual(rulesWithoutPair(RETIRED_CATALOG_V5));
    expect(NEXT_CATALOG.generic).toEqual(RETIRED_CATALOG_V5.generic);
    expect(NEXT_CATALOG.announcedAt).toBe(RETIRED_CATALOG_V5.announcedAt as string);
  });

  it.each([
    ['2027-03-01T12:00:00.000Z', '2026-03-01T12:00:00.000Z'],
    // A span holding a leap day is still 12 months, not 365 days.
    ['2028-03-01T00:00:00.000Z', '2027-03-01T00:00:00.000Z'],
    // A day the earlier year lacks is its last day of that month, never the next one.
    ['2028-02-29T23:00:00.000Z', '2027-02-28T23:00:00.000Z'],
  ])('starts the rolling 12 months before %s at %s', (now, start) => {
    expect(pairWindowStart({ windowMonths: 12 }, new Date(now)).toISOString()).toBe(start);
  });

  it('has a committed copy for Legal that is exactly what the code prices from', () => {
    const docs = path.resolve(__dirname, '../../../../docs/ethos');
    // Regenerate with `bun scripts/export-ethos-catalog.ts` in packages/backend.
    for (const catalog of [NEXT_CATALOG, RETIRED_CATALOG_V5]) {
      const file = path.join(docs, `catalog-v${catalog.version}`);
      expect(readFileSync(`${file}.md`, 'utf8')).toBe(catalogMarkdown(catalog));
      // The JSON is compared as data: the repository's formatter owns its layout.
      expect(JSON.parse(readFileSync(`${file}.json`, 'utf8'))).toEqual(
        JSON.parse(catalogJson(catalog)),
      );
    }
  });
});

describe('the activation gates', () => {
  const complete = {
    ...SETTINGS_OFF,
    ledgerEnabled: true,
    active: true,
    catalogReviewedVersion: 6,
    legalDocsPublishedVersion: '1.0',
    art27RepresentativeAppointedAt: new Date('2026-12-01'),
    dpiaClosedAt: new Date('2026-12-02'),
  };

  it('allows scoring with every gate recorded, and everything off by default', () => {
    expect(settingsProblem(complete)).toBeNull();
    expect(settingsProblem(SETTINGS_OFF)).toBeNull();
    expect(SETTINGS_OFF.euEeaEnabled).toBe(false);
  });

  it.each([
    ['ledgerEnabled', false],
    ['catalogReviewedVersion', null],
    ['legalDocsPublishedVersion', null],
  ] as const)('refuses activation without %s', (gate, missing) => {
    expect(settingsProblem({ ...complete, [gate]: missing })).toContain(gate);
  });

  it.each(['art27RepresentativeAppointedAt', 'dpiaClosedAt'] as const)(
    'activates outside the EEA without %s, and refuses to open the EU/EEA without it',
    (gate) => {
      const partial = { ...complete, [gate]: null };
      expect(settingsProblem(partial)).toBeNull();
      expect(settingsProblem({ ...partial, euEeaEnabled: true })).toContain(gate);
      // Even a row written around the validation does not open it.
      expect(euEeaOpen({ ...partial, euEeaEnabled: true })).toBe(false);
    },
  );

  it('refuses to schedule v6 early or before its review is recorded', () => {
    const early = { ...complete, nextCatalogEffectiveFrom: new Date('2026-12-10T00:00:00.000Z') };
    expect(settingsProblem(early)).toContain('30 days');
    const unreviewed = {
      ...complete,
      // v5's review does not cover the version that replaced it.
      catalogReviewedVersion: 5,
      nextCatalogEffectiveFrom: new Date('2027-02-01T00:00:00.000Z'),
    };
    expect(settingsProblem(unreviewed)).toContain('legal review');
  });

  it('processes only people known to live outside the EEA until the EU/EEA is enabled', () => {
    expect(regionAllows(complete, null)).toBe(false);
    expect(regionAllows(complete, { outsideEea: false })).toBe(false);
    expect(regionAllows(complete, { outsideEea: true })).toBe(true);
    const open = { ...complete, euEeaEnabled: true };
    expect(settingsProblem(open)).toBeNull();
    expect(regionAllows(open, null)).toBe(true);
    expect(regionAllows(open, { outsideEea: false })).toBe(true);
  });
});

describe('the collusion graph check', () => {
  const config = generic.reciprocity;
  let n = 0;
  const gain = (userId: string, actorId: string): Edge => {
    n += 1;
    return { id: `e${n}`, userId, actorId };
  };

  it('flags gains that come from a small circle the person also rewards', () => {
    const edges = [
      gain('a', 'b'),
      gain('a', 'c'),
      gain('a', 'd'),
      gain('b', 'a'),
      gain('c', 'a'),
      gain('d', 'a'),
    ];
    const rings = detectRings(edges, config);
    expect(rings.map((r) => r.userId)).toEqual(['a']);
    expect(rings[0]).toMatchObject({ counterparties: 3, share: 1 });
    expect(rings[0]?.edgeIds).toHaveLength(3);
  });

  it('leaves a person endorsed by strangers alone', () => {
    const edges = ['b', 'c', 'd', 'e', 'f'].map((actor) => gain('a', actor));
    expect(detectRings(edges, config)).toEqual([]);
  });

  it('leaves alone mutual gains that are a minority of what a person got', () => {
    const edges = [
      gain('a', 'b'),
      gain('b', 'a'),
      ...['c', 'd', 'e', 'f'].map((actor) => gain('a', actor)),
    ];
    expect(detectRings(edges, config)).toEqual([]);
  });

  it('needs a minimum of events before calling anything a pattern', () => {
    expect(detectRings([gain('a', 'b'), gain('b', 'a')], config)).toEqual([]);
  });
});

describe('what a catalog file may not do', () => {
  const sound = NEXT_CATALOG;
  const problems = (over: Partial<CatalogFile>) =>
    validateCatalog({ ...sound, ...over }).join('; ');

  it('lists a rule twice, move more than 50, or carry a figure outside the tiers', () => {
    const first = rule('agreement_fulfilled');
    expect(problems({ rules: [first, first] })).toContain('listed twice');
    expect(problems({ rules: [{ ...first, points: 60 }] })).toContain('more than 50');
    expect(problems({ rules: [{ ...first, points: 7 }] })).toContain('fixed tier');
    expect(problems({ rules: [{ ...first, context: undefined }] })).toContain('names its category');
  });

  it('file a deduction outside `penalty`, or decay something that is not a repeatable gain', () => {
    const cut = rule('misconduct_minor');
    expect(problems({ rules: [{ ...cut, category: 'trust' }] })).toContain('filed under');
    expect(
      problems({
        generic: {
          ...generic,
          dailyDecay: { ...generic.dailyDecay, appliesTo: ['misconduct_minor'] },
        },
        rules: [cut],
      }),
    ).toContain('repeatable gain');
  });

  it('drift from the published prohibited purposes', () => {
    expect(problems({ generic: { ...generic, prohibitedPurposes: ['credit'] } })).toContain(
      'prohibited purposes',
    );
  });

  it('be loaded with points and a tier at once, or invalid', () => {
    const raw = {
      version: 9,
      status: 'proposed',
      formula: 'fixed',
      rules: [
        {
          ruleId: 'odd_rule',
          category: 'trust',
          severity: 'minor',
          direction: 'gain',
          description: 'x',
          cooldownInMinutes: 0,
          oncePerUser: false,
          reportableBy: 'first_party',
          automatic: true,
        },
      ],
    };
    expect(() => loadCatalog(raw)).toThrow('severity');
    expect(() =>
      loadCatalog({
        ...raw,
        rules: [{ ...raw.rules[0], severity: undefined, direction: undefined, points: 99 }],
      }),
    ).toThrow('invalid');
  });

  it('is not scheduled by a settings change that has no review', () => {
    expect(
      settingsProblem({
        ...SETTINGS_OFF,
        nextCatalogEffectiveFrom: new Date('2027-02-01T00:00:00.000Z'),
      }),
    ).toContain('legal review');
  });
});

describe('the switches as the public status reports them', () => {
  const gates = {
    catalogReviewedVersion: 6,
    legalDocsPublishedVersion: '1.0',
    art27RepresentativeAppointedAt: new Date('2026-12-01T00:00:00.000Z'),
    dpiaClosedAt: new Date('2026-12-02T00:00:00.000Z'),
  };

  it('is all off with no settings record', () => {
    expect(effectiveSwitches(SETTINGS_OFF)).toEqual({
      active: false,
      ledgerEnabled: false,
      euEeaEnabled: false,
    });
  });

  it('reports scoring only with the ledger answering too, whatever a row says', () => {
    // The database refuses this row; the report must still not trust it.
    const odd = { ...SETTINGS_OFF, ...gates, active: true, ledgerEnabled: false };
    expect(effectiveSwitches(odd).active).toBe(false);
    expect(effectiveSwitches({ ...odd, ledgerEnabled: true })).toMatchObject({
      active: true,
      ledgerEnabled: true,
    });
  });

  it('agrees with settingsProblem about when scoring can be on', () => {
    const on = { ...SETTINGS_OFF, ...gates, active: true, ledgerEnabled: true };
    expect(settingsProblem(on)).toBeNull();
    expect(effectiveSwitches(on).active).toBe(true);
    // Missing a legal gate: refused to activate, and a row that got there anyway is not ledger-gated here.
    expect(settingsProblem({ ...on, legalDocsPublishedVersion: null })).not.toBeNull();
  });

  it('reports the EU/EEA open only with its switch and both gates', () => {
    const base = { ...SETTINGS_OFF, ...gates };
    expect(effectiveSwitches({ ...base, euEeaEnabled: true }).euEeaEnabled).toBe(true);
    expect(effectiveSwitches({ ...base, euEeaEnabled: false }).euEeaEnabled).toBe(false);
    expect(
      effectiveSwitches({ ...base, euEeaEnabled: true, dpiaClosedAt: null }).euEeaEnabled,
    ).toBe(false);
    expect(
      effectiveSwitches({ ...base, euEeaEnabled: true, art27RepresentativeAppointedAt: null })
        .euEeaEnabled,
    ).toBe(false);
  });
});
