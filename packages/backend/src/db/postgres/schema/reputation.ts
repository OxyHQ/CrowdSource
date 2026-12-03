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
  smallint,
  text,
  uniqueIndex,
  boolean,
} from 'drizzle-orm/pg-core';

import {
  REPUTATION_CATEGORIES,
  REPUTATION_EVIDENCE_KINDS,
  REPUTATION_TARGET_ENTITY_TYPES,
  REPUTATION_TRANSACTION_STATUSES,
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
    // No subtraction without a decision. See the header.
    check(
      'reputation_transactions_deduction_decision_check',
      sql`${t.points} >= 0 or ${t.decisionId} is not null or ${t.origin} = 'oxy_import'`,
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

    lastTransactionId: text('last_transaction_id'),
    recalculatedAt: timestamptz().notNull(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'reputation_balances_trust_tier_check',
      sql`${t.trustTier} in (${sql.raw(inList(TRUST_TIERS))})`,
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
    /** Who last changed a switch. */
    updatedBy: text('updated_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('reputation_settings_singleton_check', sql`${t.id} = 'reputation'`)],
);

export type ReputationTransactionRow = typeof reputationTransactions.$inferSelect;
export type ReputationBalanceRow = typeof reputationBalances.$inferSelect;
export type ReputationSubjectRow = typeof reputationSubjects.$inferSelect;
