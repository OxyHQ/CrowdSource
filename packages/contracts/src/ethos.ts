/**
 * The Ethos ledger's wire shapes.
 *
 * One Ethos system serves every person and every application: a catalog of
 * rules, an append-only ledger of every change, and a balance derived from it.
 * This module is the single definition of what crosses the wire. The backend
 * validates its OUTPUT against these schemas and its INPUT with the same award
 * schema the SDK's input type is derived from, so the two cannot disagree.
 *
 * Strictness follows the package rule (see `index.ts`):
 *
 *   * **`EthosAwardSchema` is strict.** It arrives from an application, and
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
 *   * {@link EthosBalanceSummarySchema} — `total` and `trustTier`. All a
 *     consenting third party is ever given.
 *   * {@link EthosBalanceSchema} — the subject's own view. It adds the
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
export const EthosPointsSchema = z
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
export const ETHOS_CATEGORIES = [
  'content',
  'social',
  'trust',
  'moderation',
  'physical',
  'penalty',
  'other',
] as const;
export const EthosCategorySchema = z.enum(ETHOS_CATEGORIES);
export type EthosCategory = z.infer<typeof EthosCategorySchema>;

/**
 * `active` rows count toward the balance. `reversed` marks an original that a
 * compensating row superseded; the pair nets to zero and nothing is deleted.
 */
export const ETHOS_TRANSACTION_STATUSES = ['active', 'reversed'] as const;
export const EthosTransactionStatusSchema = z.enum(ETHOS_TRANSACTION_STATUSES);
export type EthosTransactionStatus = z.infer<typeof EthosTransactionStatusSchema>;

/**
 * Trust tiers, lowest to highest, plus the punitive `restricted`. Note it
 * doubles as the sanction marker: a restricted account is identifiable as such
 * from the tier alone, which is why a third party reads it only with consent.
 */
export const TRUST_TIERS = ['restricted', 'new', 'trusted', 'high_trust', 'verified'] as const;
export const TrustTierSchema = z.enum(TRUST_TIERS);
export type TrustTier = z.infer<typeof TrustTierSchema>;

