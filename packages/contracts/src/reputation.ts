/**
 * The reputation ledger's wire shapes.
 *
 * One reputation system serves every person and every application: a catalog of
 * rules, an append-only ledger of every change, and a balance derived from it.
 * This module is the single definition of what crosses the wire. The backend
 * validates its OUTPUT against these schemas and its INPUT with the same award
 * schema the SDK's input type is derived from, so the two cannot disagree.
 *
 * Strictness follows the package rule (see `index.ts`):
 *
 *   * **`ReputationAwardSchema` is strict.** It arrives from an application, and
 *     the single thing an application may say is "this generic action occurred,
 *     and here is the evidence". There is deliberately NO `points`, `category`,
 *     `tier`, `weight`, `reason` or free-form `metadata` field: the figures and
 *     the user-visible reason come from the rule in the catalog, so an
 *     application cannot express "give this person N points" and nobody can
 *     re-price an action by hand, and case material has no field to travel in.
 *     A field this schema tolerated would be a field somebody could use to mint
 *     or to smuggle.
 *   * **Everything outbound is loose**, so a newer CrowdSource never breaks an
 *     older client.
 *
 * The closed value sets live here and not beside the database schema: the column
 * `CHECK`s, the route validation and the SDK's unions are all the same tuple, so
 * a seventh category cannot be added on one side only.
 *
 * Two views of a balance, and the split is the privacy model:
 *
 *   * {@link ReputationBalanceSummarySchema} — `total` and `trustTier`. All a
 *     consenting third party is ever given.
 *   * {@link ReputationBalanceSchema} — the subject's own view. It adds the
 *     platform's internal judgements about the person (`reliability`,
 *     `influence`, the positive / negative / per-category decomposition), which
 *     are a sanction history and a live readout of what an account is worth, and
 *     are therefore never shown to anyone else.
 */

import { z } from 'zod';

import {
  ExternalIdSchema,
  IdentifierSchema,
  Sha256DigestSchema,
  TimestampSchema,
} from './primitives.js';

/**
 * Points carry at most two decimals. The next catalog prices a published post at
 * 0.01, so the ledger stores hundredths; the check is on the hundredths, never
 * `multipleOf(0.01)`, which fails on the floating-point representation of values
 * like 0.07.
 */
export const ReputationPointsSchema = z
  .number()
  .refine(
    (value) => Number.isFinite(value) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
    {
      message: 'must have at most two decimals',
    },
  );

/* -------------------------------------------------------------------------- */
/*  Closed value sets                                                         */
/* -------------------------------------------------------------------------- */

/**
 * The bucket a rule and its transactions fall into. Drives the per-category
 * breakdown; every rule carries exactly one.
 *
 *  - `content`    — posts, comments, media a person authored.
 *  - `social`     — follows, endorsements, social interactions.
 *  - `trust`      — identity, verification and trust-graph signals.
 *  - `moderation` — reports filed, review outcomes.
 *  - `physical`   — real-world signals.
 *  - `penalty`    — negative adjustments for abuse and policy violations.
 *  - `other`      — anything that fits none of the above.
 */
export const REPUTATION_CATEGORIES = [
  'content',
  'social',
  'trust',
  'moderation',
  'physical',
  'penalty',
  'other',
] as const;
export const ReputationCategorySchema = z.enum(REPUTATION_CATEGORIES);
export type ReputationCategory = z.infer<typeof ReputationCategorySchema>;

/**
 * `active` rows count toward the balance. `reversed` marks an original that a
 * compensating row superseded; the pair nets to zero and nothing is deleted.
 */
export const REPUTATION_TRANSACTION_STATUSES = ['active', 'reversed'] as const;
export const ReputationTransactionStatusSchema = z.enum(REPUTATION_TRANSACTION_STATUSES);
export type ReputationTransactionStatus = z.infer<typeof ReputationTransactionStatusSchema>;

/**
 * Trust tiers, lowest to highest, plus the punitive `restricted`. Note it
 * doubles as the sanction marker: a restricted account is identifiable as such
 * from the tier alone, which is why a third party reads it only with consent.
 */
