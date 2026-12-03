import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  boolean,
} from 'drizzle-orm/pg-core';

import {
  CONDUCT_EFFECT_STATUSES,
  CONDUCT_EFFECT_TYPES,
  CONDUCT_STANDINGS,
  CONDUCT_STRIKE_STATUSES,
  REPUTATION_CATEGORIES,
  REPUTATION_CONTEXTS,
  REPUTATION_EVIDENCE_KINDS,
  REPUTATION_TARGET_ENTITY_TYPES,
  REPUTATION_TRANSACTION_STATUSES,
  SEVERITIES,
  TRUST_TIERS,
} from '@crowdsource.you/contracts';

import { createdAt, inList, timestamptz, updatedAt } from '@oxy.so/db';

/**
 * A points figure: two decimals, returned as a JS number.
 *
 * The next catalog prices a published post at 0.01, so the ledger stores hundredths
 * as `numeric(12,2)` and never as a float. Arithmetic over a person's rows is done
 * in integer hundredths (`../../modules/reputation/points.ts`), so a thousand
 * 0.01 awards sum to exactly 10, not 9.999999999999831.
 */
const points = (name: string) => numeric(name, { precision: 12, scale: 2, mode: 'number' });

/**
 * Where a ledger row came from.
 *
 *  - `crowdsource` — written by this service.
 *  - `oxy_import` — moved from Oxy Trust by the cutover (`reputation-cutover`),
 *    which is what makes the move reversible: every moved row is findable, and
 *    removable, by its `import_batch`.
 */
export const REPUTATION_ORIGINS = ['crowdsource', 'oxy_import'] as const;
export type ReputationOrigin = (typeof REPUTATION_ORIGINS)[number];

/**
 * Why a reversal was written.
 *
 *  - `decision`     — a jury decision (or an appeal of one) undid it.
 *  - `resolved`     — the reporting application restored a deduction (a debt paid).
 *  - `collusion`    — the reciprocity check: gains that were mutual back-scratching.
 *  - `tenant_fraud` — a fraud finding against the source that minted it.
 *
 * Only `collusion` and `tenant_fraud` may take points away without a decision: they
 * remove points that were never earned, rather than deducting for conduct.
 */
export const REPUTATION_REVERSAL_BASES = [
  'decision',
  'resolved',
  'collusion',
  'tenant_fraud',
] as const;
export type ReputationReversalBasis = (typeof REPUTATION_REVERSAL_BASES)[number];

/**
 * The reputation tables: one ledger and one derived balance per PERSON.
 *
 * A person belongs to no application, so none of these carries a tenant
 * dimension and none is isolated by row security. They are the one place in this
 * service where data about a person from several applications is deliberately
 * held together: that is what a single reputation system is. What stops one
 * application reading another's view is the access rule in
 * `modules/reputation/access.ts`, which an application can never route around
 * because there is no repository that takes an application's own handle.
 *
 * ## `reputation_transactions` — the immutable ledger
 *
 * Entries are never deleted. A correction is a REVERSAL: the original flips to
 * `reversed` and a new `active` row with negated points, pointing at it, is
 * appended, so the pair nets to zero. A balance is always re-derivable from the
 * ledger; it is a cache, never an authority.
 *
 * `id` is the primary key and, for a moved row, the Oxy row's own id: the
 * cutover preserves every identifier so a reversal's pointer and an audit trail
 * stay valid, and so re-running an import is `ON CONFLICT (id) DO NOTHING`.
 *
 * ### Idempotency is a plain UNIQUE
 *
 * `UNIQUE (application_id, source_action_id)` exempts any row missing either
 * field, with no partial-index machinery, because PostgreSQL treats NULLs as
 * distinct. A retry of an award returns the first row instead of paying twice.
 *
 * ### The row explains itself
 *
 * Every row carries `rule_id` and `rules_version` (which catalog priced it, so a
 * later catalog never reprices history), a `reason` in words the person can read
 * (always the catalog's, never an application's), the `source_event_id` that makes
 * it idempotent, and, where a human decision stands behind it, the `decision_id`.
 * What an application attached as proof is a REFERENCE (`evidence_*`); the ledger
 * stores no case content, and nothing on a row can hold any.
 *
 * ### No subtraction without a decision
 *
 * A row that takes points away carries a `decision_id`, enforced by a `CHECK` so
 * no code path can forget it. The one exemption is `origin = 'oxy_import'`: the
 * deductions Oxy Trust wrote before this rule existed stay exactly as they were,
 * and are findable as a set by their origin. A single event moves at most 50
 * points, also by `CHECK`, with the same exemption.
 *
 * ### `legacy_*`
 *
 * Moved rows name their application and credential in OXY's id space. When the
 * application is bound to a CrowdSource application, `application_id` carries
 * the CrowdSource id (so a retried award from the same service lands on the same
 * idempotency key) and the Oxy value is kept verbatim in `legacy_application_id`.
 * `credential_id` is never carried over: it names a credential this service did
 * not issue.
 *
 * ## `points` is `numeric(12,2)`
 *
 * Two decimals, exactly, so the 0.01 the next catalog pays for a published post
 * is representable and a long run of them sums without float drift. Moved Oxy
 * rows are integers and land unchanged (`-12` is `-12.00`).
 */
