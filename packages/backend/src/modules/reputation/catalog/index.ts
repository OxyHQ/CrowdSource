import { ReputationRuleSchema, type ReputationRule } from '@crowdsource.you/contracts';

import { REPUTATION_SINGLE_EVENT_CAP } from '../constants';
import { toCenti } from '../points';
import catalogV4 from './catalog.v4.json';
import { CatalogSchema, type CatalogFile, type CatalogRule } from './catalogSchema';

/**
 * The reputation catalogs: every version this service has priced anything under.
 *
 * The rules are data (`catalog.v4.json`), validated here at load. There is no
 * table and no endpoint that edits a rule, so nobody can re-price an action and
 * thereby move a person's standing by hand; changing a rule is a reviewed change
 * to a file that bumps a version. A ledger row keeps the version that priced it,
 * so a later catalog never reprices history.
 *
 * Exactly ONE catalog is active. `proposed` and `retired` versions are registered
 * for the record and never price an award, which is what makes landing a future
 * version a data change that cannot take effect by accident.
 */

export type { CatalogFile, CatalogRule };

/** What a catalog rule must satisfy beyond its schema. Returns the problems, empty when sound. */
export function validateCatalog(catalog: CatalogFile): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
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
  }
  return problems;
}

function load(raw: unknown): CatalogFile {
  const catalog = CatalogSchema.parse(raw);
  const problems = validateCatalog(catalog);
  if (problems.length > 0) {
    throw new Error(`Reputation catalog v${catalog.version} is invalid: ${problems.join('; ')}`);
  }
  return catalog;
}

/** Every registered catalog, oldest first. */
export const CATALOGS: readonly CatalogFile[] = Object.freeze([load(catalogV4)]);

const activeCatalogs = CATALOGS.filter((catalog) => catalog.status === 'active');
if (activeCatalogs.length !== 1 || activeCatalogs[0] === undefined) {
  throw new Error(`Exactly one reputation catalog must be active; found ${activeCatalogs.length}.`);
}

/** The catalog that prices awards today. */
export const ACTIVE_CATALOG: CatalogFile = activeCatalogs[0];

/**
 * The catalog version Oxy Trust's rules ended at. Rows moved from Oxy are stamped
 * with it: their `points` are authoritative and are NEVER recomputed from it, and
 * the cutover reports every moved row whose figure differs from this version's.
 */
export const LEGACY_CATALOG_VERSION = 4;

const RULES_BY_ID: ReadonlyMap<string, CatalogRule> = new Map(
  ACTIVE_CATALOG.rules.map((rule) => [rule.ruleId, rule]),
);

/** The active catalog's rule for `ruleId`, or `undefined` when it prices nothing by that key. */
export function findRule(ruleId: string): CatalogRule | undefined {
  return RULES_BY_ID.get(ruleId);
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
  });
}
