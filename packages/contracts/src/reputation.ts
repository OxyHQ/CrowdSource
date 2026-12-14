/**
 * The names these contracts carried before Reputation was renamed Ethos
 * (2026-12-14), kept so a consumer of the earlier release still compiles and runs.
 *
 * Every one is the SAME object as its `Ethos*` successor, never a copy, so a value
 * parsed, compared or `instanceof`-checked through either name behaves identically.
 * New code uses the `Ethos*` names.
 */

import {
  ETHOS_ATTESTATIONS,
  ETHOS_CATEGORIES,
  ETHOS_CONTEXTS,
  ETHOS_EVIDENCE_KINDS,
  ETHOS_INFLUENCE_CONTEXTS,
  ETHOS_PAGE_LIMITS,
  ETHOS_PROHIBITED_PURPOSES,
  ETHOS_PURPOSES,
  ETHOS_REGION_NOT_ELIGIBLE,
  ETHOS_REPORTERS,
  ETHOS_RESTORATION_REASONS,
  ETHOS_SEVERITY_TIERS,
  ETHOS_TARGET_ENTITY_TYPES,
  ETHOS_TRANSACTION_STATUSES,
  EthosAttestationSchema,
  EthosAwardResultSchema,
  EthosAwardSchema,
  EthosBalanceSchema,
  EthosBalanceSummarySchema,
  EthosBreakdownSchema,
  EthosCategorySchema,
  EthosConductEffectSchema,
  EthosConductSchema,
  EthosConsentGrantSchema,
  EthosConsentSchema,
  EthosContextSchema,
  EthosEvidenceKindSchema,
  EthosEvidenceSchema,
  EthosIdentitySignalsSchema,
  EthosInfluenceContextSchema,
  EthosInfluenceResultSchema,
  EthosInfluenceSchema,
  EthosPointsSchema,
  EthosPurposeSchema,
  EthosReliabilitySchema,
  EthosReporterSchema,
  EthosRestorationReasonSchema,
  EthosRestorationSchema,
  EthosRuleLimitsSchema,
  EthosRuleSchema,
  EthosRulesResponseSchema,
  EthosSeverityTierSchema,
  EthosSubjectReadSchema,
  EthosTargetEntityTypeSchema,
  EthosTermsSchema,
  EthosTransactionPageSchema,
  EthosTransactionSchema,
  EthosTransactionStatusSchema,
  EthosVouchSchema,
  type EthosAttestation,
  type EthosAward,
  type EthosAwardResult,
  type EthosBalance,
  type EthosBalanceSummary,
  type EthosBreakdown,
  type EthosCategory,
  type EthosConduct,
  type EthosConductEffect,
  type EthosConsent,
  type EthosConsentGrant,
  type EthosContext,
  type EthosEvidence,
  type EthosEvidenceKind,
  type EthosIdentitySignals,
  type EthosInfluence,
  type EthosInfluenceContext,
  type EthosInfluenceResult,
  type EthosProhibitedPurpose,
  type EthosPurpose,
  type EthosReliability,
  type EthosReporter,
  type EthosRestoration,
  type EthosRestorationReason,
  type EthosRule,
  type EthosRuleLimits,
  type EthosRulesResponse,
  type EthosSeverityTier,
  type EthosSubjectRead,
  type EthosTargetEntityType,
  type EthosTerms,
  type EthosTransaction,
  type EthosTransactionPage,
  type EthosTransactionStatus,
  type EthosVouch,
} from './ethos.js';
import {
  ETHOS_EVENT_DECISION_STATUSES,
  EthosEventDecisionStatusSchema,
  EthosEventFindingSchema,
  EthosEventSchema,
  EthosEventSubjectSchema,
  type EthosEvent,
  type EthosEventDecisionStatus,
  type EthosEventFinding,
  type EthosEventSubject,
} from './ethos-events.js';
import { EthosPolicyVersionsSchema, type EthosPolicyVersions } from './policies.js';
import {
  ETHOS_ELIGIBLE_FINDING_SCOPES,
  EthosEligibleFindingScopeSchema,
  type EthosEligibleFindingScope,
} from './taxonomy.js';

/** @deprecated Renamed to {@link ETHOS_ELIGIBLE_FINDING_SCOPES}. */
export const REPUTATION_ELIGIBLE_FINDING_SCOPES = ETHOS_ELIGIBLE_FINDING_SCOPES;

/** @deprecated Renamed to {@link EthosEligibleFindingScopeSchema}. */
export const ReputationEligibleFindingScopeSchema = EthosEligibleFindingScopeSchema;

