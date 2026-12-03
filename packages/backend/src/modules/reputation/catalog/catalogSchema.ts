import { z } from 'zod';

import {
  REPUTATION_PROHIBITED_PURPOSES,
  ReputationAttestationSchema,
  ReputationCategorySchema,
  ReputationContextSchema,
  ReputationEvidenceKindSchema,
  ReputationPointsSchema,
  ReputationReporterSchema,
  ReputationSeverityTierSchema,
} from '@crowdsource.you/contracts';

/**
 * The shape of a catalog file.
 *
 * A catalog is DATA, versioned and public: the rules, and for a generic catalog the
 * formula's coefficients, caps, saturation curves, category lists, the actions that
 * get a daily decay, the pair rules and the evidence requirements. Nothing here is a
 * number in code, so changing a coefficient is a reviewed change to a JSON file that
 * bumps a version, never an edit to logic.
 *
 * STRICT, everywhere, and as a safety property rather than a style: the formula's
 * inputs are exactly the fields below, so a coefficient for "is an Oxy app", "pays
 * Oxy", "has Plus" or any other commercial relationship cannot be expressed, and a
 * file that tries is refused at load.
 */

const PositiveInt = z.number().int().positive();
const Positive = z.number().positive();

/**
 * Why a rule is allowed to exist. A CLOSED allow-list, which is the structural
 * half of the legal rules: a rule about a purchase, a subscription, a donation, a
 * holding, a municipal fine or finishing a public-service procedure has no basis
 * it could declare (`legalValidator.ts` is the other half).
 */
export const RULE_BASES = [
  'content_authored',
  'content_policy_finding',
  'community_signal',
  'identity_verification',
  'jury_service',
  'agreement_event',
  'in_person_event',
  'in_person_conduct_finding',
  'report_accuracy',
] as const;
export type RuleBasis = (typeof RULE_BASES)[number];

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
  /** Once per target entity (a dispute, an event) per person, ever. */
  oncePerTarget: z.literal(true).optional(),
  /** Points of this rule's deductions one person can lose in a rolling window. */
  deductionCap: z.strictObject({ points: Positive, windowDays: PositiveInt }).optional(),
});

export const CatalogRuleSchema = z.strictObject({
  ruleId: z.string().regex(/^[a-z][a-z0-9_]*$/),
  /** A fixed catalog: the points, as data. A generic rule derives them. */
  points: ReputationPointsSchema.optional(),
  /** A generic rule: the fixed tier and the direction, instead of `points`. */
  severity: ReputationSeverityTierSchema.optional(),
  direction: z.enum(['gain', 'deduction']).optional(),
  context: ReputationContextSchema.optional(),
  basis: z.enum(RULE_BASES).optional(),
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
  /** Which principal of the decided case the deduction or gain is about. */
  subjectRole: z.enum(['author', 'reporter']).optional(),
  /** The jury must have confirmed one of these findings (bad-faith reporting, say). */
  findingCodes: z.array(z.string().min(1)).min(1).optional(),
  /** The report must name an actor (organizer, counterparty). */
  requiresActor: z.literal(true).optional(),
  /** The report must name the entity it is about (an event, a dispute). */
  requiresTarget: z.literal(true).optional(),
  evidence: z
    .strictObject({
      kinds: z.array(ReputationEvidenceKindSchema).min(1),
      /** `false`: a counterparty's attestation on its own earns nothing. */
      counterpartyAloneCounts: z.boolean(),
    })
    .optional(),
  /**
   * Each UNORDERED pair of people counts at most once per rolling window for this
   * rule. The published period is in calendar months; `windowDays` is how the retired
   * v5 file wrote it, and `legalValidator.ts` refuses it in any catalog still in use.
   */
  pair: z
    .union([
      z.strictObject({ windowMonths: PositiveInt }),
      z.strictObject({ windowDays: PositiveInt }),
    ])
    .optional(),
  /** What the person causing the award must be, when the rule has an actor. */
  actor: z
    .strictObject({
      excludeTiers: z.array(z.enum(['restricted', 'new'])),
      minTenureDays: z.number().int().nonnegative(),
    })
    .optional(),
  /** An event organized counts only with enough verified, independent attendees. */
  independentAttendees: z
    .strictObject({
      min: PositiveInt,
      attendanceRuleId: z.string(),
      reciprocalWindowDays: PositiveInt,
    })
    .optional(),
  attestations: z.array(ReputationAttestationSchema).min(1).optional(),
  /** Months after which the row stops counting. Applies only to rows written under this version. */
  expiresAfterMonths: PositiveInt.optional(),
  /** Rules of an earlier catalog this one replaces: the planned remap, as data. */
  supersedes: z.array(z.string()).optional(),
});