/** What kind of entity an action targeted. */
export const ETHOS_TARGET_ENTITY_TYPES = [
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
export const EthosTargetEntityTypeSchema = z.enum(ETHOS_TARGET_ENTITY_TYPES);
export type EthosTargetEntityType = z.infer<typeof EthosTargetEntityTypeSchema>;

/** Which weight axis an influence read asks for. */
export const ETHOS_INFLUENCE_CONTEXTS = ['default', 'report', 'moderation', 'ranking'] as const;
export const EthosInfluenceContextSchema = z.enum(ETHOS_INFLUENCE_CONTEXTS);
export type EthosInfluenceContext = z.infer<typeof EthosInfluenceContextSchema>;

/**
 * The fixed severity tiers of the generic catalog: 0.01, 1, 10 and 50 points. The
 * only magnitudes a generic rule may carry, so no application can be priced
 * differently for the same action.
 */
export const ETHOS_SEVERITY_TIERS = ['minimal', 'minor', 'serious', 'very_serious'] as const;
export const EthosSeverityTierSchema = z.enum(ETHOS_SEVERITY_TIERS);
export type EthosSeverityTier = z.infer<typeof EthosSeverityTierSchema>;

/**
 * The generic categories of the catalog. A rule lives in exactly one, and a source
 * is weighted per category: a tenant trusted for content is not thereby trusted for
 * in-person attestations.
 */
export const ETHOS_CONTEXTS = [
  'content',
  'community',
  'dealings',
  'in_person',
  'moderation',
] as const;
export const EthosContextSchema = z.enum(ETHOS_CONTEXTS);
export type EthosContext = z.infer<typeof EthosContextSchema>;

/**
 * Facts a reporting application attests when a deduction rests on a legal
 * condition (an agreement default needs a certain, due, undisputed debt and prior
 * notice). They are claims the application is liable for, and the ledger records
 * that they were made; they carry no text.
 */
export const ETHOS_ATTESTATIONS = [
  'debt_certain',
  'debt_due',
  'debt_undisputed',
  'prior_notice_given',
] as const;
export const EthosAttestationSchema = z.enum(ETHOS_ATTESTATIONS);
export type EthosAttestation = z.infer<typeof EthosAttestationSchema>;

/** Why points that were deducted come back. */
export const ETHOS_RESTORATION_REASONS = [
  'obligation_settled',
  'decision_overturned',
  'appeal_upheld',
  'reported_in_error',
] as const;
export const EthosRestorationReasonSchema = z.enum(ETHOS_RESTORATION_REASONS);
export type EthosRestorationReason = z.infer<typeof EthosRestorationReasonSchema>;

/**
 * What a third party says it will use Ethos for. Declared per tenant, stored,
 * and checked on every read. The prohibited set is a list of purposes the API terms
 * forbid to EVERY caller: an Ethos figure must not decide credit, employment,
 * insurance, immigration or policing. `housing` is not in that set because Oxy's own
 * services may use it; the service refuses it to every third party.
 */
export const ETHOS_PURPOSES = [
  'housing',
  'marketplace_trust',
  'community_moderation',
  'event_participation',
  'social_features',
  'service_eligibility',
] as const;
export const EthosPurposeSchema = z.enum(ETHOS_PURPOSES);
export type EthosPurpose = z.infer<typeof EthosPurposeSchema>;

export const ETHOS_PROHIBITED_PURPOSES = [
  'credit',
  'employment',
  'insurance',
  'immigration',
  'policing',
] as const;
export type EthosProhibitedPurpose = (typeof ETHOS_PROHIBITED_PURPOSES)[number];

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
export const ETHOS_REPORTERS = ['first_party', 'application'] as const;
export const EthosReporterSchema = z.enum(ETHOS_REPORTERS);
export type EthosReporter = z.infer<typeof EthosReporterSchema>;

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
export const ETHOS_EVIDENCE_KINDS = [
  'signed_event',
  'counterparty_attestation',
  'document_digest',
  'jury_decision',
] as const;
export const EthosEvidenceKindSchema = z.enum(ETHOS_EVIDENCE_KINDS);
export type EthosEvidenceKind = z.infer<typeof EthosEvidenceKindSchema>;

export const EthosEvidenceSchema = z.strictObject({
  kind: EthosEvidenceKindSchema,
  /** The application's own id for the evidence. Opaque to CrowdSource. */
  reference: ExternalIdSchema,
  /** Pins the evidence to what existed when the action was reported. */
  digest: Sha256DigestSchema.optional(),
});
export type EthosEvidence = z.infer<typeof EthosEvidenceSchema>;

/* -------------------------------------------------------------------------- */
/*  The rules                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * One priced action. The catalog is in code and public: there is no table and no
 * endpoint that edits a rule, so nobody can re-price an action and thereby move a
 * person's standing by hand.
 */
/** Ledger-enforced bounds on one rule. Every limit counts paying awards, per rolling 24 hours unless named. */
export const EthosRuleLimitsSchema = z.looseObject({
  /** Awards one person can receive for this rule, ever. */
  perPersonLifetime: z.number().int().positive().optional(),
  /** Awards one person can receive for this rule per day. */
  perPersonPerDay: z.number().int().positive().optional(),
  /** Awards one actor can cause for this rule per day (an endorser, say). */
  perActorPerDay: z.number().int().positive().optional(),
  /** One actor pays one person at most once for this rule, ever. */
  oncePerActorPerPerson: z.boolean().optional(),
});
export type EthosRuleLimits = z.infer<typeof EthosRuleLimitsSchema>;

export const EthosRuleSchema = z.looseObject({
  /** The rule's stable key, e.g. `endorsement_received`. */
  ruleId: z.string(),
  /** Signed points, at most two decimals. Negative for a deduction. */
  points: EthosPointsSchema,
  category: EthosCategorySchema,
  description: z.string(),
  /** Per (person, rule) cooldown in minutes; `0` disables it. */
  cooldownInMinutes: z.number().int().nonnegative(),
  /** Earned at most once per person, ever. */
  oncePerUser: z.boolean(),
  reportableBy: EthosReporterSchema,
  /**
   * A human decision is required before this rule changes anyone's points: every
   * deduction, and any gain that is not objectively verifiable. The report must
   * carry the `decisionId` of a jury decision (five jurors, three of five).
   */
  requiresDecision: z.boolean(),
  limits: EthosRuleLimitsSchema.optional(),
  /** The generic category, in a generic catalog. */
  context: EthosContextSchema.optional(),
  /** Months after which a deduction stops counting. Never applied to rows already written. */
  expiresAfterMonths: z.number().int().positive().optional(),
  /** What the report must attest for a deduction to stand. */
  attestations: z.array(EthosAttestationSchema).optional(),
  /** Proof the rule needs: the kinds accepted, and whether a counterparty's word alone counts. */
  evidence: z
    .looseObject({
      kinds: z.array(EthosEvidenceKindSchema),
      counterpartyAloneCounts: z.boolean(),
    })
    .optional(),
});
export type EthosRule = z.infer<typeof EthosRuleSchema>;

export const EthosRulesResponseSchema = z.looseObject({
  /** The ACTIVE catalog version. A new version is announced at least 30 days ahead and never retroactive. */
  version: z.number().int().positive(),
  rules: z.array(EthosRuleSchema),
});
export type EthosRulesResponse = z.infer<typeof EthosRulesResponseSchema>;

/**
 * `GET /v1/ethos/status`: the Ethos switches as they are in effect, for a service
 * that needs to know whether scoring is on without holding the settings itself. No
 * person, no figure, nothing that varies by caller.
 */
export const EthosStatusSchema = z.looseObject({
  /** Scoring is shown: the `active` switch AND the ledger answering. Never true on a closed ledger. */
  active: z.boolean(),
  ledgerEnabled: z.boolean(),
  /** The EU/EEA is open: its switch AND both of its legal gates. */
  euEeaEnabled: z.boolean(),
  /** The catalog version pricing actions right now. */
  catalogVersionInForce: z.number().int().positive(),
  /** When the settings last changed, or `null` when nothing has ever been recorded (all off). */
  updatedAt: TimestampSchema.nullable(),
});
export type EthosStatus = z.infer<typeof EthosStatusSchema>;

/* -------------------------------------------------------------------------- */
/*  The ledger                                                                */
/* -------------------------------------------------------------------------- */

/**
 * One immutable ledger entry. Entries are never deleted: a correction is a
 * compensating reversal written only by policy-driven code, never by a person.
 */
export const EthosTransactionSchema = z.looseObject({
  id: z.string(),
  /** The subject whose balance moves. */
  userId: z.string(),
  /** Signed point delta, at most two decimals. */
  points: EthosPointsSchema,
  /** The rule that priced it. With `rulesVersion` it explains the row. */
  ruleId: z.string(),
  /** The catalog version that priced it. A later catalog never reprices a row. */
  rulesVersion: z.number().int().positive(),
  category: EthosCategorySchema,
  /** The application that reported the action. */
  applicationId: z.string().optional(),
  /** The application's own id for the originating event: the idempotency key. */
  sourceEventId: z.string().optional(),
  sourceActionType: z.string().optional(),
  targetEntityId: z.string().optional(),
  targetEntityType: EthosTargetEntityTypeSchema.optional(),
  status: EthosTransactionStatusSchema,
  /** Set only on a compensating reversal; names the original it reverses. */
  reversedTransactionId: z.string().optional(),
  /** Why the points moved, in words the person can read. Always the catalog's. */
  reason: z.string(),
  /** The jury decision behind a deduction (or a gain that needs one). */
  decisionId: z.string().optional(),
  /** What the application attached. A reference, never the material. */
  evidence: EthosEvidenceSchema.optional(),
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
  /** Until when the person can appeal a deduction: six calendar months from the row. */
  appealableUntil: TimestampSchema.optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type EthosTransaction = z.infer<typeof EthosTransactionSchema>;

export const EthosTransactionPageSchema = z.looseObject({
  items: z.array(EthosTransactionSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type EthosTransactionPage = z.infer<typeof EthosTransactionPageSchema>;

/* -------------------------------------------------------------------------- */
/*  The balance — two views                                                   */
/* -------------------------------------------------------------------------- */

/** Per-category sums of a person's counted transactions. */
export const EthosBreakdownSchema = z.looseObject({
  content: EthosPointsSchema,
  social: EthosPointsSchema,
  trust: EthosPointsSchema,
  moderation: EthosPointsSchema,
  physical: EthosPointsSchema,
  /** The absolute sum of every negative transaction, across all categories. */
  penalties: EthosPointsSchema,
});
export type EthosBreakdown = z.infer<typeof EthosBreakdownSchema>;

/**
 * Capped influence weights. Every weight is clamped to a configured range and a
 * restricted person is floored on every axis, so no single account dominates
 * ranking, moderation or reporting.
 *
 * These are weights on SELECTION and PRIORITY. None of them is the weight of a
 * vote: one qualified person, one vote.
 */
export const EthosInfluenceSchema = z.looseObject({
  defaultWeight: z.number(),
  reportWeight: z.number(),
  moderationWeight: z.number(),
  rankingFeedbackWeight: z.number(),
});
export type EthosInfluence = z.infer<typeof EthosInfluenceSchema>;

/** Reliability signals derived from a person's reporting record. */
export const EthosReliabilitySchema = z.looseObject({
  accurateReports: z.number().int().nonnegative(),
  rejectedReports: z.number().int().nonnegative(),
  /** accurate / (accurate + rejected), or a neutral 0.5 with no history. */
  reportAccuracyScore: z.number().min(0).max(1),
  /** Smoothed 0..1 abuse signal; high values force the `restricted` tier. */
  abuseScore: z.number().min(0).max(1),
});
export type EthosReliability = z.infer<typeof EthosReliabilitySchema>;

/** What a consenting third party reads: the total and the tier, nothing else. */
export const EthosBalanceSummarySchema = z.looseObject({
  userId: z.string(),
  total: EthosPointsSchema,
  trustTier: TrustTierSchema,
});

/**
 * What a SERVICE read of a person returns. `reviewableByJury` is always `true`: any
 * adverse decision a reader takes about a person on the strength of this figure
 * must offer that person a jury review, and the flag is the hook the reader's own
 * flow keys on. The API terms say so; this makes it impossible to read the figure
 * without being told.
 */
export const EthosSubjectReadSchema = EthosBalanceSummarySchema.extend({
  reviewableByJury: z.literal(true),
});
export type EthosSubjectRead = z.infer<typeof EthosSubjectReadSchema>;
export type EthosBalanceSummary = z.infer<typeof EthosBalanceSummarySchema>;

/** The subject's own view of their balance. */
export const EthosBalanceSchema = EthosBalanceSummarySchema.extend({
  positive: EthosPointsSchema,
  negative: EthosPointsSchema,
  breakdown: EthosBreakdownSchema,
  influence: EthosInfluenceSchema,
  reliability: EthosReliabilitySchema,
  recalculatedAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type EthosBalance = z.infer<typeof EthosBalanceSchema>;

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
export const EthosConductEffectSchema = z.looseObject({
  id: IdentifierSchema,
  type: ConductEffectTypeSchema,
  status: z.enum(CONDUCT_EFFECT_STATUSES),
  points: EthosPointsSchema,
  /** The risk this consequence carries while its strike is active. */
  activeRisk: z.number().min(0),
  strike: z.enum(CONDUCT_STRIKE_STATUSES).nullable(),
  expiresAt: TimestampSchema.nullable(),
  policyVersion: z.string(),
  decisionId: IdentifierSchema,
  appliedAt: TimestampSchema,
});
export type EthosConductEffect = z.infer<typeof EthosConductEffectSchema>;

export const EthosConductSchema = z.looseObject({
  standing: ConductStandingSchema,
  activeRisk: z.number().min(0),
  activeStrikes: z.number().int().min(0),
  nextExpiryAt: TimestampSchema.nullable(),
  effects: z.array(EthosConductEffectSchema),
});
export type EthosConduct = z.infer<typeof EthosConductSchema>;

export const EthosInfluenceResultSchema = z.looseObject({
  context: EthosInfluenceContextSchema,
  weight: z.number(),
  influence: EthosInfluenceSchema,
});
export type EthosInfluenceResult = z.infer<typeof EthosInfluenceResultSchema>;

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
export const EthosAwardSchema = z.strictObject({
  /** The Oxy account the action is about. */
  userId: IdentifierSchema,
  /** A key of the catalog. An unknown key is refused, never priced. */
  ruleId: IdentifierSchema,
  sourceEventId: ExternalIdSchema,
  evidence: EthosEvidenceSchema,
  actorId: IdentifierSchema.optional(),
  /**
   * The jury decision behind a deduction, and the case it decided. BOTH are
   * checked against the caller's own records: the decision must be of that case,
   * and that case must name this person in the role the rule is about.
   */
  decisionId: IdentifierSchema.optional(),
  caseId: IdentifierSchema.optional(),
  attestations: z.array(EthosAttestationSchema).max(8).optional(),
  sourceActionType: IdentifierSchema.optional(),
  targetEntityId: ExternalIdSchema.optional(),
  targetEntityType: EthosTargetEntityTypeSchema.optional(),
});
export type EthosAward = z.infer<typeof EthosAwardSchema>;

/** The answer to an award: the row, and whether this call wrote it. */
export const EthosAwardResultSchema = z.looseObject({
  transaction: EthosTransactionSchema,
  /** `false` when the idempotency key had already been used and this is the first row. */
  created: z.boolean(),
});
export type EthosAwardResult = z.infer<typeof EthosAwardResultSchema>;

/** The page bounds a ledger read accepts. */
export const ETHOS_PAGE_LIMITS = Object.freeze({ DEFAULT: 50, MAX: 100 } as const);

/* -------------------------------------------------------------------------- */
/*  Restoring points                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Taking back a deduction the same application reported. It can only RESTORE:
 * the row it names must be a deduction, and the application must be the one that
 * reported it. There is no route that takes points away without a decision.
 */
export const EthosRestorationSchema = z.strictObject({
  /** The `sourceEventId` of the deduction being undone. */
  sourceEventId: ExternalIdSchema,
  reason: EthosRestorationReasonSchema,
});
export type EthosRestoration = z.infer<typeof EthosRestorationSchema>;

/* -------------------------------------------------------------------------- */
/*  Consent, and the API terms                                                */
/* -------------------------------------------------------------------------- */

/** A person's consent for one third-party application to read their summary, for stated purposes. */
export const EthosConsentGrantSchema = z.strictObject({
  purposes: z.array(EthosPurposeSchema).min(1).max(ETHOS_PURPOSES.length),
});
export type EthosConsentGrant = z.infer<typeof EthosConsentGrantSchema>;

export const EthosConsentSchema = z.looseObject({
  applicationId: z.string(),
  purposes: z.array(EthosPurposeSchema),
  grantedAt: TimestampSchema,
});
export type EthosConsent = z.infer<typeof EthosConsentSchema>;

/**
 * The signed agreement an Oxy administrator records for a third-party tenant, and the
 * purposes it declared. Issuing that tenant an Ethos credential is refused until
 * one exists.
 */
export const EthosTermsSchema = z.strictObject({
  apiTermsVersion: z.string().min(1).max(64),
  dpaVersion: z.string().min(1).max(64),
  signedAt: TimestampSchema,
  signerName: z.string().trim().min(1).max(200),
  signerEmail: z.email().max(320),
  purposes: z.array(EthosPurposeSchema).min(1).max(ETHOS_PURPOSES.length),
});
export type EthosTerms = z.infer<typeof EthosTermsSchema>;

/* -------------------------------------------------------------------------- */
/*  Region                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * `error.details.reason` of the `403 forbidden` that refuses Ethos for a person
 * in the EU/EEA (EU 27, Iceland, Liechtenstein, Norway), or of unresolved residency,
 * while Oxy has EU/EEA Ethos off. Nothing was recorded. It is NOT retryable: an
 * outbox drops the event, unlike the `503` of a ledger that is switched off.
 */
export const ETHOS_REGION_NOT_ELIGIBLE = 'region_not_eligible';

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
 * or never sent means inside. While EU/EEA Ethos is off, nothing is stored about
 * a person inside it, so send every field in one signal.
 */
export const EthosIdentitySignalsSchema = z.strictObject({
  underFourteen: z.boolean().optional(),
  outsideEea: z.boolean().optional(),
  linkedUserIds: z.array(IdentifierSchema).max(50).optional(),
});
export type EthosIdentitySignals = z.infer<typeof EthosIdentitySignalsSchema>;

/* -------------------------------------------------------------------------- */
/*  Vouches                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A signed, staked statement that a person is real, as Oxy's identity service
 * recorded it. Reported by that service ONLY: it verifies the voucher's signature
 * and independence, which this service cannot. The ledger keeps the graph so that
 * when a jury finds the vouched person fake, it can take what each voucher staked.
 */
export const EthosVouchSchema = z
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
export type EthosVouch = z.infer<typeof EthosVouchSchema>;