export const reputationTransactions = pgTable(
  'reputation_transactions',
  {
    id: text('id').primaryKey(),
    /** The subject whose balance moves: an Oxy account id. */
    userId: text('user_id').notNull(),
    /** Signed delta in points, two decimals. */
    points: points('points').notNull(),
    /** The catalog rule that priced it, e.g. `lease_signed`. */
    ruleId: text('rule_id').notNull(),
    /** The catalog version that priced it. */
    rulesVersion: integer('rules_version').notNull(),
    /**
     * How the figure was reached, recorded so a row explains itself without
     * recomputation: `points = base x source_weight x daily_decay x per_source_decay`.
     * Under the fixed formula of catalog v4 all four factors are 1 and the weight
     * version is 0 (no weighting applied); a generic catalog fills them in.
     */
    sourceWeight: doublePrecision('source_weight').notNull().default(1),
    sourceWeightVersion: integer('source_weight_version').notNull().default(0),
    dailyDecay: doublePrecision('daily_decay').notNull().default(1),
    perSourceDecay: doublePrecision('per_source_decay').notNull().default(1),
    /**
     * The source the figure was weighted for: the OPERATOR (organization) that owns
     * the reporting application, so several applications of one operator are one
     * source, and the generic category (`content`, `community`, ...) the weight
     * applies to. NULL on a moved row and under a fixed catalog.
     */
    sourceGroupId: text('source_group_id'),
    sourceContext: text('source_context'),
    category: text('category', { enum: REPUTATION_CATEGORIES }).notNull(),
    /** The reporting application, from its credential. NULL for an in-process award. */
    applicationId: text('application_id'),
    /** The credential that reported it. Never set on a moved row. */
    credentialId: text('credential_id'),
    /** The application's own id for the originating event: the idempotency key. */
    sourceEventId: text('source_event_id'),
    sourceActionType: text('source_action_type'),
    targetEntityId: text('target_entity_id'),
    targetEntityType: text('target_entity_type', { enum: REPUTATION_TARGET_ENTITY_TYPES }),
    status: text('status', { enum: REPUTATION_TRANSACTION_STATUSES }).notNull().default('active'),
    /** Set only on a compensating reversal; names the original it reverses. */
    reversedTransactionId: text('reversed_transaction_id').references(
      (): AnyPgColumn => reputationTransactions.id,
      { onDelete: 'cascade' },
    ),
    /** Why the points moved, in words the person can read. Never an application's text. */
    reason: text('reason').notNull(),
    /** The jury decision behind this row. See the header. */
    decisionId: text('decision_id'),
    evidenceKind: text('evidence_kind', { enum: REPUTATION_EVIDENCE_KINDS }),
    /** The application's id for its evidence. A reference, never the material. */
    evidenceReference: text('evidence_reference'),
    evidenceDigest: text('evidence_digest'),
    /** Until when the person can appeal a deduction. NULL when there is nothing to appeal. */
    appealableUntil: timestamptz(),
    /**
     * Free-form data a moved row arrived with. Written ONLY by the cutover and never
     * served: it names third parties (the attestor, the voucher, a jury roster).
     * Nothing in the award path can write it.
     */
    metadata: jsonb('metadata'),
    /** The actor who caused the change (the endorser). NULL means no attributed actor. */
    createdByUserId: text('created_by_user_id'),
    /** The principal whose policy-driven action reversed it. */
    reviewedByUserId: text('reviewed_by_user_id'),
    reviewedAt: timestamptz(),
    /**
     * The root decision a cascaded penalty descends from. Plain text, not a key:
     * the root is not always a ledger row. A reversal copies it, so a whole
     * cascade is found, and reversed, by this one value.
     */
    causedBy: text('caused_by'),
    /** Hops from the proven-fake subject: 1 = a direct voucher. NULL outside a cascade. */
    depth: smallint('depth'),

    origin: text('origin', { enum: REPUTATION_ORIGINS }).notNull().default('crowdsource'),
    /** The cutover run that moved this row. NULL for a row this service wrote. */
    importBatch: text('import_batch'),
    legacyApplicationId: text('legacy_application_id'),
    legacyCredentialId: text('legacy_credential_id'),

    /** The case the decision decided: the binding the ledger checked. An id, never content. */
    caseId: text('case_id'),
    /** The legal conditions the reporting application attested for a deduction. */
    attestations: text('attestations').array(),
    /** When the row stops counting. Set from the catalog at write time; NULL never expires. */
    expiresAt: timestamptz(),
    reversalBasis: text('reversal_basis', { enum: REPUTATION_REVERSAL_BASES }),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Balance recomputation reads a person's `active` rows; a btree serves any
    // leading prefix, so there is no standalone `(user_id)` index.
    index('reputation_transactions_user_id_status_idx').on(t.userId, t.status),
    // Ledger listing, newest first; also the daily and lifetime limits per person.
    index('reputation_transactions_user_id_created_at_idx').on(t.userId, t.createdAt.desc()),
    // Per-application velocity and auditing. Partial: moved rows may have none.
    index('reputation_transactions_application_id_created_at_idx')
      .on(t.applicationId, t.createdAt.desc())
      .where(sql`${t.applicationId} is not null`),
    // The per-actor daily limit and the reciprocal-award check.
    index('reputation_transactions_actor_rule_created_at_idx')
      .on(t.createdByUserId, t.ruleId, t.createdAt.desc())
      .where(sql`${t.createdByUserId} is not null`),
    // Per-source decay and weights read one person's rows from one source.
    index('reputation_transactions_user_source_created_at_idx')
      .on(t.userId, t.sourceGroupId, t.createdAt.desc())
      .where(sql`${t.sourceGroupId} is not null`),
    // The idempotency guard. See the header on why it is not partial.
    uniqueIndex('reputation_transactions_source_event_key').on(t.applicationId, t.sourceEventId),
    // One decision justifies at most one change to one person under one rule.
    uniqueIndex('reputation_transactions_decision_user_rule_key')
      .on(t.decisionId, t.userId, t.ruleId)
      .where(sql`${t.decisionId} is not null and ${t.reversedTransactionId} is null`),
    // Exactly once per (decision, person), whatever path reached them. A
    // reversal copies `caused_by`, so it is excluded.
    uniqueIndex('reputation_transactions_caused_by_user_key')
      .on(t.causedBy, t.userId)
      .where(sql`${t.causedBy} is not null and ${t.reversedTransactionId} is null`),
    // Rollback and reconciliation find a cutover's rows by batch.
    index('reputation_transactions_import_batch_idx')
      .on(t.importBatch)
      .where(sql`${t.importBatch} is not null`),
    check(
      'reputation_transactions_category_check',
      sql`${t.category} in (${sql.raw(inList(REPUTATION_CATEGORIES))})`,
    ),
    check(
      'reputation_transactions_status_check',
      sql`${t.status} in (${sql.raw(inList(REPUTATION_TRANSACTION_STATUSES))})`,
    ),
    check(
      'reputation_transactions_target_entity_type_check',
      sql`${t.targetEntityType} is null or ${t.targetEntityType} in (${sql.raw(inList(REPUTATION_TARGET_ENTITY_TYPES))})`,
    ),
    check(
      'reputation_transactions_evidence_kind_check',
      sql`${t.evidenceKind} is null or ${t.evidenceKind} in (${sql.raw(inList(REPUTATION_EVIDENCE_KINDS))})`,
    ),
    check(
      'reputation_transactions_origin_check',
      sql`${t.origin} in (${sql.raw(inList(REPUTATION_ORIGINS))})`,
    ),
    check(
      'reputation_transactions_depth_check',
      sql`${t.depth} is null or ${t.depth} between 1 and 3`,
    ),
    check('reputation_transactions_rules_version_check', sql`${t.rulesVersion} > 0`),
    // The factors are multipliers: a weight in [0, 1.5] (0 is a fraud finding), a decay in (0, 1].
    check(
      'reputation_transactions_factors_check',
      sql`${t.sourceWeight} >= 0 and ${t.sourceWeight} <= 1.5 and ${t.dailyDecay} > 0 and ${t.dailyDecay} <= 1 and ${t.perSourceDecay} > 0 and ${t.perSourceDecay} <= 1 and ${t.sourceWeightVersion} >= 0`,
    ),
    // A transaction cannot reverse itself.
    check(
      'reputation_transactions_reversal_not_self_check',
      sql`${t.reversedTransactionId} is null or ${t.reversedTransactionId} <> ${t.id}`,
    ),
    // A moved row says which run moved it; a native row never does.
    check(
      'reputation_transactions_import_batch_check',
      sql`(${t.origin} = 'oxy_import') = (${t.importBatch} is not null)`,
    ),
    // Pair rules count each unordered pair once per window.
    index('reputation_transactions_pair_idx')
      .on(t.userId, t.createdByUserId, t.ruleId, t.createdAt.desc())
      .where(sql`${t.createdByUserId} is not null`),
    // No subtraction without a decision. See the header and the reversal bases.
    check(
      'reputation_transactions_deduction_decision_check',
      sql`${t.points} >= 0 or ${t.decisionId} is not null or ${t.origin} = 'oxy_import' or (${t.reversedTransactionId} is not null and ${t.reversalBasis} in ('collusion', 'tenant_fraud'))`,
    ),
    check(
      'reputation_transactions_reversal_basis_check',
      sql`${t.reversalBasis} is null or (${t.reversedTransactionId} is not null and ${t.reversalBasis} in (${sql.raw(inList(REPUTATION_REVERSAL_BASES))}))`,
    ),
    // One event moves at most 50 points.
    check(
      'reputation_transactions_single_event_cap_check',
      sql`${t.origin} = 'oxy_import' or abs(${t.points}) <= 50`,
    ),
    // Evidence is a reference and a kind together, a digest only beside them.
    check(
      'reputation_transactions_evidence_pair_check',
      sql`(${t.evidenceKind} is null) = (${t.evidenceReference} is null) and (${t.evidenceDigest} is null or ${t.evidenceKind} is not null)`,
    ),
    // A row this service wrote carries its proof, unless it is a compensation.
    check(
      'reputation_transactions_evidence_required_check',
      sql`${t.origin} = 'oxy_import' or ${t.reversedTransactionId} is not null or ${t.evidenceKind} is not null`,
    ),
  ],
);