/** @deprecated Renamed to {@link EthosEligibleFindingScope}. */
export type ReputationEligibleFindingScope = EthosEligibleFindingScope;

/** @deprecated Renamed to {@link EthosPolicyVersionsSchema}. */
export const ReputationPolicyVersionsSchema = EthosPolicyVersionsSchema;

/** @deprecated Renamed to {@link EthosPolicyVersions}. */
export type ReputationPolicyVersions = EthosPolicyVersions;

/** @deprecated Renamed to {@link ETHOS_EVENT_DECISION_STATUSES}. */
export const REPUTATION_EVENT_DECISION_STATUSES = ETHOS_EVENT_DECISION_STATUSES;

/** @deprecated Renamed to {@link EthosEventDecisionStatusSchema}. */
export const ReputationEventDecisionStatusSchema = EthosEventDecisionStatusSchema;

/** @deprecated Renamed to {@link EthosEventDecisionStatus}. */
export type ReputationEventDecisionStatus = EthosEventDecisionStatus;

/** @deprecated Renamed to {@link EthosEventSubjectSchema}. */
export const ReputationEventSubjectSchema = EthosEventSubjectSchema;

/** @deprecated Renamed to {@link EthosEventSubject}. */
export type ReputationEventSubject = EthosEventSubject;

/** @deprecated Renamed to {@link EthosEventFindingSchema}. */
export const ReputationEventFindingSchema = EthosEventFindingSchema;

/** @deprecated Renamed to {@link EthosEventFinding}. */
export type ReputationEventFinding = EthosEventFinding;

/** @deprecated Renamed to {@link EthosEventSchema}. */
export const ReputationEventSchema = EthosEventSchema;

/** @deprecated Renamed to {@link EthosEvent}. */
export type ReputationEvent = EthosEvent;

/** @deprecated Renamed to {@link EthosPointsSchema}. */
export const ReputationPointsSchema = EthosPointsSchema;

/** @deprecated Renamed to {@link ETHOS_CATEGORIES}. */
export const REPUTATION_CATEGORIES = ETHOS_CATEGORIES;

/** @deprecated Renamed to {@link EthosCategorySchema}. */
export const ReputationCategorySchema = EthosCategorySchema;

/** @deprecated Renamed to {@link EthosCategory}. */
export type ReputationCategory = EthosCategory;

/** @deprecated Renamed to {@link ETHOS_TRANSACTION_STATUSES}. */
export const REPUTATION_TRANSACTION_STATUSES = ETHOS_TRANSACTION_STATUSES;

/** @deprecated Renamed to {@link EthosTransactionStatusSchema}. */
export const ReputationTransactionStatusSchema = EthosTransactionStatusSchema;

/** @deprecated Renamed to {@link EthosTransactionStatus}. */
export type ReputationTransactionStatus = EthosTransactionStatus;

/** @deprecated Renamed to {@link ETHOS_TARGET_ENTITY_TYPES}. */
export const REPUTATION_TARGET_ENTITY_TYPES = ETHOS_TARGET_ENTITY_TYPES;

/** @deprecated Renamed to {@link EthosTargetEntityTypeSchema}. */
export const ReputationTargetEntityTypeSchema = EthosTargetEntityTypeSchema;

/** @deprecated Renamed to {@link EthosTargetEntityType}. */
export type ReputationTargetEntityType = EthosTargetEntityType;

/** @deprecated Renamed to {@link ETHOS_INFLUENCE_CONTEXTS}. */
export const REPUTATION_INFLUENCE_CONTEXTS = ETHOS_INFLUENCE_CONTEXTS;

/** @deprecated Renamed to {@link EthosInfluenceContextSchema}. */
export const ReputationInfluenceContextSchema = EthosInfluenceContextSchema;

/** @deprecated Renamed to {@link EthosInfluenceContext}. */
export type ReputationInfluenceContext = EthosInfluenceContext;

/** @deprecated Renamed to {@link ETHOS_SEVERITY_TIERS}. */
export const REPUTATION_SEVERITY_TIERS = ETHOS_SEVERITY_TIERS;

/** @deprecated Renamed to {@link EthosSeverityTierSchema}. */
export const ReputationSeverityTierSchema = EthosSeverityTierSchema;

/** @deprecated Renamed to {@link EthosSeverityTier}. */
export type ReputationSeverityTier = EthosSeverityTier;

/** @deprecated Renamed to {@link ETHOS_CONTEXTS}. */
export const REPUTATION_CONTEXTS = ETHOS_CONTEXTS;

/** @deprecated Renamed to {@link EthosContextSchema}. */
export const ReputationContextSchema = EthosContextSchema;

