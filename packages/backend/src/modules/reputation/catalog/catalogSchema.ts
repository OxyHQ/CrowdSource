import { z } from 'zod';

import {
  ReputationCategorySchema,
  ReputationPointsSchema,
  ReputationReporterSchema,
} from '@crowdsource.you/contracts';

/**
 * The shape of a catalog file.
 *
 * A catalog is DATA, versioned and public. The points are in a JSON file beside
 * this one, never in logic, so re-pricing an action is a reviewed change to a data
 * file that bumps a version, and a ledger row keeps the version that priced it.
 *
 * STRICT, everywhere, and as a safety property rather than a style: a rule's
 * fields are exactly the ones below, so a field for "is an Oxy app", "pays Oxy",
 * "has Plus" or any commercial relationship cannot be expressed, and a file that
 * tries is refused at load.
 */

const PositiveInt = z.number().int().positive();

/** Ledger-enforced bounds on one rule. They count PAYING awards. */
export const RuleLimitsSchema = z.strictObject({
  /** Awards one person can receive for the rule, ever. */
  perPersonLifetime: PositiveInt.optional(),
  /** Awards one person can receive for the rule per rolling 24 hours. */
  perPersonPerDay: PositiveInt.optional(),
  /** Awards one actor can cause for the rule per rolling 24 hours. */
  perActorPerDay: PositiveInt.optional(),
  /** One actor pays one person at most once for the rule, ever. */
  oncePerActorPerPerson: z.literal(true).optional(),
});

export const CatalogRuleSchema = z.strictObject({
  ruleId: z.string().regex(/^[a-z][a-z0-9_]*$/),
  points: ReputationPointsSchema,
  category: ReputationCategorySchema,
  description: z.string().min(1),
  cooldownInMinutes: z.number().int().nonnegative(),
  oncePerUser: z.boolean(),
  reportableBy: ReputationReporterSchema,
  /**
   * A gain that is objectively verifiable from signed evidence may be automatic.
   * Every other gain, and every deduction, needs a jury decision.
   */
  automatic: z.boolean(),
  limits: RuleLimitsSchema.optional(),
});

export const CatalogSchema = z.strictObject({
  version: PositiveInt,
  /** Exactly one catalog is `active`; `proposed` and `retired` never price an award. */
  status: z.enum(['active', 'proposed', 'retired']),
  /** `fixed`: each rule's points are applied as written. */
  formula: z.literal('fixed'),
  notes: z.array(z.string()).optional(),
  rules: z.array(CatalogRuleSchema).min(1),
});

export type CatalogRule = z.infer<typeof CatalogRuleSchema>;
export type CatalogFile = z.infer<typeof CatalogSchema>;