/**
 * `reputation_balances` — the recomputable snapshot of a person's standing, one
 * row per person. Always re-derivable from the ledger and the subject's
 * verification fact (`recalculateBalance`): a cache, never an authority, which is
 * why dropping it loses nothing.
 *
 * The influence weights are clamped to `[INFLUENCE_MIN, INFLUENCE_MAX]` by the
 * derivation, and carry no range `CHECK` for the reason a default of 0 would
 * contradict one: the clamp stays where it is enforceable.
 */
export const reputationBalances = pgTable(
  'reputation_balances',
  {
    userId: text('user_id').primaryKey(),

    total: points('total').notNull().default(0),
    positive: points('positive').notNull().default(0),
    negative: points('negative').notNull().default(0),

    breakdownContent: points('breakdown_content').notNull().default(0),
    breakdownSocial: points('breakdown_social').notNull().default(0),
    breakdownTrust: points('breakdown_trust').notNull().default(0),
    breakdownModeration: points('breakdown_moderation').notNull().default(0),
    breakdownPhysical: points('breakdown_physical').notNull().default(0),
    breakdownPenalties: points('breakdown_penalties').notNull().default(0),

    trustTier: text('trust_tier', { enum: TRUST_TIERS }).notNull().default('new'),

    influenceDefaultWeight: doublePrecision('influence_default_weight').notNull().default(0),
    influenceReportWeight: doublePrecision('influence_report_weight').notNull().default(0),
    influenceModerationWeight: doublePrecision('influence_moderation_weight').notNull().default(0),
    influenceRankingFeedbackWeight: doublePrecision('influence_ranking_feedback_weight')
      .notNull()
      .default(0),

    reliabilityAccurateReports: integer('reliability_accurate_reports').notNull().default(0),
    reliabilityRejectedReports: integer('reliability_rejected_reports').notNull().default(0),
    reliabilityReportAccuracyScore: doublePrecision('reliability_report_accuracy_score')
      .notNull()
      .default(0.5),
    reliabilityAbuseScore: doublePrecision('reliability_abuse_score').notNull().default(0),

    /** The conduct axis, derived from the active strikes and from nothing else. */
    conductStanding: text('conduct_standing', { enum: CONDUCT_STANDINGS })
      .notNull()
      .default('good'),
    conductActiveRisk: doublePrecision('conduct_active_risk').notNull().default(0),
    conductActiveStrikes: integer('conduct_active_strikes').notNull().default(0),
    conductNextExpiryAt: timestamptz(),

    lastTransactionId: text('last_transaction_id'),
    /** The earliest `expires_at` still counted: past it, a read derives afresh. */
    nextExpiryAt: timestamptz(),
    recalculatedAt: timestamptz().notNull(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'reputation_balances_trust_tier_check',
      sql`${t.trustTier} in (${sql.raw(inList(TRUST_TIERS))})`,
    ),
    check(
      'reputation_balances_conduct_standing_check',
      sql`${t.conductStanding} in (${sql.raw(inList(CONDUCT_STANDINGS))})`,
    ),
    // The leaderboard-shaped read ("who is above N") and tier audits.
    index('reputation_balances_trust_tier_idx').on(t.trustTier),
  ],
);

