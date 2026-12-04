/**
 * Which tables the database isolates, and which it deliberately does not.
 *
 * This is `defineTenantCollection` / `defineUnscopedCollection` carried across to
 * Postgres, and the reason it is a registry rather than a convention is the
 * defect that preceded it: `collectionBoundary.test.ts` could not see `Decision`
 * or `Appeal` because its module list was maintained by hand, so two of the most
 * consequential collections in the system sat outside the gate while every test
 * passed.
 *
 * So membership here is TOTAL. `postgresTableBoundary.realdb.test.ts` enumerates
 * the schema directory from the filesystem and fails the build for any table that
 * is in NEITHER list, and for any table in BOTH. Absence is a decision somebody
 * has to make, never a default — a new table cannot become unscoped by nobody
 * noticing it.
 */

/**
 * Tenant-owned. Every one of these carries `organization_id` + `application_id`,
 * row-level security ENABLED and FORCED, a `tenant_isolation` policy naming both
 * runtime parameters, and a `migrator_full_access` policy.
 */
export const TENANT_SCOPED_TABLES = [
  'aid_consents',
  'aid_decisions',
  'aid_reviews',
  'appeals',
  'audit_events',
  'case_reports',
  'cases',
  'community_note_assignments',
  'community_note_ratings',
  'community_note_status_revisions',
  'community_notes',
  'decisions',
  'policy_sets',
  'reports',
  'usage_counters',
  'webhook_attempts',
  'webhook_endpoints',
  'webhook_secrets',
] as const;

/**
 * Which tenant columns a table carries, as a claim the live catalogue can refuse.
 *
 * This is separate from the exemption KIND below, and the separation is the
 * point. A kind is a REASON — why no policy predicate is correct — and two tables
 * can share a reason while carrying different columns. Folding the shape into the
 * kind would force one of two bad outcomes: a kind per shape, which stops being a
 * reason and becomes a restatement of the schema; or a shape literal that is
 * false for some member. Declared separately, each entry states the truth twice
 * and the gate checks the half a database can see.
 */
export const TENANT_COLUMN_SHAPES = [
  /** Both `organization_id` and `application_id`, both `NOT NULL`. */
  'both_not_null',
  /** `organization_id` only; no `application_id` column exists. */
  'organization_only',
  /** `application_id` only and `NOT NULL`; no `organization_id` column exists. */
  'application_only',
  /** `application_id` only and NULLABLE; no `organization_id` column exists. */
  'application_nullable',
  /** Neither column exists. */
  'neither',
] as const;

export type TenantColumnShape = (typeof TENANT_COLUMN_SHAPES)[number];

/**
 * Why a table carries no tenant policy.
 *
 * A discriminated union rather than a sentence, because the string this replaced
 * could not be contradicted by anything. Prose stating "this has no tenant
 * dimension" reads identically whether or not the table carries the two columns,
 * so a misclassification survives indefinitely — and, worse, a table that HAS the
 * columns reads to the next auditor as one that SHOULD have had a policy. A kind
 * that implies a checkable shape turns that into a build failure.
 *
 * The four kinds are the four genuinely different reasons a policy would be
 * wrong, and they are not interchangeable: three of them describe tables that DO
 * carry tenant columns, and each would break something different if a policy
 * keyed on the two runtime parameters were added.
 */