export const TRUST_TIERS = ['restricted', 'new', 'trusted', 'high_trust', 'verified'] as const;
export const TrustTierSchema = z.enum(TRUST_TIERS);
export type TrustTier = z.infer<typeof TrustTierSchema>;

/** What kind of entity an action targeted. */
export const REPUTATION_TARGET_ENTITY_TYPES = [
  'post',
  'comment',
  'report',
  'purchase',
  'event',
  'check_in',
  'manual_review',
  'user',
  'other',
] as const;
export const ReputationTargetEntityTypeSchema = z.enum(REPUTATION_TARGET_ENTITY_TYPES);
export type ReputationTargetEntityType = z.infer<typeof ReputationTargetEntityTypeSchema>;

/** Which weight axis an influence read asks for. */
export const REPUTATION_INFLUENCE_CONTEXTS = [
  'default',
  'report',
  'moderation',
  'ranking',
] as const;
export const ReputationInfluenceContextSchema = z.enum(REPUTATION_INFLUENCE_CONTEXTS);
export type ReputationInfluenceContext = z.infer<typeof ReputationInfluenceContextSchema>;

/**
 * The fixed severity tiers of the generic catalog: 0.01, 1, 10 and 50 points. The
 * only magnitudes a generic rule may carry, so no application can be priced
 * differently for the same action.
 */
export const REPUTATION_SEVERITY_TIERS = ['minimal', 'minor', 'serious', 'very_serious'] as const;
export const ReputationSeverityTierSchema = z.enum(REPUTATION_SEVERITY_TIERS);
export type ReputationSeverityTier = z.infer<typeof ReputationSeverityTierSchema>;

/**
 * The generic categories of the catalog. A rule lives in exactly one, and a source
 * is weighted per category: a tenant trusted for content is not thereby trusted for
 * in-person attestations.
 */
export const REPUTATION_CONTEXTS = [
  'content',
  'community',
  'dealings',
  'in_person',
  'moderation',
] as const;
export const ReputationContextSchema = z.enum(REPUTATION_CONTEXTS);
export type ReputationContext = z.infer<typeof ReputationContextSchema>;

/**
 * Facts a reporting application attests when a deduction rests on a legal
 * condition (an agreement default needs a certain, due, undisputed debt and prior
 * notice). They are claims the application is liable for, and the ledger records
 * that they were made; they carry no text.
 */
export const REPUTATION_ATTESTATIONS = [
  'debt_certain',
  'debt_due',
  'debt_undisputed',
  'prior_notice_given',
] as const;
export const ReputationAttestationSchema = z.enum(REPUTATION_ATTESTATIONS);
export type ReputationAttestation = z.infer<typeof ReputationAttestationSchema>;

/** Why points that were deducted come back. */
export const REPUTATION_RESTORATION_REASONS = [
  'obligation_settled',
  'decision_overturned',
  'appeal_upheld',
  'reported_in_error',
] as const;
export const ReputationRestorationReasonSchema = z.enum(REPUTATION_RESTORATION_REASONS);
export type ReputationRestorationReason = z.infer<typeof ReputationRestorationReasonSchema>;

/**
 * What a third party says it will use reputation for. Declared per tenant, stored,
 * and checked on every read. The prohibited set is a list of purposes the API terms
 * forbid to EVERY caller: a reputation figure must not decide credit, employment,
 * insurance, immigration or policing. `housing` is not in that set because Oxy's own
 * services may use it; the service refuses it to every third party.
 */
export const REPUTATION_PURPOSES = [
  'housing',
  'marketplace_trust',
  'community_moderation',
  'event_participation',
  'social_features',
  'service_eligibility',
] as const;
export const ReputationPurposeSchema = z.enum(REPUTATION_PURPOSES);
export type ReputationPurpose = z.infer<typeof ReputationPurposeSchema>;

export const REPUTATION_PROHIBITED_PURPOSES = [
  'credit',
  'employment',
  'insurance',
  'immigration',
  'policing',
] as const;
export type ReputationProhibitedPurpose = (typeof REPUTATION_PROHIBITED_PURPOSES)[number];