/**
 * `reputation_subjects` — facts about a person the ledger cannot express.
 *
 * Today one: whether the person is VERIFIED, which is the second clause of the
 * trust tier and comes from Oxy, not from points. It is its own table rather
 * than a column of the balance because the balance is a droppable cache and this
 * is not: losing it would silently demote every verified person to `new`.
 *
 * Written by exactly two paths, so the fact has no third writer:
 *
 *  - the cutover, which carries Oxy's flag across (`verified_source = 'oxy_import'`);
 *  - the `personhood_verified` rule, which sets it once and lets its reversal clear
 *    it (`'ledger'`). A reversal never clears a flag the cutover set: that one is
 *    Oxy's statement, not the ledger's.
 */
export const reputationSubjects = pgTable(
  'reputation_subjects',
  {
    userId: text('user_id').primaryKey(),
    verified: boolean('verified').notNull().default(false),
    verifiedSource: text('verified_source', { enum: ['oxy_import', 'ledger'] }),
    /**
     * No deduction may be written against this person (under-14 protection). The
     * hook Oxy's age signal plugs into; nothing sets it yet.
     */
    noDeductions: boolean('no_deductions').notNull().default(false),
    /**
     * Known to live OUTSIDE the EEA, as Oxy's identity service reports it. Absent
     * knowledge is treated as inside it: while `eu_eea_enabled` is off, only a person
     * with this set is processed. The one stored resolution of a person's region.
     */
    outsideEea: boolean('outside_eea').notNull().default(false),
    importBatch: text('import_batch'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'reputation_subjects_verified_source_check',
      sql`(${t.verified} = false) or (${t.verifiedSource} is not null)`,
    ),
  ],
);

