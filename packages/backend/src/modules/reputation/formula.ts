import type { CatalogFile, CatalogRule } from './catalog/catalogSchema';
import { roundPoints } from './points';

/**
 * The fixed, public, versioned scoring formula. No ML and no model anywhere, in the
 * score or in the weights: a figure is arithmetic over data in the catalog file and
 * counts from the ledger, so anyone with the catalog and their rows can redo it.
 *
 * `points = clamp(base x sourceWeight x dailyDecay x perSourceDecay, -50, +50)`
 *
 * Under a `fixed` catalog (v4) every factor is 1 and the points are the rule's own.
 */

export interface Pricing {
  readonly points: number;
  readonly sourceWeight: number;
  /** 0 means no weighting was applied. */
  readonly sourceWeightVersion: number;
  readonly dailyDecay: number;
  readonly perSourceDecay: number;
}

export interface PricingContext {
  /** The source's weight for the rule's category. Unused by a fixed catalog. */
  readonly sourceWeight: number;
  /** Paying events of this rule this person already had in the current UTC day. */
  readonly priorToday: number;
  /** Positive points this person already got from this source in the window. */
  readonly positiveFromSource: number;
}

/** `base^(n-1)` for the n-th event of the day: only a listed, repeatable gain decays. */
export function dailyDecayFor(catalog: CatalogFile, rule: CatalogRule, priorToday: number): number {
  const config = catalog.generic?.dailyDecay;
  if (!config || rule.points <= 0 || rule.oncePerUser || !config.appliesTo.includes(rule.ruleId)) {
    return 1;
  }
  return config.base ** Math.max(0, priorToday);
}

/** `1 / (1 + max(0, P - free) / divisor)`: gains only; an independent source restarts at 1. */
export function perSourceDecayFor(
  catalog: CatalogFile,
  rule: CatalogRule,
  positiveFromSource: number,
): number {
  const config = catalog.generic?.perSourceDecay;
  if (!config || rule.points <= 0) return 1;
  return 1 / (1 + Math.max(0, positiveFromSource - config.freePoints) / config.divisor);
}

export function priceAward(
  catalog: CatalogFile,
  rule: CatalogRule,
  context: PricingContext,
): Pricing {
  const generic = catalog.generic;
  if (!generic) {
    return {
      points: rule.points,
      sourceWeight: 1,
      sourceWeightVersion: 0,
      dailyDecay: 1,
      perSourceDecay: 1,
    };
  }
  const dailyDecay = dailyDecayFor(catalog, rule, context.priorToday);
  const perSourceDecay = perSourceDecayFor(catalog, rule, context.positiveFromSource);
  const raw = rule.points * context.sourceWeight * dailyDecay * perSourceDecay;
  const points = roundPoints(Math.min(generic.clamp.max, Math.max(generic.clamp.min, raw)));
  return {
    points,
    sourceWeight: context.sourceWeight,
    sourceWeightVersion: generic.sourceWeight.version,
    // Kept strictly positive for the ledger's CHECK: a decay that rounds to nothing
    // still happened.
    dailyDecay: Math.max(dailyDecay, Number.MIN_VALUE),
    perSourceDecay,
  };
}
