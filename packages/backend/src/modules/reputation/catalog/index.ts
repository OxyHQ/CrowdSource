import {
  REPUTATION_PROHIBITED_PURPOSES,
  ReputationRuleSchema,
  type ReputationRule,
} from '@crowdsource.you/contracts';

import { CATALOG_NOTICE_DAYS, REPUTATION_SINGLE_EVENT_CAP } from '../constants';
import { toCenti } from '../points';
import catalogV4 from './catalog.v4.json';
import catalogV5 from './catalog.v5.json';
import catalogV6 from './catalog.v6.json';
import { CatalogSchema, type CatalogFile, type CatalogRule } from './catalogSchema';
import { legalProblems } from './legalValidator';

/**
 * The reputation catalogs: every version this service has priced anything under, or
 * announced.
 *
 * The rules are data (`catalog.v4.json`, `catalog.v5.json`, `catalog.v6.json`),
 * validated here at load.
 * There is no table and no endpoint that edits a rule, so nobody can re-price an
 * action and thereby move a person's standing by hand; changing a rule is a reviewed
 * change to a file that bumps a version. A ledger row keeps the version that priced
 * it, so a later catalog never reprices history.
 *
 * v4 is the baseline. v6 is announced and takes effect only at the date recorded in
 * the reputation settings, which must be at least 30 days after its announcement:
 * landing it changes nothing on its own. v5 is retired: v6 superseded it before it
 * ever took effect, and it is kept as the record of what was announced.
 */

export type { CatalogFile, CatalogRule };

/** What a catalog must satisfy beyond its schema. Returns the problems, empty when sound. */
export function validateCatalog(catalog: CatalogFile): string[] {
  const problems: string[] = [...legalProblems(catalog)];
  const generic = catalog.generic;
  const seen = new Set<string>();
  if ((catalog.formula === 'generic') !== (generic !== undefined)) {
    problems.push('`generic` is present exactly when the formula is `generic`');
  }
  for (const rule of catalog.rules) {
    if (seen.has(rule.ruleId)) problems.push(`${rule.ruleId}: listed twice`);
    seen.add(rule.ruleId);
    if (Math.abs(toCenti(rule.points)) > REPUTATION_SINGLE_EVENT_CAP * 100) {
      problems.push(`${rule.ruleId}: moves more than ${REPUTATION_SINGLE_EVENT_CAP} points`);
    }
    if (rule.points < 0 && rule.automatic) {
      problems.push(`${rule.ruleId}: a deduction can never be automatic`);
    }
    if (rule.points < 0 && rule.category !== 'penalty') {
      problems.push(`${rule.ruleId}: a deduction is filed under \`penalty\``);
    }
    if (generic) {
      if (!rule.context) problems.push(`${rule.ruleId}: a generic rule names its category`);
      if (!rule.severity || Math.abs(rule.points) !== generic.severityPoints[rule.severity]) {
        problems.push(`${rule.ruleId}: a generic rule carries a fixed tier`);
      }
    }
  }
  if (generic) {
    for (const ruleId of generic.dailyDecay.appliesTo) {
      const rule = catalog.rules.find((candidate) => candidate.ruleId === ruleId);
      if (!rule || rule.points <= 0 || rule.oncePerUser) {
        problems.push(`${ruleId}: a daily decay applies only to a repeatable gain`);
      }
    }
    if (
      [...generic.prohibitedPurposes].sort().join() !==
      [...REPUTATION_PROHIBITED_PURPOSES].sort().join()
    ) {
      problems.push('the prohibited purposes must match the published set');
    }
  }
  return problems;
}

/** Parse a catalog file, resolve each generic rule's points from its tier, and validate it. */
export function loadCatalog(raw: unknown): CatalogFile {
  const parsed = CatalogSchema.parse(raw);
  const rules = parsed.rules.map((rule): CatalogRule => {
    if (rule.points !== undefined && rule.severity === undefined && rule.direction === undefined) {
      return { ...rule, points: rule.points };
    }
    const tiers = parsed.generic?.severityPoints;
    if (rule.points !== undefined || !rule.severity || !rule.direction || !tiers) {
      throw new Error(
        `Reputation catalog v${parsed.version}: ${rule.ruleId} carries either points, or a severity with a direction in a generic catalog.`,
      );
    }
    const magnitude = tiers[rule.severity];
    return { ...rule, points: rule.direction === 'gain' ? magnitude : -magnitude };
  });
  const catalog: CatalogFile = { ...parsed, rules };
  const problems = validateCatalog(catalog);
  if (problems.length > 0) {
    throw new Error(`Reputation catalog v${catalog.version} is invalid: ${problems.join('; ')}`);
  }
  return catalog;
}