/**
 * The reputation switches, one row. A switch lives in the database and never in an
 * environment variable: turning scoring on is a recorded act by a named person, not
 * a task-definition edit, and every task reads the same answer at once.
 *
 * NO ROW means everything is OFF. That default is in code
 * (`repositories/reputationSettings.ts`), so a fresh database is dark without
 * anybody seeding it.
 */
export const reputationSettings = pgTable(
  'reputation_settings',
  {
    id: text('id').primaryKey(),
    /** Whether the ledger answers: writes, and the reads of what was written. */
    ledgerEnabled: boolean('ledger_enabled').notNull().default(false),
    /** Whether scoring is visible: a person's own pages and every read by a service. */
    active: boolean('active').notNull().default(false),
    /**
     * Whether people in the EU/EEA, or of unresolved residency, are processed at all.
     * Off by default and on its own gates (Art. 27 representative, DPIA).
     */
    euEeaEnabled: boolean('eu_eea_enabled').notNull().default(false),
    /** The day the next generic catalog takes effect. NULL: v4 prices everything. */
    nextCatalogEffectiveFrom: timestamptz(),
    // ── the legal gates, each recorded by a named person ──
    /** The newest catalog version Legal has approved. */
    catalogReviewedVersion: integer('catalog_reviewed_version'),
    /** The published version of the terms, privacy, API terms with DPA and integrator docs. */
    legalDocsPublishedVersion: text('legal_docs_published_version'),
    art27RepresentativeAppointedAt: timestamptz(),
    dpiaClosedAt: timestamptz(),
    /**
     * The one application whose identity signals are accepted (Oxy's identity
     * service), designated by Trust & Safety. NULL: nobody's are.
     */
    identitySourceApplicationId: text('identity_source_application_id'),
    /** Who last changed a switch. */
    updatedBy: text('updated_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('reputation_settings_singleton_check', sql`${t.id} = 'reputation'`),
    // Scoring cannot be on without the ledger and its legal gates, whatever wrote the row.
    check(
      'reputation_settings_active_gates_check',
      sql`not ${t.active} or (${t.ledgerEnabled} and ${t.catalogReviewedVersion} is not null and ${t.legalDocsPublishedVersion} is not null)`,
    ),
    // Nor the EU/EEA without the representative and the assessment.
    check(
      'reputation_settings_eu_eea_gates_check',
      sql`not ${t.euEeaEnabled} or (${t.art27RepresentativeAppointedAt} is not null and ${t.dpiaClosedAt} is not null)`,
    ),
  ],
);

/**
 * The computed weight of one source for one category (`sourceWeight.ts`). A source is
 * the OPERATOR: every application of one organization is one source. Absent, a source
 * is worth the catalog's new-source weight.
 */
export const reputationSourceWeights = pgTable(
  'reputation_source_weights',
  {
    sourceGroupId: text('source_group_id').notNull(),
    context: text('context', { enum: REPUTATION_CONTEXTS }).notNull(),
    weight: doublePrecision('weight').notNull(),
    weightVersion: integer('weight_version').notNull(),
    upheld: integer('upheld').notNull(),
    reviewed: integer('reviewed').notNull(),
    verifiedUsers: integer('verified_users').notNull(),
    ageMonths: integer('age_months').notNull(),
    /** Set by a fraud finding: the weight is 0 and no recompute may raise it. */
    fraudAt: timestamptz(),
    computedAt: timestamptz().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceGroupId, t.context] }),
    check(
      'reputation_source_weights_context_check',
      sql`${t.context} in (${sql.raw(inList(REPUTATION_CONTEXTS))})`,
    ),
    check('reputation_source_weights_weight_check', sql`${t.weight} >= 0 and ${t.weight} <= 1.5`),
  ],
);