/**
 * Who may report an action to the ledger.
 *
 *  - `first_party` — an Oxy service. Reaching the ledger means holding the
 *    first-party authority, which no organization can grant itself.
 *  - `application` — any application holding the write scope.
 *
 * Declared per rule so the question "may this caller report this action" has one
 * answer, in the catalog, rather than a list in a route.
 */
export const REPUTATION_REPORTERS = ['first_party', 'application'] as const;
export const ReputationReporterSchema = z.enum(REPUTATION_REPORTERS);
export type ReputationReporter = z.infer<typeof ReputationReporterSchema>;

/**
 * What an application attaches to say an action really happened. Only a
 * REFERENCE travels: the ledger never stores the material itself, because it must
 * not hold case content.
 *
 *  - `signed_event`             — an event the application signed with its credential.
 *  - `counterparty_attestation` — a record the other party to the action signed.
 *  - `document_digest`          — the digest of a document both sides hold.
 *  - `jury_decision`            — a CrowdSource decision (the deduction path).
 */
export const REPUTATION_EVIDENCE_KINDS = [
  'signed_event',
  'counterparty_attestation',
  'document_digest',
  'jury_decision',
] as const;
export const ReputationEvidenceKindSchema = z.enum(REPUTATION_EVIDENCE_KINDS);
export type ReputationEvidenceKind = z.infer<typeof ReputationEvidenceKindSchema>;

export const ReputationEvidenceSchema = z.strictObject({
  kind: ReputationEvidenceKindSchema,
  /** The application's own id for the evidence. Opaque to CrowdSource. */
  reference: ExternalIdSchema,
  /** Pins the evidence to what existed when the action was reported. */
  digest: Sha256DigestSchema.optional(),
});
export type ReputationEvidence = z.infer<typeof ReputationEvidenceSchema>;

/* -------------------------------------------------------------------------- */
/*  The rules                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * One priced action. The catalog is in code and public: there is no table and no
 * endpoint that edits a rule, so nobody can re-price an action and thereby move a
 * person's standing by hand.
 */
/** Ledger-enforced bounds on one rule. Every limit counts paying awards, per rolling 24 hours unless named. */
export const ReputationRuleLimitsSchema = z.looseObject({
  /** Awards one person can receive for this rule, ever. */
  perPersonLifetime: z.number().int().positive().optional(),
  /** Awards one person can receive for this rule per day. */
  perPersonPerDay: z.number().int().positive().optional(),
  /** Awards one actor can cause for this rule per day (an endorser, say). */
  perActorPerDay: z.number().int().positive().optional(),
  /** One actor pays one person at most once for this rule, ever. */
  oncePerActorPerPerson: z.boolean().optional(),
});
export type ReputationRuleLimits = z.infer<typeof ReputationRuleLimitsSchema>;

export const ReputationRuleSchema = z.looseObject({
  /** The rule's stable key, e.g. `endorsement_received`. */
  ruleId: z.string(),
  /** Signed points, at most two decimals. Negative for a deduction. */
  points: ReputationPointsSchema,
  category: ReputationCategorySchema,
  description: z.string(),
  /** Per (person, rule) cooldown in minutes; `0` disables it. */
  cooldownInMinutes: z.number().int().nonnegative(),
  /** Earned at most once per person, ever. */
  oncePerUser: z.boolean(),
  reportableBy: ReputationReporterSchema,
  /**
   * A human decision is required before this rule changes anyone's points: every
   * deduction, and any gain that is not objectively verifiable. The report must
   * carry the `decisionId` of a jury decision (five jurors, three of five).
   */
  requiresDecision: z.boolean(),
  limits: ReputationRuleLimitsSchema.optional(),
  /** The generic category, in a generic catalog. */
  context: ReputationContextSchema.optional(),
  /** Months after which a deduction stops counting. Never applied to rows already written. */
  expiresAfterMonths: z.number().int().positive().optional(),
  /** What the report must attest for a deduction to stand. */
  attestations: z.array(ReputationAttestationSchema).optional(),
  /** Proof the rule needs: the kinds accepted, and whether a counterparty's word alone counts. */
  evidence: z
    .looseObject({
      kinds: z.array(ReputationEvidenceKindSchema),
      counterpartyAloneCounts: z.boolean(),
    })
    .optional(),
});
export type ReputationRule = z.infer<typeof ReputationRuleSchema>;