/**
 * Source weight `sw-v1`:
 * `w = clamp(intercept + reliability*F + users*U + age*A, min, max)` with
 * `F = upheld / (reviewed + priorReviewed)`, `U = min(1, log10(1 + users) / saturationLog10)`,
 * `A = min(1, log2(1 + months) / log2(1 + saturationMonths))`.
 */
export const SourceWeightSchema = z.strictObject({
  version: PositiveInt,
  formula: z.literal('sw-v1'),
  intercept: Positive,
  reliability: z.strictObject({ coefficient: Positive, priorReviewed: PositiveInt }),
  users: z.strictObject({
    coefficient: Positive,
    saturationLog10: Positive,
    windowDays: PositiveInt,
  }),
  age: z.strictObject({ coefficient: Positive, saturationMonths: PositiveInt }),
  clamp: z.strictObject({ min: Positive, max: Positive }),
  /** What a source with no computed weight is worth. */
  newSource: Positive,
  recompute: z.literal('monthly'),
  /** `new = smoothing * old + (1 - smoothing) * computed`. */
  smoothing: z.number().min(0).lt(1),
  /** What a fraud finding does, at once. */
  fraud: z.strictObject({
    weight: z.literal(0),
    revokeCredentials: z.literal(true),
    reverseEvents: z.literal(true),
  }),
});

export const GenericFormulaSchema = z.strictObject({
  /** The only magnitudes a generic rule may carry. */
  severityPoints: z.strictObject({
    minimal: Positive,
    minor: Positive,
    serious: Positive,
    very_serious: Positive,
  }),
  /** `points = clamp(base x sourceWeight x dailyDecay x perSourceDecay, min, max)`. */
  clamp: z.strictObject({ min: z.number().negative(), max: Positive }),
  /**
   * The n-th event of the UTC day, per (person, rule), pays `base^(n-1)`. Only the
   * listed rules, only repeatable gains: never a deduction, never once-per-person.
   */
  dailyDecay: z.strictObject({
    base: z.number().gt(0).lt(1),
    day: z.literal('utc'),
    appliesTo: z.array(z.string()),
  }),
  /**
   * `1 / (1 + max(0, P - freePoints) / divisor)`, with `P` the positive points this
   * person already got from this SOURCE in the window. Several applications of one
   * operator are one source; an independent source starts at 1. Gains only.
   */
  perSourceDecay: z.strictObject({
    windowDays: PositiveInt,
    freePoints: z.number().nonnegative(),
    divisor: Positive,
  }),
  sourceWeight: SourceWeightSchema,
  /**
   * The deterministic collusion check: a person whose gains in the window are mostly
   * from a few counterparties who got gains from them has those gains zeroed by
   * compensating rows and flagged for a human.
   */
  reciprocity: z.strictObject({
    windowDays: PositiveInt,
    mutualShare: z.number().gt(0).lte(1),
    maxCounterparties: PositiveInt,
    /** Below this many gains with an actor there is no pattern to speak of. */
    minAwards: PositiveInt,
  }),
  /**
   * The least total a THIRD PARTY or service is ever shown, so a figure can never be
   * low enough to shut a person out of an essential service. The person's own view
   * and the ledger are unchanged.
   */
  floorTotal: z.number(),
  /** The purposes no read may be for, whatever a tenant declares. */
  prohibitedPurposes: z.array(z.enum(REPUTATION_PROHIBITED_PURPOSES)).min(1),
});

export const CatalogSchema = z.strictObject({
  version: PositiveInt,
  /** `active` is the baseline. `proposed` becomes active only through its effective date. */
  status: z.enum(['active', 'proposed', 'retired']),
  /** `fixed`: each rule's points as written. `generic`: the formula. */
  formula: z.enum(['fixed', 'generic']),
  announcedAt: z.iso.datetime().optional(),
  legalReview: z
    .strictObject({
      reviewed: z.boolean(),
      reviewedBy: z.string(),
      reviewedOn: z.iso.date(),
    })
    .optional(),
  notes: z.array(z.string()).optional(),
  generic: GenericFormulaSchema.optional(),
  rules: z.array(CatalogRuleSchema).min(1),
});

export type PairWindow = NonNullable<z.infer<typeof CatalogRuleSchema>['pair']>;
export type CatalogRuleInput = z.infer<typeof CatalogRuleSchema>;
/** A rule with its points resolved: what the ledger prices from. */
export type CatalogRule = CatalogRuleInput & { readonly points: number };
export type GenericFormula = z.infer<typeof GenericFormulaSchema>;
export type SourceWeightConfig = z.infer<typeof SourceWeightSchema>;
export type CatalogFile = Omit<z.infer<typeof CatalogSchema>, 'rules'> & {
  readonly rules: readonly CatalogRule[];
};
