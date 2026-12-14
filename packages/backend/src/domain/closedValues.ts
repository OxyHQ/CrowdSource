/**
 * Closed storage vocabularies shared by the domain layer and PostgreSQL CHECKs.
 *
 * Keeping each tuple here prevents a TypeScript union, a runtime branch and a
 * database constraint from becoming three independent lists. Values that cross
 * the public API boundary remain owned by `@crowdsource.you/contracts`.
 */

export const ORGANIZATION_STATUSES = ['active', 'suspended'] as const;
export const APPLICATION_STATUSES = ['active', 'suspended'] as const;
export const CREDENTIAL_STATUSES = ['active', 'revoked'] as const;

/** Oxy's age bands (oxy ADR 0067). Absent means unknown, which is never an adult. */
export const OXY_AGE_BANDS = ['under13', 'teen', 'adult'] as const;
export type OxyAgeBand = (typeof OXY_AGE_BANDS)[number];

export const CASE_STATUSES = [
  'received',
  'triaged',
  'awaiting_review',
  'under_review',
  'awaiting_consensus',
  'decided',
  'escalated',
  'appealed',
  'superseded',
  'closed',
] as const;

export const AUDIT_ACTIONS = [
  'report.ingress.accepted',
  'report.ingress.replayed',
  'report.ingress.rejected',
  'report.receipt.read',
  'case.read',
  'decision.read',
  'appeal.filed',
  'appeal.filed.replayed',
  'community_note.written',
  'community_note.withdrawn',
  'community_note.assignments.issued',
  'community_note.rated',
  'console.credential.issued',
  'console.credential.revoked',
  'console.webhook.secret.rotated',
  'console.delivery.replayed',
  'console.application.created',
  'evidence.withheld',
  'evidence.restored',
] as const;

/** Why a report was refused at ingress (`report.ingress.rejected`). */
export const INGRESS_REFUSAL_REASONS = [
  'schema_invalid',
  'application_mismatch',
  'unsafe_resource_url',
  'policy_unknown',
  'payload_conflict',
  'evidence_unverified',
] as const;

/**
 * Why a jury stopped being shown an evidence file (`evidence.withheld`), read
 * off what Oxy said about the file — or, for `file_unreferenceable`, off Oxy
 * refusing CrowdSource a reference to it (`modules/evidence/`).
 */
export const EVIDENCE_WITHHELD_REASONS = [
  'file_trashed',
  'file_blocked',
  'file_deleted',
  'file_private',
  'file_unavailable',
  'file_unreferenceable',
] as const;

export const AUDIT_REASONS = [...INGRESS_REFUSAL_REASONS, ...EVIDENCE_WITHHELD_REASONS] as const;

export const CONSOLE_ROLES = ['owner', 'admin', 'developer', 'viewer'] as const;
export const MEMBER_STATUSES = ['active', 'revoked'] as const;
export const STAFF_ROLES = ['policy', 'appeals', 'evidence', 'security'] as const;

export const STAFF_AUDIT_ACTIONS = [
  'staff.applications.read',
  'staff.escalated.read',
  'staff.metrics.read',
  'staff.deadletter.read',
  'staff.standing.changed',
  'staff.ethos.settings.changed',
  'staff.ethos.terms.recorded',
  'staff.ethos.fraud.recorded',
  // Written before Reputation was renamed Ethos. An audit record is history and is
  // never rewritten, so its action stays a valid value.
  'staff.reputation.settings.changed',
  'staff.reputation.terms.recorded',
  'staff.reputation.fraud.recorded',
  'staff.control_items.read',
  'staff.control_items.created',
  'staff.control_items.retired',
] as const;

export const CONTROL_ITEM_STATUSES = ['active', 'retired'] as const;
/** What a control's answer can be: the two outcomes a juror can be right about. */
export const CONTROL_OUTCOMES = ['violation', 'no_violation'] as const;
export type ControlOutcome = (typeof CONTROL_OUTCOMES)[number];

export const APPLICATION_STANDINGS = ['sandbox', 'trusted', 'restricted'] as const;

export const STANDING_REASONS = [
  'initial',
  'promotion_review_passed',
  'evidence_integrity_failed',
  'high_overturn_rate',
  'suspected_abuse',
  'investigation_closed',
] as const;

export const WEBHOOK_ENDPOINT_STATUSES = ['active', 'disabled'] as const;
export const WEBHOOK_DISABLED_REASONS = ['gone', 'operator'] as const;
export const WEBHOOK_ATTEMPT_OUTCOMES = ['succeeded', 'failed'] as const;
export const WEBHOOK_FAILURE_KINDS = [
  'http_status',
  'unsafe_target',
  'upstream_unreachable',
  'secret_unavailable',
  'endpoint_disabled',
] as const;