export const ReputationRulesResponseSchema = z.looseObject({
  /** The ACTIVE catalog version. A new version is announced at least 30 days ahead and never retroactive. */
  version: z.number().int().positive(),
  rules: z.array(ReputationRuleSchema),
});
export type ReputationRulesResponse = z.infer<typeof ReputationRulesResponseSchema>;

/* -------------------------------------------------------------------------- */
/*  The ledger                                                                */
/* -------------------------------------------------------------------------- */

/**
 * One immutable ledger entry. Entries are never deleted: a correction is a
 * compensating reversal written only by policy-driven code, never by a person.
 */
export const ReputationTransactionSchema = z.looseObject({
  id: z.string(),
  /** The subject whose balance moves. */
  userId: z.string(),
  /** Signed point delta, at most two decimals. */
  points: ReputationPointsSchema,
  /** The rule that priced it. With `rulesVersion` it explains the row. */
  ruleId: z.string(),
  /** The catalog version that priced it. A later catalog never reprices a row. */
  rulesVersion: z.number().int().positive(),
  category: ReputationCategorySchema,
  /** The application that reported the action. */
  applicationId: z.string().optional(),
  /** The application's own id for the originating event: the idempotency key. */
  sourceEventId: z.string().optional(),
  sourceActionType: z.string().optional(),
  targetEntityId: z.string().optional(),
  targetEntityType: ReputationTargetEntityTypeSchema.optional(),
  status: ReputationTransactionStatusSchema,
  /** Set only on a compensating reversal; names the original it reverses. */
  reversedTransactionId: z.string().optional(),
  /** Why the points moved, in words the person can read. Always the catalog's. */
  reason: z.string(),
  /** The jury decision behind a deduction (or a gain that needs one). */
  decisionId: z.string().optional(),
  /** What the application attached. A reference, never the material. */
  evidence: ReputationEvidenceSchema.optional(),
  /** The case the decision decided. An id, never its content. */
  caseId: z.string().optional(),
  /** When a deduction stops counting, if its catalog says so. */
  expiresAt: TimestampSchema.optional(),
  /** Why a reversal was written. */
  reversalBasis: z.string().optional(),
  /** How the figure was reached, so a row explains itself without recomputation. */
  factors: z
    .looseObject({
      sourceWeight: z.number(),
      sourceWeightVersion: z.number().int().nonnegative(),
      dailyDecay: z.number(),
      perSourceDecay: z.number(),
    })
    .optional(),
  /** Until when the person can appeal a deduction: 30 days from the row. */
  appealableUntil: TimestampSchema.optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ReputationTransaction = z.infer<typeof ReputationTransactionSchema>;

export const ReputationTransactionPageSchema = z.looseObject({
  items: z.array(ReputationTransactionSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type ReputationTransactionPage = z.infer<typeof ReputationTransactionPageSchema>;

/* -------------------------------------------------------------------------- */
/*  The balance — two views                                                   */
/* -------------------------------------------------------------------------- */

/** Per-category sums of a person's counted transactions. */
export const ReputationBreakdownSchema = z.looseObject({
  content: ReputationPointsSchema,
  social: ReputationPointsSchema,
  trust: ReputationPointsSchema,
  moderation: ReputationPointsSchema,
  physical: ReputationPointsSchema,
  /** The absolute sum of every negative transaction, across all categories. */
  penalties: ReputationPointsSchema,
});
export type ReputationBreakdown = z.infer<typeof ReputationBreakdownSchema>;

/**
 * Capped influence weights. Every weight is clamped to a configured range and a
 * restricted person is floored on every axis, so no single account dominates
 * ranking, moderation or reporting.
 *
 * These are weights on SELECTION and PRIORITY. None of them is the weight of a
 * vote: one qualified person, one vote.
 */
export const ReputationInfluenceSchema = z.looseObject({
  defaultWeight: z.number(),
  reportWeight: z.number(),
  moderationWeight: z.number(),
  rankingFeedbackWeight: z.number(),
});
export type ReputationInfluence = z.infer<typeof ReputationInfluenceSchema>;

/** Reliability signals derived from a person's reporting record. */
export const ReputationReliabilitySchema = z.looseObject({
  accurateReports: z.number().int().nonnegative(),
  rejectedReports: z.number().int().nonnegative(),
  /** accurate / (accurate + rejected), or a neutral 0.5 with no history. */
  reportAccuracyScore: z.number().min(0).max(1),
  /** Smoothed 0..1 abuse signal; high values force the `restricted` tier. */
  abuseScore: z.number().min(0).max(1),
});
export type ReputationReliability = z.infer<typeof ReputationReliabilitySchema>;

/** What a consenting third party reads: the total and the tier, nothing else. */
export const ReputationBalanceSummarySchema = z.looseObject({
  userId: z.string(),
  total: ReputationPointsSchema,
  trustTier: TrustTierSchema,
});

/**
 * What a SERVICE read of a person returns. `reviewableByJury` is always `true`: any
 * adverse decision a reader takes about a person on the strength of this figure
 * must offer that person a jury review, and the flag is the hook the reader's own
 * flow keys on. The API terms say so; this makes it impossible to read the figure
 * without being told.
 */
export const ReputationSubjectReadSchema = ReputationBalanceSummarySchema.extend({
  reviewableByJury: z.literal(true),
});
export type ReputationSubjectRead = z.infer<typeof ReputationSubjectReadSchema>;
export type ReputationBalanceSummary = z.infer<typeof ReputationBalanceSummarySchema>;

/** The subject's own view of their balance. */
export const ReputationBalanceSchema = ReputationBalanceSummarySchema.extend({
  positive: ReputationPointsSchema,
  negative: ReputationPointsSchema,
  breakdown: ReputationBreakdownSchema,
  influence: ReputationInfluenceSchema,
  reliability: ReputationReliabilitySchema,
  recalculatedAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ReputationBalance = z.infer<typeof ReputationBalanceSchema>;

/* -------------------------------------------------------------------------- */
/*  Conduct: strikes and standing                                              */
/* -------------------------------------------------------------------------- */

/**
 * What a person's ACTIVE conduct risk means. Its own axis: points earned never
 * cancel it, and it lapses with the risk. Shown to the person and to nobody else.
 */
export const CONDUCT_STANDINGS = ['good', 'watch', 'limited', 'restricted'] as const;
export const ConductStandingSchema = z.enum(CONDUCT_STANDINGS);
export type ConductStanding = z.infer<typeof ConductStandingSchema>;

/** Which axis a decision's consequence landed on. */
export const CONDUCT_EFFECT_TYPES = [
  'conduct_penalty',
  'report_abuse_penalty',
  'review_abuse_penalty',
] as const;
export const ConductEffectTypeSchema = z.enum(CONDUCT_EFFECT_TYPES);
export type ConductEffectType = z.infer<typeof ConductEffectTypeSchema>;

export const CONDUCT_EFFECT_STATUSES = ['applied', 'reversed'] as const;
export const CONDUCT_STRIKE_STATUSES = ['active', 'expired', 'reversed'] as const;

/** One consequence of a decision, as its subject reads it. No code, no content, no third party. */
export const ReputationConductEffectSchema = z.looseObject({
  id: IdentifierSchema,
  type: ConductEffectTypeSchema,
  status: z.enum(CONDUCT_EFFECT_STATUSES),
  points: ReputationPointsSchema,
  /** The risk this consequence carries while its strike is active. */
  activeRisk: z.number().min(0),
  strike: z.enum(CONDUCT_STRIKE_STATUSES).nullable(),
  expiresAt: TimestampSchema.nullable(),
  policyVersion: z.string(),
  decisionId: IdentifierSchema,
  appliedAt: TimestampSchema,
});
export type ReputationConductEffect = z.infer<typeof ReputationConductEffectSchema>;

export const ReputationConductSchema = z.looseObject({
  standing: ConductStandingSchema,
  activeRisk: z.number().min(0),
  activeStrikes: z.number().int().min(0),
  nextExpiryAt: TimestampSchema.nullable(),
  effects: z.array(ReputationConductEffectSchema),
});
export type ReputationConduct = z.infer<typeof ReputationConductSchema>;

export const ReputationInfluenceResultSchema = z.looseObject({
  context: ReputationInfluenceContextSchema,
  weight: z.number(),
  influence: ReputationInfluenceSchema,
});
export type ReputationInfluenceResult = z.infer<typeof ReputationInfluenceResultSchema>;

/* -------------------------------------------------------------------------- */
/*  The award                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * An application reporting that a generic action occurred, with the evidence.
 *
 * `sourceEventId` is REQUIRED, which is what the idempotency convention asks of
 * every retry-safe operation: it is the application's own id for the event, and
 * `(applicationId, sourceEventId)` is unique, so a retry returns the first
 * transaction instead of paying twice. The application is the credential's, never
 * a field here.
 *
 * `evidence` is required: an action reported with nothing behind it is not an
 * event. `actorId` names the person who caused it where there is one (the
 * endorser); when it is the subject, the report is a self-claim and earns nothing.
 * `decisionId` is the jury decision behind a deduction and is checked against the
 * caller's own decisions, not trusted.
 *
 * What is absent is the point of the type: see the module header.
 */
export const ReputationAwardSchema = z.strictObject({
  /** The Oxy account the action is about. */
  userId: IdentifierSchema,
  /** A key of the catalog. An unknown key is refused, never priced. */
  ruleId: IdentifierSchema,
  sourceEventId: ExternalIdSchema,
  evidence: ReputationEvidenceSchema,
  actorId: IdentifierSchema.optional(),
  /**
   * The jury decision behind a deduction, and the case it decided. BOTH are
   * checked against the caller's own records: the decision must be of that case,
   * and that case must name this person in the role the rule is about.
   */
  decisionId: IdentifierSchema.optional(),
  caseId: IdentifierSchema.optional(),
  attestations: z.array(ReputationAttestationSchema).max(8).optional(),
  sourceActionType: IdentifierSchema.optional(),
  targetEntityId: ExternalIdSchema.optional(),
  targetEntityType: ReputationTargetEntityTypeSchema.optional(),
});
export type ReputationAward = z.infer<typeof ReputationAwardSchema>;

/** The answer to an award: the row, and whether this call wrote it. */
export const ReputationAwardResultSchema = z.looseObject({
  transaction: ReputationTransactionSchema,
  /** `false` when the idempotency key had already been used and this is the first row. */
  created: z.boolean(),
});
export type ReputationAwardResult = z.infer<typeof ReputationAwardResultSchema>;

/** The page bounds a ledger read accepts. */
export const REPUTATION_PAGE_LIMITS = Object.freeze({ DEFAULT: 50, MAX: 100 } as const);

/* -------------------------------------------------------------------------- */
/*  Restoring points                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Taking back a deduction the same application reported. It can only RESTORE:
 * the row it names must be a deduction, and the application must be the one that
 * reported it. There is no route that takes points away without a decision.
 */
export const ReputationRestorationSchema = z.strictObject({
  /** The `sourceEventId` of the deduction being undone. */
  sourceEventId: ExternalIdSchema,
  reason: ReputationRestorationReasonSchema,
});
export type ReputationRestoration = z.infer<typeof ReputationRestorationSchema>;

/* -------------------------------------------------------------------------- */
/*  Consent, and the API terms                                                */
/* -------------------------------------------------------------------------- */

/** A person's consent for one third-party application to read their summary, for stated purposes. */
export const ReputationConsentGrantSchema = z.strictObject({
  purposes: z.array(ReputationPurposeSchema).min(1).max(REPUTATION_PURPOSES.length),
});
export type ReputationConsentGrant = z.infer<typeof ReputationConsentGrantSchema>;

export const ReputationConsentSchema = z.looseObject({
  applicationId: z.string(),
  purposes: z.array(ReputationPurposeSchema),
  grantedAt: TimestampSchema,
});
export type ReputationConsent = z.infer<typeof ReputationConsentSchema>;

/**
 * The signed agreement an Oxy administrator records for a third-party tenant, and the
 * purposes it declared. Issuing that tenant a reputation credential is refused until
 * one exists.
 */
export const ReputationTermsSchema = z.strictObject({
  apiTermsVersion: z.string().min(1).max(64),
  dpaVersion: z.string().min(1).max(64),
  signedAt: TimestampSchema,
  signerName: z.string().trim().min(1).max(200),
  signerEmail: z.email().max(320),
  purposes: z.array(ReputationPurposeSchema).min(1).max(REPUTATION_PURPOSES.length),
});
export type ReputationTerms = z.infer<typeof ReputationTermsSchema>;

/* -------------------------------------------------------------------------- */
/*  Region                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * `error.details.reason` of the `403 forbidden` that refuses reputation for a person
 * in the EU/EEA (EU 27, Iceland, Liechtenstein, Norway), or of unresolved residency,
 * while Oxy has EU/EEA reputation off. Nothing was recorded. It is NOT retryable: an
 * outbox drops the event, unlike the `503` of a ledger that is switched off.
 */
export const REPUTATION_REGION_NOT_ELIGIBLE = 'region_not_eligible';

/* -------------------------------------------------------------------------- */
/*  Identity signals                                                          */
/* -------------------------------------------------------------------------- */

/**
 * What Oxy's identity service tells the ledger about a person, so the protections
 * that depend on identity can work. Accepted only from the one application Trust &
 * Safety designates, and only these facts: no date of birth and no country, just the
 * two bits the rules read and which other accounts belong to the same person.
 * An omitted field is left as it is; `linkedUserIds` replaces the whole set.
 *
 * `outsideEea` is `true` only for a person resident outside the EEA (EU 27, Iceland,
 * Liechtenstein, Norway). The United Kingdom and Switzerland are outside it. Absent
 * or never sent means inside. While EU/EEA reputation is off, nothing is stored about
 * a person inside it, so send every field in one signal.
 */
export const ReputationIdentitySignalsSchema = z.strictObject({
  underFourteen: z.boolean().optional(),
  outsideEea: z.boolean().optional(),
  linkedUserIds: z.array(IdentifierSchema).max(50).optional(),
});
export type ReputationIdentitySignals = z.infer<typeof ReputationIdentitySignalsSchema>;

/* -------------------------------------------------------------------------- */
/*  Vouches                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A signed, staked statement that a person is real, as Oxy's identity service
 * recorded it. Reported by that service ONLY: it verifies the voucher's signature
 * and independence, which this service cannot. The ledger keeps the graph so that
 * when a jury finds the vouched person fake, it can take what each voucher staked.
 */
export const ReputationVouchSchema = z
  .strictObject({
    voucherUserId: IdentifierSchema,
    subjectUserId: IdentifierSchema,
    /** What the voucher put at risk, in points. */
    stake: z.number().int().min(1).max(100),
    status: z.enum(['active', 'withdrawn']),
    vouchedAt: TimestampSchema,
    /** When it was withdrawn. A vouch live at the offence still answers for it. */
    endedAt: TimestampSchema.optional(),
  })
  .refine((vouch) => vouch.voucherUserId !== vouch.subjectUserId, {
    message: 'nobody vouches for themselves',
  })
  .refine((vouch) => (vouch.status === 'withdrawn') === (vouch.endedAt !== undefined), {
    message: 'a withdrawn vouch says when, and an active one has not ended',
  });
export type ReputationVouch = z.infer<typeof ReputationVouchSchema>;