export const BASELINE_CATALOG: CatalogFile = loadCatalog(catalogV4);
export const RETIRED_CATALOG_V5: CatalogFile = loadCatalog(catalogV5);
export const NEXT_CATALOG: CatalogFile = loadCatalog(catalogV6);

/** Every registered catalog, oldest first. */
export const CATALOGS: readonly CatalogFile[] = Object.freeze([
  BASELINE_CATALOG,
  RETIRED_CATALOG_V5,
  NEXT_CATALOG,
]);

if (
  BASELINE_CATALOG.status !== 'active' ||
  RETIRED_CATALOG_V5.status !== 'retired' ||
  NEXT_CATALOG.status !== 'proposed'
) {
  throw new Error(
    'v4 is the active baseline, v5 retired and v6 proposed until its effective date.',
  );
}

/** The version the generic catalog began at: rows from it on were priced by the formula. */
export const FIRST_GENERIC_CATALOG_VERSION = RETIRED_CATALOG_V5.version;

/**
 * The catalog version Oxy Trust's rules ended at. Rows moved from Oxy are stamped
 * with it: their `points` are authoritative and are NEVER recomputed from it, and
 * the cutover reports every moved row whose figure differs from this version's.
 */
export const LEGACY_CATALOG_VERSION = BASELINE_CATALOG.version;

/**
 * The problem with an effective date for the next catalog, or `null`. At least 30 days after the
 * announcement, and only a reviewed catalog.
 */
export function effectiveDateProblem(effectiveFrom: Date): string | null {
  const name = `catalog v${NEXT_CATALOG.version}`;
  if (!NEXT_CATALOG.legalReview?.reviewed) return `${name} has not passed legal review`;
  const announced = new Date(NEXT_CATALOG.announcedAt ?? Number.NaN);
  const earliest = announced.getTime() + CATALOG_NOTICE_DAYS * 24 * 60 * 60 * 1000;
  if (!(effectiveFrom.getTime() >= earliest)) {
    return `${name} needs at least ${CATALOG_NOTICE_DAYS} days of notice: the earliest effective date is ${new Date(earliest).toISOString()}`;
  }
  return null;
}

/** The catalog that prices an award reported at `now`. */
export function catalogAt(now: Date, nextEffectiveFrom: Date | null): CatalogFile {
  return nextEffectiveFrom !== null && now.getTime() >= nextEffectiveFrom.getTime()
    ? NEXT_CATALOG
    : BASELINE_CATALOG;
}

export function findRule(catalog: CatalogFile, ruleId: string): CatalogRule | undefined {
  return catalog.rules.find((rule) => rule.ruleId === ruleId);
}

/**
 * Whether a human decision must stand behind a change under this rule: every
 * deduction, and any gain that is not objectively verifiable.
 */
export function requiresDecision(rule: CatalogRule): boolean {
  return rule.points < 0 || !rule.automatic;
}

/** A rule as the rules endpoint serves it. */
export function toWireRule(rule: CatalogRule): ReputationRule {
  return ReputationRuleSchema.parse({
    ruleId: rule.ruleId,
    points: rule.points,
    category: rule.category,
    description: rule.description,
    cooldownInMinutes: rule.cooldownInMinutes,
    oncePerUser: rule.oncePerUser,
    reportableBy: rule.reportableBy,
    requiresDecision: requiresDecision(rule),
    ...(rule.limits ? { limits: rule.limits } : {}),
    ...(rule.context ? { context: rule.context } : {}),
    ...(rule.expiresAfterMonths ? { expiresAfterMonths: rule.expiresAfterMonths } : {}),
    ...(rule.attestations ? { attestations: rule.attestations } : {}),
    ...(rule.evidence ? { evidence: rule.evidence } : {}),
  });
}