/** Something a person must look at: counts only, never material. */
export const reputationFlags = pgTable(
  'reputation_flags',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ['reciprocity', 'tenant_fraud'] }).notNull(),
    subjectUserId: text('subject_user_id'),
    sourceGroupId: text('source_group_id'),
    /** Counts about the finding. Never an id of a counterparty's row or any text. */
    detail: jsonb('detail').notNull(),
    status: text('status', { enum: ['open', 'closed'] })
      .notNull()
      .default('open'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('reputation_flags_status_idx').on(t.status, t.createdAt),
    check('reputation_flags_kind_check', sql`${t.kind} in ('reciprocity', 'tenant_fraud')`),
    check('reputation_flags_status_check', sql`${t.status} in ('open', 'closed')`),
  ],
);

/** A person's consent for one third-party application, for stated purposes. */
export const reputationConsents = pgTable(
  'reputation_consents',
  {
    userId: text('user_id').notNull(),
    applicationId: text('application_id').notNull(),
    purposes: text('purposes').array().notNull(),
    grantedAt: timestamptz().notNull(),
    revokedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.applicationId] })],
);

/**
 * The signed API terms and DPA an Oxy administrator records for a third-party
 * application, with the purposes it declared. No reputation credential is issued
 * without one. The signer is a person acting for a company; their name and email are
 * the record of who bound it.
 */
export const reputationTenantTerms = pgTable('reputation_tenant_terms', {
  applicationId: text('application_id').primaryKey(),
  apiTermsVersion: text('api_terms_version').notNull(),
  dpaVersion: text('dpa_version').notNull(),
  signedAt: timestamptz().notNull(),
  signerName: text('signer_name').notNull(),
  signerEmail: text('signer_email').notNull(),
  purposes: text('purposes').array().notNull(),
  recordedByOxyUserId: text('recorded_by_oxy_user_id').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Two accounts that belong to the same person, as Oxy's identity service reports
 * it. Stored both ways round. The hook linked-account detection plugs into: today it
 * is read through `modules/reputation/person.ts`, where independence matters (a
 * linked actor is a self-claim, a linked attendee is not independent, and the pair
 * cap counts the person).
 */
export const reputationAccountLinks = pgTable(
  'reputation_account_links',
  {
    userId: text('user_id').notNull(),
    linkedUserId: text('linked_user_id').notNull(),
    /** Where the link came from, so a later detector's links are distinguishable. */
    source: text('source', { enum: ['identity_signal'] }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.linkedUserId] }),
    index('reputation_account_links_linked_idx').on(t.linkedUserId),
    check('reputation_account_links_not_self_check', sql`${t.userId} <> ${t.linkedUserId}`),
    check('reputation_account_links_source_check', sql`${t.source} in ('identity_signal')`),
  ],
);