export type UnscopedReason =
  /**
   * Reading the row is what PRODUCES a `TenantContext`, so a policy keyed on the
   * runtime parameters would be CIRCULAR — the parameters cannot be set until
   * after the very read that would be filtered by them.
   *
   * Read off the call sites rather than assumed: `credential.service.ts:106`
   * resolves a presented credential with `findOne({ credentialId })` and no tenant
   * term at all, and `membership.service.ts:83` finds which organizations a person
   * belongs to with `find({ oxyUserId, status: 'active' })`. Each read is what
   * yields the tenant. A policy on these tables would leave the service unable to
   * authenticate anybody.
   */
  | {
      kind: 'defines_the_tenant';
      shape: TenantColumnShape;
      why: string;
      readers: readonly string[];
    }
  /**
   * The row has no tenant dimension at all. A reviewer is a person drawn across
   * every application; a staff member acts across every tenant; a co-service pair
   * spans every panel its two members have sat on.
   *
   * The shape is pinned to a literal, so a table filed here that actually carries
   * a tenant column is unrepresentable in the type.
   */
  | { kind: 'no_tenant_dimension'; shape: 'neither'; why: string; readers: readonly string[] }
  /**
   * The row IS tenant-owned and carries both keys, stamped from its parent inside
   * the parent's own transaction — but the only caller that reads it holds an Oxy
   * session, which carries no tenant to scope by.
   *
   * The exemption is therefore about the READER, not the row, and this is the kind
   * most at risk of being "fixed" later: the data is tenant-attributed and
   * correct, so a policy looks obviously missing. It is not. A policy keyed on the
   * two runtime parameters would make these tables unreadable by their only
   * reader, because that reader can never set them.
   *
   * Shape pinned to a literal: a table filed here that does not carry both
   * columns `NOT NULL` cannot be expressed.
   */
  | {
      kind: 'tenant_stamped_reached_through_parent';
      shape: 'both_not_null';
      why: string;
      readers: readonly string[];
    }
  /**
   * The row NAMES a tenant without BELONGING to one. The tenant is an attribute of
   * the fact recorded rather than its owner, so no predicate is right: filtering
   * would hide rows from the only readers that need them, and the rows are not any
   * customer's data to isolate in the first place.
   *
   * Deliberately NOT phrased as "read across tenants by design". That would be a
   * claim about a READER, and `staff_audit_events` has no reader in production
   * code today — the sole call site is the append in `staffAudit.collection.ts`,
   * and the only reads live in an integration test. A kind asserting a
   * cross-tenant reader would be false for it now and would silently become true
   * later, which is exactly the sort of statement nobody goes back to check. A
   * property of the ROW stays true either way.
   */
  | {
      kind: 'tenant_attributed_not_tenant_owned';
      shape: TenantColumnShape;
      why: string;
      readers: readonly string[];
    };

/**
 * Exempt, each with the kind of exemption, the tenant columns it claims to carry,
 * and the reason in prose.
 *
 * The gate asserts all three: that the kind is one of the four, that the declared
 * shape matches `information_schema.columns` on a live server, and that the reason
 * is a real sentence.
 *
 * What it CANNOT check is the reader claim — that a tenantless caller is genuinely
 * the only one — which is carried by `why` and by the call sites cited in it, and
 * is human-checkable only. Stating that limit here is deliberate: a gate believed
 * to check more than it does is worse than one whose boundary is written down.
 */