/** @deprecated Renamed to {@link EthosContext}. */
export type ReputationContext = EthosContext;

/** @deprecated Renamed to {@link ETHOS_ATTESTATIONS}. */
export const REPUTATION_ATTESTATIONS = ETHOS_ATTESTATIONS;

/** @deprecated Renamed to {@link EthosAttestationSchema}. */
export const ReputationAttestationSchema = EthosAttestationSchema;

/** @deprecated Renamed to {@link EthosAttestation}. */
export type ReputationAttestation = EthosAttestation;

/** @deprecated Renamed to {@link ETHOS_RESTORATION_REASONS}. */
export const REPUTATION_RESTORATION_REASONS = ETHOS_RESTORATION_REASONS;

/** @deprecated Renamed to {@link EthosRestorationReasonSchema}. */
export const ReputationRestorationReasonSchema = EthosRestorationReasonSchema;

/** @deprecated Renamed to {@link EthosRestorationReason}. */
export type ReputationRestorationReason = EthosRestorationReason;

/** @deprecated Renamed to {@link ETHOS_PURPOSES}. */
export const REPUTATION_PURPOSES = ETHOS_PURPOSES;

/** @deprecated Renamed to {@link EthosPurposeSchema}. */
export const ReputationPurposeSchema = EthosPurposeSchema;

/** @deprecated Renamed to {@link EthosPurpose}. */
export type ReputationPurpose = EthosPurpose;

/** @deprecated Renamed to {@link ETHOS_PROHIBITED_PURPOSES}. */
export const REPUTATION_PROHIBITED_PURPOSES = ETHOS_PROHIBITED_PURPOSES;

/** @deprecated Renamed to {@link EthosProhibitedPurpose}. */
export type ReputationProhibitedPurpose = EthosProhibitedPurpose;

/** @deprecated Renamed to {@link ETHOS_REPORTERS}. */
export const REPUTATION_REPORTERS = ETHOS_REPORTERS;

/** @deprecated Renamed to {@link EthosReporterSchema}. */
export const ReputationReporterSchema = EthosReporterSchema;

/** @deprecated Renamed to {@link EthosReporter}. */
export type ReputationReporter = EthosReporter;

/** @deprecated Renamed to {@link ETHOS_EVIDENCE_KINDS}. */
export const REPUTATION_EVIDENCE_KINDS = ETHOS_EVIDENCE_KINDS;

/** @deprecated Renamed to {@link EthosEvidenceKindSchema}. */
export const ReputationEvidenceKindSchema = EthosEvidenceKindSchema;

/** @deprecated Renamed to {@link EthosEvidenceKind}. */
export type ReputationEvidenceKind = EthosEvidenceKind;

/** @deprecated Renamed to {@link EthosEvidenceSchema}. */
export const ReputationEvidenceSchema = EthosEvidenceSchema;

/** @deprecated Renamed to {@link EthosEvidence}. */
export type ReputationEvidence = EthosEvidence;

/** @deprecated Renamed to {@link EthosRuleLimitsSchema}. */
export const ReputationRuleLimitsSchema = EthosRuleLimitsSchema;

/** @deprecated Renamed to {@link EthosRuleLimits}. */
export type ReputationRuleLimits = EthosRuleLimits;

/** @deprecated Renamed to {@link EthosRuleSchema}. */
export const ReputationRuleSchema = EthosRuleSchema;

/** @deprecated Renamed to {@link EthosRule}. */
export type ReputationRule = EthosRule;

/** @deprecated Renamed to {@link EthosRulesResponseSchema}. */
export const ReputationRulesResponseSchema = EthosRulesResponseSchema;

/** @deprecated Renamed to {@link EthosRulesResponse}. */
export type ReputationRulesResponse = EthosRulesResponse;

/** @deprecated Renamed to {@link EthosTransactionSchema}. */
export const ReputationTransactionSchema = EthosTransactionSchema;

/** @deprecated Renamed to {@link EthosTransaction}. */
export type ReputationTransaction = EthosTransaction;

/** @deprecated Renamed to {@link EthosTransactionPageSchema}. */
export const ReputationTransactionPageSchema = EthosTransactionPageSchema;

/** @deprecated Renamed to {@link EthosTransactionPage}. */
export type ReputationTransactionPage = EthosTransactionPage;

/** @deprecated Renamed to {@link EthosBreakdownSchema}. */
export const ReputationBreakdownSchema = EthosBreakdownSchema;

/** @deprecated Renamed to {@link EthosBreakdown}. */
export type ReputationBreakdown = EthosBreakdown;