/** When each scheduled reputation job last ran, and which task holds it now. */
export const reputationJobRuns = pgTable('reputation_job_runs', {
  job: text('job').primaryKey(),
  lastRunAt: timestamptz(),
  leaseUntil: timestamptz(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export type ReputationSourceWeightRow = typeof reputationSourceWeights.$inferSelect;
export type ReputationTransactionRow = typeof reputationTransactions.$inferSelect;
export type ReputationBalanceRow = typeof reputationBalances.$inferSelect;
export type ReputationSubjectRow = typeof reputationSubjects.$inferSelect;

/** How an application proved a person is its user. */
export const REPUTATION_BINDING_TYPES = ['oauth_grant', 'session_proof'] as const;
export type ReputationBindingType = (typeof REPUTATION_BINDING_TYPES)[number];

/**
 * `reputation_identity_bindings` — proof that a person is a user of an application.
 * "No binding proof, no reputation effect": a deduction an application reports
 * needs an active binding of that application, proven no later than the action.
 *
 * Written two ways: the person's own session registers it (`session_proof`: only
 * somebody holding the person's token can), or the cutover moves Oxy's. No token or
 * other proof material is ever stored.
 */
export const reputationIdentityBindings = pgTable(
  'reputation_identity_bindings',
  {
    id: text('id').primaryKey(),
    /** NULL only on a moved row no application here is bound to. */
    applicationId: text('application_id'),
    userId: text('user_id').notNull(),
    bindingType: text('binding_type', { enum: REPUTATION_BINDING_TYPES }).notNull(),
    status: text('status', { enum: ['active', 'revoked'] })
      .notNull()
      .default('active'),
    verifiedAt: timestamptz().notNull(),
    revokedAt: timestamptz(),
    origin: text('origin', { enum: REPUTATION_ORIGINS }).notNull().default('crowdsource'),
    importBatch: text('import_batch'),
    /** Oxy's row, as it was, for a moved binding. Written only by the cutover; never served. */
    legacy: jsonb('legacy'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('reputation_identity_bindings_user_application_idx').on(t.userId, t.applicationId),
    // One live binding of its own per application and person; moved rows are keyed by Oxy's.
    uniqueIndex('reputation_identity_bindings_own_active_key')
      .on(t.applicationId, t.userId)
      .where(sql`${t.status} = 'active' and ${t.origin} = 'crowdsource'`),
    check(
      'reputation_identity_bindings_type_check',
      sql`${t.bindingType} in (${sql.raw(inList(REPUTATION_BINDING_TYPES))})`,
    ),
    check(
      'reputation_identity_bindings_revoked_check',
      sql`(${t.status} = 'revoked') = (${t.revokedAt} is not null)`,
    ),
    check(
      'reputation_identity_bindings_import_batch_check',
      sql`(${t.origin} = 'oxy_import') = (${t.importBatch} is not null)`,
    ),
  ],
);

/**
 * `reputation_conduct_effects` — what one decision did on the conduct axis, and the
 * strike it left. Oxy Trust kept this as two tables written together
 * (`moderation_effects`, `conduct_strikes`); one row cannot disagree with itself.
 *
 * ONE PENALTY PER INCIDENT is the unique index on (incident, person, axis, decision
 * revision): however many reports, applications' retries or rules name an incident,
 * the second consequence is refused by the database.
 *
 * `strike_status` NULL means the decision left no strike (its findings stay inside
 * the application). Active risk counts only while the strike is `active` and
 * unexpired, so a lapse needs no job: it is derived at read time.
 */
export const reputationConductEffects = pgTable(
  'reputation_conduct_effects',
  {
    id: text('id').primaryKey(),
    incidentId: text('incident_id').notNull(),
    caseId: text('case_id').notNull(),
    decisionId: text('decision_id').notNull(),
    decisionRevision: integer('decision_revision').notNull(),
    userId: text('user_id').notNull(),
    applicationId: text('application_id'),
    effectType: text('effect_type', { enum: CONDUCT_EFFECT_TYPES }).notNull(),
    status: text('status', { enum: CONDUCT_EFFECT_STATUSES }).notNull().default('applied'),
    /** What the ledger row took, for the explanation. The ledger is the authority. */
    points: points('points').notNull(),
    activeRisk: doublePrecision('active_risk').notNull().default(0),
    severity: text('severity', { enum: SEVERITIES }),
    family: text('family'),
    repetitionMultiplier: doublePrecision('repetition_multiplier').notNull().default(1),
    multiFindingMultiplier: doublePrecision('multi_finding_multiplier').notNull().default(1),
    policyVersion: text('policy_version').notNull(),
    transactionId: text('transaction_id')
      .notNull()
      .references(() => reputationTransactions.id, { onDelete: 'cascade' }),
    reversalTransactionId: text('reversal_transaction_id').references(
      () => reputationTransactions.id,
      { onDelete: 'set null' },
    ),
    reversalReason: text('reversal_reason'),
    appliedAt: timestamptz().notNull(),
    reversedAt: timestamptz(),
    strikeStatus: text('strike_status', { enum: CONDUCT_STRIKE_STATUSES }),
    riskExpiresAt: timestamptz(),
    strikeResolvedAt: timestamptz(),
    origin: text('origin', { enum: REPUTATION_ORIGINS }).notNull().default('crowdsource'),
    importBatch: text('import_batch'),
    /** Oxy's row, as it was, for a moved effect. Written only by the cutover; never served. */
    legacy: jsonb('legacy'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('reputation_conduct_effects_incident_key').on(
      t.incidentId,
      t.userId,
      t.effectType,
      t.decisionRevision,
    ),
    index('reputation_conduct_effects_user_idx').on(t.userId, t.appliedAt.desc()),
    index('reputation_conduct_effects_incident_revision_idx').on(t.incidentId, t.decisionRevision),
    index('reputation_conduct_effects_transaction_idx').on(t.transactionId),
    index('reputation_conduct_effects_import_batch_idx')
      .on(t.importBatch)
      .where(sql`${t.importBatch} is not null`),
    check(
      'reputation_conduct_effects_type_check',
      sql`${t.effectType} in (${sql.raw(inList(CONDUCT_EFFECT_TYPES))})`,
    ),
    check(
      'reputation_conduct_effects_status_check',
      sql`${t.status} in (${sql.raw(inList(CONDUCT_EFFECT_STATUSES))})`,
    ),
    check(
      'reputation_conduct_effects_severity_check',
      sql`${t.severity} is null or ${t.severity} in (${sql.raw(inList(SEVERITIES))})`,
    ),
    check(
      'reputation_conduct_effects_strike_check',
      sql`${t.strikeStatus} is null or (${t.strikeStatus} in (${sql.raw(inList(CONDUCT_STRIKE_STATUSES))}) and ${t.severity} is not null and ${t.family} is not null)`,
    ),
    check(
      'reputation_conduct_effects_reversal_check',
      sql`(${t.status} = 'reversed') = (${t.reversedAt} is not null)`,
    ),
    check(
      'reputation_conduct_effects_import_batch_check',
      sql`(${t.origin} = 'oxy_import') = (${t.importBatch} is not null)`,
    ),
  ],
);

export type ReputationIdentityBindingRow = typeof reputationIdentityBindings.$inferSelect;
export type ReputationConductEffectRow = typeof reputationConductEffects.$inferSelect;

/**
 * `reputation_vouches` — the vouch graph, as Oxy's identity service reports it.
 * Only these edges carry responsibility: signed, staked and consented. `slashed`
 * is set by this service, when a cascade crossed the edge.
 */
export const reputationVouches = pgTable(
  'reputation_vouches',
  {
    vouchId: text('vouch_id').primaryKey(),
    voucherUserId: text('voucher_user_id').notNull(),
    subjectUserId: text('subject_user_id').notNull(),
    stake: integer('stake').notNull(),
    status: text('status', { enum: ['active', 'withdrawn', 'slashed'] }).notNull(),
    vouchedAt: timestamptz().notNull(),
    endedAt: timestamptz(),
    origin: text('origin', { enum: REPUTATION_ORIGINS }).notNull().default('crowdsource'),
    importBatch: text('import_batch'),
    /** Oxy's row, as it was, for a moved vouch. Never served. */
    legacy: jsonb('legacy'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('reputation_vouches_subject_idx').on(t.subjectUserId),
    index('reputation_vouches_voucher_idx').on(t.voucherUserId),
    check(
      'reputation_vouches_status_check',
      sql`${t.status} in ('active', 'withdrawn', 'slashed')`,
    ),
    check('reputation_vouches_stake_check', sql`${t.stake} >= 0`),
    check('reputation_vouches_not_self_check', sql`${t.voucherUserId} <> ${t.subjectUserId}`),
    check(
      'reputation_vouches_import_batch_check',
      sql`(${t.origin} = 'oxy_import') = (${t.importBatch} is not null)`,
    ),
  ],
);

/**
 * `reputation_civic_history` — Oxy's civic jury as it was (validation requests with
 * their seats and verdicts, and co-vote affinities), moved verbatim so nothing is
 * lost when Oxy's tables go. Nothing serves or computes from it: civic claims are
 * now cases in this service's own jury.
 */
export const reputationCivicHistory = pgTable(
  'reputation_civic_history',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ['validation_request', 'validator_affinity'] }).notNull(),
    /** Everyone the document names, so account erasure can find it. */
    userIds: text('user_ids').array().notNull(),
    doc: jsonb('doc').notNull(),
    importBatch: text('import_batch').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('reputation_civic_history_batch_idx').on(t.importBatch),
    check(
      'reputation_civic_history_kind_check',
      sql`${t.kind} in ('validation_request', 'validator_affinity')`,
    ),
  ],
);

export type ReputationVouchRow = typeof reputationVouches.$inferSelect;