export const UNSCOPED_TABLES: Readonly<Record<string, UnscopedReason>> = {
  // ── defines_the_tenant ────────────────────────────────────────────────────
  organization_identity_archives: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'organization_only',
    why: 'Immutable migration provenance read only by post-migration verification, never an application identity source.',
    readers: ['src/db/postgres/migrations/0019_central_organizations_post.sql'],
  },
  organizations: {
    kind: 'defines_the_tenant',
    shape: 'organization_only',
    why: 'An organization IS the tenant root; there is no wider tenant to scope it by, and the row carries no application at all.',
    readers: [
      'src/modules/console/membership.service.ts#assertOrganizationUsable',
      'src/modules/console/membership.service.ts#grantMembership',
      'src/modules/console/membership.service.ts#membershipsWithOrganizations',
      'src/modules/console/trustSafety.routes.ts#namesFor',
      'src/modules/evidence/evidenceFiles.ts#assertEvidenceOwnedByTenant',
      'src/modules/tenancy/provisioning.service.ts#createApplication',
      'src/modules/tenancy/provisioning.service.ts#createOrganization',
      'src/modules/tenancy/provisioning.service.ts#setOrganizationStatus',
    ],
  },
  applications: {
    kind: 'defines_the_tenant',
    shape: 'both_not_null',
    why: 'Credential resolution reads an application before any tenant context exists; its own id is half of every other table’s tenant key.',
    readers: [
      'src/db/postgres/repositories/reputationTrust.ts#applicationExists',
      'src/db/postgres/repositories/accountErasure.ts#listApplicationTenants',
      'src/modules/console/console.routes.ts#pathOrganizationId',
      'src/modules/console/membership.service.ts#resolveApplicationForMember',
      'src/modules/console/trustSafety.routes.ts#namesFor',
      'src/modules/evidence/evidenceFiles.ts#assertEvidenceOwnedByTenant',
      'src/modules/tenancy/credential.service.ts#authenticateServiceCredential',
      'src/modules/tenancy/provisioning.service.ts#createApplication',
      'src/modules/tenancy/provisioning.service.ts#issueApplicationCredential',
      'src/modules/tenancy/provisioning.service.ts#setApplicationStatus',
    ],
  },
  application_credentials: {
    kind: 'defines_the_tenant',
    shape: 'both_not_null',
    why: 'A presented credential is looked up by its own id (credential.service.ts:106, no tenant term), and that read is what yields the tenant.',
    readers: [
      'src/modules/tenancy/credential.service.ts#authenticateServiceCredential',
      'src/modules/tenancy/provisioning.service.ts#issueApplicationCredential',
      'src/modules/tenancy/provisioning.service.ts#listApplicationCredentials',
      'src/modules/tenancy/provisioning.service.ts#revokeCredential',
    ],
  },
  organization_members: {
    kind: 'defines_the_tenant',
    shape: 'organization_only',
    why: 'A membership row ESTABLISHES the tenant for a console session (membership.service.ts:83 reads by oxyUserId), so a filter by the tenant it derives would be circular.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#eraseConsoleIdentity',
      'src/modules/console/membership.service.ts#createModerationWorkspace',
      'src/modules/console/membership.service.ts#grantMembership',
      'src/modules/console/membership.service.ts#membersOf',
      'src/modules/console/membership.service.ts#membershipsOf',
      'src/modules/console/membership.service.ts#requireMembership',
      'src/modules/console/membership.service.ts#resolveApplicationForMember',
      'src/modules/console/membership.service.ts#revokeMembership',
    ],
  },

  // ── no_tenant_dimension ───────────────────────────────────────────────────
  control_items: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'Synthetic known-answer material Trust & Safety writes; it belongs to no application and is never returned to one or to a reviewer.',
    readers: [
      'src/db/postgres/repositories/controls.ts#insertControlItem',
      'src/db/postgres/repositories/controls.ts#listControlItems',
      'src/db/postgres/repositories/controls.ts#retireControlItem',
      'src/db/postgres/repositories/controls.ts#findUnseenControlItems',
    ],
  },
  control_assignments: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'A control put in front of a reviewer, who belongs to no application; read only to grade and settle it.',
    readers: [
      'src/db/postgres/repositories/controls.ts#insertControlAssignment',
      'src/db/postgres/repositories/controls.ts#gradeControlAssignment',
      'src/db/postgres/repositories/controls.ts#lockControlAssignment',
      'src/db/postgres/repositories/controls.ts#markControlSettled',
    ],
  },
  reviewer_profiles: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'A reviewer is a person drawn across every application, not data owned by one tenant; profiles carry no tenant keys and are never returned to an application-API caller.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#eraseReviewer',
      'src/db/postgres/repositories/accountErasure.ts#findReviewerIdByOxyUserId',
      'src/modules/consensus/consensus.service.ts#evaluateCase',
      'src/modules/reviewer/reviewer.service.ts#completeTrainingModule',
      'src/modules/reviewer/reviewer.service.ts#ensureReviewerProfile',
      'src/modules/reviewer/reviewer.service.ts#mutateProfile',
      'src/modules/reviewer/reviewer.service.ts#recordSubmittedReview',
      'src/modules/reviewer/reviewer.service.ts#submitCalibration',
      'src/modules/reviewer/reviewer.service.ts#updateReviewerPreferences',
      'src/modules/sortition/candidatePool.ts#sampleCandidates',
      'src/modules/sortition/sortition.service.ts#gatherParties',
      'src/modules/sortition/sortition.service.ts#seatedIncumbents',
    ],
  },
  reputation_source_weights: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'The weight of a SOURCE (an operator, however many applications), computed from the ledger across all of them; not a tenant’s data and never returned to one.',
    readers: [
      'src/db/postgres/repositories/reputationTrust.ts#findSourceWeight',
      'src/db/postgres/repositories/reputationTrust.ts#listSourceWeights',
      'src/db/postgres/repositories/reputationTrust.ts#upsertSourceWeight',
    ],
  },
  reputation_conduct_effects: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'application_nullable',
    why: 'A consequence on a PERSON’s conduct axis, shown to that person only; application_id names who reported it, not an owner.',
    readers: [
      'src/db/postgres/repositories/reputationConduct.ts#priorStrikeIncidents',
      'src/db/postgres/repositories/reputationConduct.ts#appliedEffectsBeforeRevision',
      'src/db/postgres/repositories/reputationConduct.ts#reverseEffectOfTransaction',
      'src/db/postgres/repositories/reputationConduct.ts#effectsOfPerson',
      'src/db/postgres/repositories/reputationConduct.ts#insertConductEffect',
      'src/db/postgres/repositories/reputationConduct.ts#eraseConductOfPerson',
    ],
  },
  reputation_identity_bindings: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'application_nullable',
    why: 'A PERSON’s proof of presence in an application, written by the person’s own session; no tenant reads the table.',
    readers: [
      'src/db/postgres/repositories/reputationConduct.ts#findBindingBefore',
      'src/db/postgres/repositories/reputationConduct.ts#insertSessionBinding',
      'src/db/postgres/repositories/reputationConduct.ts#eraseConductOfPerson',
    ],
  },
  reputation_vouches: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'The vouch graph between PEOPLE, reported by the identity source and walked by the ledger; no tenant reads it.',
    readers: [
      'src/db/postgres/repositories/reputationCivic.ts#upsertVouch',
      'src/db/postgres/repositories/reputationCivic.ts#vouchesLiveAt',
      'src/db/postgres/repositories/reputationCivic.ts#slashVouches',
      'src/db/postgres/repositories/reputationCivic.ts#eraseCivicOfPerson',
    ],
  },
  reputation_civic_history: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'Oxy’s retired civic jury, moved verbatim; nothing serves it and only the cutover and erasure touch it.',
    readers: ['src/db/postgres/repositories/reputationCivic.ts#eraseCivicOfPerson'],
  },
  reputation_flags: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'Integrity findings about a person or a source for a human to look at; an Oxy Trust & Safety record, never a tenant’s.',
    readers: [
      'src/db/postgres/repositories/reputation.ts#eraseReputationSubject',
      'src/db/postgres/repositories/reputationTrust.ts#insertFlag',
    ],
  },
  reputation_account_links: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'Which accounts belong to one PERSON, reported by Oxy’s identity service; a person belongs to no application.',
    readers: [
      'src/db/postgres/repositories/reputation.ts#eraseReputationSubject',
      'src/db/postgres/repositories/reputationTrust.ts#findLinkedUserIds',
      'src/db/postgres/repositories/reputationTrust.ts#replaceAccountLinks',
    ],
  },
  reputation_job_runs: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'When this SERVICE’s own scheduled reputation jobs last ran and which task holds one; no tenant owns them.',
    readers: [
      'src/db/postgres/repositories/reputationTrust.ts#claimReputationJob',
      'src/db/postgres/repositories/reputationTrust.ts#finishReputationJob',
    ],
  },
  reputation_balances: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'The derived standing of a PERSON, recomputable from the ledger; a person belongs to no application, and the row carries no tenant keys.',
    readers: [
      'src/db/postgres/repositories/reputation.ts#eraseReputationSubject',
      'src/db/postgres/repositories/reputation.ts#findBalance',
      'src/db/postgres/repositories/reputation.ts#upsertBalance',
    ],
  },
  reputation_settings: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'The service’s own reputation switches, one row for the whole deployment; no tenant owns them and no tenant reads them.',
    readers: [
      'src/db/postgres/repositories/reputation.ts#eraseReputationSubject',
      'src/db/postgres/repositories/reputationSettings.ts#readReputationSettings',
      'src/db/postgres/repositories/reputationSettings.ts#writeReputationSettings',
    ],
  },
  reputation_subjects: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'Facts about a PERSON the ledger cannot express (whether Oxy verified them); a person belongs to no application, and the row carries no tenant keys.',
    readers: [
      'src/db/postgres/repositories/reputation.ts#eraseReputationSubject',
      'src/db/postgres/repositories/reputation.ts#findSubject',
      'src/db/postgres/repositories/reputation.ts#setVerifiedFromLedger',
      'src/db/postgres/repositories/reputationTrust.ts#setIdentityBits',
      'src/db/postgres/repositories/reputation.ts#verifiedAmong',
      'src/db/postgres/repositories/reputation.ts#verifiedUsersOfSourceSince',
    ],
  },
  account_erasures: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'The ledger of erasing a deleted Oxy account. A person belongs to no application, and one deletion reaches every tenant that names them, so the record of that work cannot sit behind one tenant’s policy.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#claimAccountErasure',
      'src/db/postgres/repositories/accountErasure.ts#completeAccountErasure',
      'src/db/postgres/repositories/accountErasure.ts#failAccountErasure',
      'src/db/postgres/repositories/accountErasure.ts#findAccountErasure',
      'src/db/postgres/repositories/accountErasure.ts#findRetryableAccountErasures',
      'src/db/postgres/repositories/accountErasure.ts#recordAccountErasure',
    ],
  },
  account_event_cursors: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'How far Oxy’s account-event feed has been read, and which task holds it. The feed is addressed to this SERVICE, not to any tenant.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#advanceAccountEventCursor',
      'src/db/postgres/repositories/accountErasure.ts#claimAccountEventFeed',
      'src/db/postgres/repositories/accountErasure.ts#releaseAccountEventFeed',
    ],
  },
  oxy_file_events: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'The ledger of Oxy file events (oxy ADR 0043 D9). Oxy addresses them to this SERVICE’s application, one event per file for every case that uses it, so the record cannot sit behind one tenant’s policy.',
    readers: [
      'src/db/postgres/repositories/evidenceFiles.ts#applyFileEventToEvidence',
      'src/db/postgres/repositories/evidenceFiles.ts#recordOxyFileEvent',
    ],
  },
  oxy_file_reconciliations: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'Which task holds the nightly reconciliation of this service’s Oxy file references, and what the last run found. The references are the SERVICE’s, across every tenant.',
    readers: [
      'src/db/postgres/repositories/evidenceFiles.ts#claimReconciliation',
      'src/db/postgres/repositories/evidenceFiles.ts#finishReconciliation',
    ],
  },
  reviewer_affinities: {
    kind: 'no_tenant_dimension',
    shape: 'neither',
    why: 'Co-service is a property of a PAIR of people across every panel they have sat on, and panels span tenants; the pair has no owning application.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#eraseReviewer',
      'src/modules/sortition/sortition.service.ts#bumpAffinities',
      'src/modules/sortition/sortition.service.ts#gatherAffinity',
    ],
  },

  // ── tenant_stamped_reached_through_parent ─────────────────────────────────
  aid_assignments: {
    kind: 'tenant_stamped_reached_through_parent',
    shape: 'both_not_null',
    why: 'An aid seat joins a tenant’s review to a tenantless reviewer, read by an Oxy session with no tenant to scope by; rows are stamped from the review in the draw’s transaction.',
    readers: [
      'src/db/postgres/repositories/aidJury.ts#findAidAssignment',
      'src/db/postgres/repositories/aidJury.ts#listAidAssignments',
      'src/db/postgres/repositories/aidJury.ts#findNextAidAssignment',
    ],
  },
  aid_draws: {
    kind: 'tenant_stamped_reached_through_parent',
    shape: 'both_not_null',
    why: 'An aid draw records reviewers, who belong to no tenant, beside the review they were drawn for; written by the aid worker and returned to no API caller.',
    readers: [
      'src/db/postgres/repositories/aidJury.ts#insertAidDraw',
      'src/db/postgres/repositories/aidJury.ts#listAidDraws',
    ],
  },
  assignments: {
    kind: 'tenant_stamped_reached_through_parent',
    shape: 'both_not_null',
    why: 'An assignment joins a tenant’s case to a reviewer who belongs to none, and is read by an Oxy session carrying no tenant to scope by (sortition.service.ts:177); rows are stamped from the case inside the draw transaction.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#eraseReviewer',
      'src/modules/consensus/consensus.service.ts#evaluateCase',
      'src/modules/sortition/assignment.service.ts#authorizeAssignment',
      'src/modules/sortition/assignment.service.ts#consumeAssignmentForReview',
      'src/modules/sortition/assignment.service.ts#expireDueAssignments',
      'src/modules/sortition/assignment.service.ts#nextAssignment',
      'src/modules/sortition/assignment.service.ts#openAssignment',
      'src/modules/sortition/assignment.service.ts#recuseAssignment',
      'src/modules/sortition/exposure.ts#exposureRows',
      'src/modules/sortition/sortition.service.ts#gatherParties',
      'src/modules/sortition/sortition.service.ts#openPanel',
      'src/modules/sortition/sortition.service.ts#panelAssignments',
      'src/modules/sortition/sortition.service.ts#replayDraw',
      'src/modules/sortition/sortition.worker.ts#handleAssignmentVacated',
      'src/modules/sortition/sortition.worker.ts#handleCaseReadyForReview',
    ],
  },
  case_evidence_files: {
    kind: 'tenant_stamped_reached_through_parent',
    shape: 'both_not_null',
    why: 'The Oxy files a case’s evidence is made of, stamped from the case in the report’s transaction. Read across every tenant by the reference worker, the file-events receiver (an event names a file, never a tenant) and the reconciliation, and by the reviewer surface, whose Oxy session carries no tenant.',
    readers: [
      'src/db/postgres/repositories/evidenceFiles.ts#applyFileEventToEvidence',
      'src/db/postgres/repositories/evidenceFiles.ts#claimDueEvidenceReferences',
      'src/db/postgres/repositories/evidenceFiles.ts#finishEvidenceReference',
      'src/db/postgres/repositories/evidenceFiles.ts#insertCaseEvidenceFiles',
      'src/db/postgres/repositories/evidenceFiles.ts#lockEvidenceByFile',
      'src/db/postgres/repositories/evidenceFiles.ts#referencedEvidenceInventory',
      'src/db/postgres/repositories/evidenceFiles.ts#withheldEvidenceFileIds',
    ],
  },
  sortition_draws: {
    kind: 'tenant_stamped_reached_through_parent',
    shape: 'both_not_null',
    why: 'A draw records reviewers, who belong to no tenant, alongside the case they were drawn for; it is written by the sortition worker and never returned to an application-API caller.',
    readers: [
      'src/modules/sortition/sortition.service.ts#openPanel',
      'src/modules/sortition/sortition.service.ts#recordRefusal',
      'src/modules/sortition/sortition.service.ts#replayDraw',
    ],
  },
  reviews: {
    kind: 'tenant_stamped_reached_through_parent',
    shape: 'both_not_null',
    why: 'A review joins a tenant’s case to a tenantless reviewer, and §4.1’s history reads a reviewer’s own reviews across every application (reviewHistory.ts:192, no tenant term); rows are stamped from the assignment.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#eraseReviewer',
      'src/modules/consensus/consensus.service.ts#evaluateCase',
      'src/modules/review/review.service.ts#submitReview',
      'src/modules/review/reviewHistory.ts#reviewHistoryPage',
    ],
  },
  outbox_events: {
    kind: 'tenant_stamped_reached_through_parent',
    shape: 'both_not_null',
    why: 'The dispatcher claims and publishes across every tenant (outbox.dispatcher.ts is the sole reader); rows are tenant-stamped on write.',
    readers: [
      'src/modules/outbox/outbox.collection.ts#appendOutboxEvent',
      'src/modules/outbox/outbox.dispatcher.ts#claimNext',
      'src/modules/outbox/outbox.dispatcher.ts#markDispatched',
      'src/modules/outbox/outbox.dispatcher.ts#markFailed',
    ],
  },
  webhook_deliveries: {
    kind: 'tenant_stamped_reached_through_parent',
    shape: 'both_not_null',
    why: 'The delivery worker claims due rows across every tenant (claimDueDelivery matches on status and a deadline only); rows are tenant-stamped on write, and their attempts ARE scoped.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#anonymiseWebhookBodies',
      'src/modules/webhooks/delivery.service.ts#claimDueDelivery',
      'src/modules/webhooks/delivery.service.ts#deliveryCountsAcrossTenants',
      'src/modules/webhooks/delivery.service.ts#deliveryHealthFor',
      'src/modules/webhooks/delivery.service.ts#findTenantDelivery',
      'src/modules/webhooks/delivery.service.ts#listDeadLetteredDeliveriesAcrossTenants',
      'src/modules/webhooks/delivery.service.ts#listTenantDeliveries',
      'src/modules/webhooks/delivery.service.ts#recordAttempt',
      'src/modules/webhooks/delivery.service.ts#recordDelivery',
      'src/modules/webhooks/delivery.service.ts#replayDeadLetteredDelivery',
    ],
  },

  // ── tenant_attributed_not_tenant_owned ────────────────────────────────────
  staff_audit_events: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'application_nullable',
    why: 'The trail of privileged activity. Its application_id is the application ACTED ON and is nullable; the row is the operator’s act, not a customer’s data, and filing it in tenant-scoped audit_events would force a choice between an incomplete trail and filling every customer’s with operator activity.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#eraseConsoleIdentity',
      'src/modules/console/staffAudit.collection.ts#appendStaffAuditEvent',
    ],
  },
  reputation_transactions: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'application_nullable',
    why: 'One ledger for every person across every application: a row is about a PERSON, and application_id names who reported it (NULL on a row moved from Oxy that no CrowdSource application is bound to), not an owner. What an application may read of it is decided by modules/reputation/access.ts, and there is no repository that takes an application’s own handle.',
    readers: [
      'src/db/postgres/repositories/reputation.ts#countByApplicationSince',
      'src/db/postgres/repositories/reputationCivic.ts#liveCascadeRowsOfCase',
      'src/db/postgres/repositories/reputationCivic.ts#cascadeLossSince',
      'src/db/postgres/repositories/reputation.ts#verifiedUsersOfSourceSince',
      'src/db/postgres/repositories/reputation.ts#sumPositiveFromSource',
      'src/db/postgres/repositories/reputation.ts#sumDeductions',
      'src/db/postgres/repositories/reputation.ts#liveGainsOfSource',
      'src/db/postgres/repositories/reputation.ts#firstSeenAt',
      'src/db/postgres/repositories/reputation.ts#dependentsOf',
      'src/db/postgres/repositories/reputation.ts#countPayingOnTarget',
      'src/db/postgres/repositories/reputation.ts#countPairPaying',
      'src/db/postgres/repositories/reputation.ts#attendeesOf',
      'src/db/postgres/repositories/reputation.ts#actorEdgesSince',
      'src/db/postgres/repositories/reputation.ts#countByUserAndSourceSince',
      'src/db/postgres/repositories/reputation.ts#countPaying',
      'src/db/postgres/repositories/reputation.ts#eraseReputationSubject',
      'src/db/postgres/repositories/reputation.ts#findBySourceEvent',
      'src/db/postgres/repositories/reputation.ts#findEarned',
      'src/db/postgres/repositories/reputation.ts#findReversalOf',
      'src/db/postgres/repositories/reputation.ts#findTransactionById',
      'src/db/postgres/repositories/reputation.ts#hasActiveSince',
      'src/db/postgres/repositories/reputation.ts#insertTransaction',
      'src/db/postgres/repositories/reputation.ts#ledgerLinesOf',
      'src/db/postgres/repositories/reputation.ts#markReversed',
      'src/db/postgres/repositories/reputation.ts#pageTransactions',
    ],
  },
  reputation_consents: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'application_only',
    why: 'A PERSON’s consent for one application: the person is the owner and application_id names whom they consented to.',
    readers: [
      'src/db/postgres/repositories/reputation.ts#eraseReputationSubject',
      'src/db/postgres/repositories/reputationTrust.ts#findConsent',
      'src/db/postgres/repositories/reputationTrust.ts#listConsents',
      'src/db/postgres/repositories/reputationTrust.ts#revokeConsent',
      'src/db/postgres/repositories/reputationTrust.ts#upsertConsent',
    ],
  },
  reputation_tenant_terms: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'application_only',
    why: 'The signed terms an Oxy administrator records ABOUT an application; written by staff and read to gate issuance and reads, never by the tenant.',
    readers: [
      'src/db/postgres/repositories/reputation.ts#eraseReputationSubject',
      'src/db/postgres/repositories/reputationTrust.ts#findTenantTerms',
      'src/db/postgres/repositories/reputationTrust.ts#upsertTenantTerms',
    ],
  },
  reviewer_relations: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'application_only',
    why: 'A reviewer’s declared conflicts follow the PERSON across every application they may be drawn for; application_id names whose principal id space the conflict is written in, not an owner.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#deleteReviewerRowsNamingPrincipal',
      'src/db/postgres/repositories/accountErasure.ts#eraseReviewer',
      'src/modules/reviewer/reviewer.service.ts#declareReviewerRelation',
      'src/modules/sortition/sortition.service.ts#gatherParties',
    ],
  },
  reviewer_principal_links: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'application_only',
    why: 'Which application account a reviewer says is theirs (§8.5 self-exclusion). Extracted from ReviewerProfile.principalLinks because the draw queries into it; the row is a fact about a person and application_id names the id space, not an owner.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#deleteReviewerRowsNamingPrincipal',
      'src/db/postgres/repositories/accountErasure.ts#eraseReviewer',
      'src/modules/reviewer/reviewer.service.ts#ensureReviewerProfile',
      'src/modules/reviewer/reviewer.service.ts#signalsOf',
      'src/modules/reviewer/reviewer.service.ts#updateReviewerPreferences',
      'src/modules/sortition/exclusions.ts#exclusionFor',
      'src/modules/sortition/sortition.service.ts#gatherParties',
    ],
  },
  app_trust_snapshots: {
    kind: 'tenant_attributed_not_tenant_owned',
    shape: 'both_not_null',
    why: 'CrowdSource’s own opinion OF an application. Trust & Safety compares standing across every application with no filter (§4.3), and the tenant-serving read re-imposes the pair explicitly in applicationTrustFor rather than relying on a policy.',
    readers: [
      'src/db/postgres/repositories/accountErasure.ts#eraseConsoleIdentity',
      'src/modules/trust/applicationTrust.service.ts#applicationCountsByStanding',
      'src/modules/trust/applicationTrust.service.ts#applicationTrustFor',
      'src/modules/trust/applicationTrust.service.ts#createApplicationTrust',
      'src/modules/trust/applicationTrust.service.ts#listApplicationTrust',
      'src/modules/trust/applicationTrust.service.ts#setApplicationStanding',
    ],
  },
};

/** Every table this service declares, in either category. */
export function declaredTableNames(): readonly string[] {
  return [...TENANT_SCOPED_TABLES, ...Object.keys(UNSCOPED_TABLES)];
}