/** @deprecated Renamed to {@link EthosInfluenceSchema}. */
export const ReputationInfluenceSchema = EthosInfluenceSchema;

/** @deprecated Renamed to {@link EthosInfluence}. */
export type ReputationInfluence = EthosInfluence;

/** @deprecated Renamed to {@link EthosReliabilitySchema}. */
export const ReputationReliabilitySchema = EthosReliabilitySchema;

/** @deprecated Renamed to {@link EthosReliability}. */
export type ReputationReliability = EthosReliability;

/** @deprecated Renamed to {@link EthosBalanceSummarySchema}. */
export const ReputationBalanceSummarySchema = EthosBalanceSummarySchema;

/** @deprecated Renamed to {@link EthosSubjectReadSchema}. */
export const ReputationSubjectReadSchema = EthosSubjectReadSchema;

/** @deprecated Renamed to {@link EthosSubjectRead}. */
export type ReputationSubjectRead = EthosSubjectRead;

/** @deprecated Renamed to {@link EthosBalanceSummary}. */
export type ReputationBalanceSummary = EthosBalanceSummary;

/** @deprecated Renamed to {@link EthosBalanceSchema}. */
export const ReputationBalanceSchema = EthosBalanceSchema;

/** @deprecated Renamed to {@link EthosBalance}. */
export type ReputationBalance = EthosBalance;

/** @deprecated Renamed to {@link EthosConductEffectSchema}. */
export const ReputationConductEffectSchema = EthosConductEffectSchema;

/** @deprecated Renamed to {@link EthosConductEffect}. */
export type ReputationConductEffect = EthosConductEffect;

/** @deprecated Renamed to {@link EthosConductSchema}. */
export const ReputationConductSchema = EthosConductSchema;

/** @deprecated Renamed to {@link EthosConduct}. */
export type ReputationConduct = EthosConduct;

/** @deprecated Renamed to {@link EthosInfluenceResultSchema}. */
export const ReputationInfluenceResultSchema = EthosInfluenceResultSchema;

/** @deprecated Renamed to {@link EthosInfluenceResult}. */
export type ReputationInfluenceResult = EthosInfluenceResult;

/** @deprecated Renamed to {@link EthosAwardSchema}. */
export const ReputationAwardSchema = EthosAwardSchema;

/** @deprecated Renamed to {@link EthosAward}. */
export type ReputationAward = EthosAward;

/** @deprecated Renamed to {@link EthosAwardResultSchema}. */
export const ReputationAwardResultSchema = EthosAwardResultSchema;

/** @deprecated Renamed to {@link EthosAwardResult}. */
export type ReputationAwardResult = EthosAwardResult;

/** @deprecated Renamed to {@link ETHOS_PAGE_LIMITS}. */
export const REPUTATION_PAGE_LIMITS = ETHOS_PAGE_LIMITS;

/** @deprecated Renamed to {@link EthosRestorationSchema}. */
export const ReputationRestorationSchema = EthosRestorationSchema;

/** @deprecated Renamed to {@link EthosRestoration}. */
export type ReputationRestoration = EthosRestoration;

/** @deprecated Renamed to {@link EthosConsentGrantSchema}. */
export const ReputationConsentGrantSchema = EthosConsentGrantSchema;

/** @deprecated Renamed to {@link EthosConsentGrant}. */
export type ReputationConsentGrant = EthosConsentGrant;

/** @deprecated Renamed to {@link EthosConsentSchema}. */
export const ReputationConsentSchema = EthosConsentSchema;

/** @deprecated Renamed to {@link EthosConsent}. */
export type ReputationConsent = EthosConsent;

/** @deprecated Renamed to {@link EthosTermsSchema}. */
export const ReputationTermsSchema = EthosTermsSchema;

/** @deprecated Renamed to {@link EthosTerms}. */
export type ReputationTerms = EthosTerms;

/** @deprecated Renamed to {@link ETHOS_REGION_NOT_ELIGIBLE}. */
export const REPUTATION_REGION_NOT_ELIGIBLE = ETHOS_REGION_NOT_ELIGIBLE;

/** @deprecated Renamed to {@link EthosIdentitySignalsSchema}. */
export const ReputationIdentitySignalsSchema = EthosIdentitySignalsSchema;

/** @deprecated Renamed to {@link EthosIdentitySignals}. */
export type ReputationIdentitySignals = EthosIdentitySignals;

/** @deprecated Renamed to {@link EthosVouchSchema}. */
export const ReputationVouchSchema = EthosVouchSchema;

/** @deprecated Renamed to {@link EthosVouch}. */
export type ReputationVouch = EthosVouch;
