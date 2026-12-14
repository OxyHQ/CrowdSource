import { describe, expect, it } from 'bun:test';

import * as contracts from '../index.js';
import type { ReputationAward, ReputationBalance, ReputationTransaction } from '../index.js';
import type { EthosAward, EthosBalance, EthosTransaction } from '../index.js';

/**
 * The names a consumer of the release before the Ethos rename imports. Written out
 * rather than derived from the module, so that deleting an alias fails here by name.
 */
const RENAMED_VALUES = [
  'REPUTATION_ATTESTATIONS',
  'REPUTATION_CATEGORIES',
  'REPUTATION_CONTEXTS',
  'REPUTATION_ELIGIBLE_FINDING_SCOPES',
  'REPUTATION_EVENT_DECISION_STATUSES',
  'REPUTATION_EVIDENCE_KINDS',
  'REPUTATION_INFLUENCE_CONTEXTS',
  'REPUTATION_PAGE_LIMITS',
  'REPUTATION_PROHIBITED_PURPOSES',
  'REPUTATION_PURPOSES',
  'REPUTATION_REGION_NOT_ELIGIBLE',
  'REPUTATION_REPORTERS',
  'REPUTATION_RESTORATION_REASONS',
  'REPUTATION_SEVERITY_TIERS',
  'REPUTATION_TARGET_ENTITY_TYPES',
  'REPUTATION_TRANSACTION_STATUSES',
  'ReputationAttestationSchema',
  'ReputationAwardResultSchema',
  'ReputationAwardSchema',
  'ReputationBalanceSchema',
  'ReputationBalanceSummarySchema',
  'ReputationBreakdownSchema',
  'ReputationCategorySchema',
  'ReputationConductEffectSchema',
  'ReputationConductSchema',
  'ReputationConsentGrantSchema',
  'ReputationConsentSchema',
  'ReputationContextSchema',
  'ReputationEligibleFindingScopeSchema',
  'ReputationEventDecisionStatusSchema',
  'ReputationEventFindingSchema',
  'ReputationEventSchema',
  'ReputationEventSubjectSchema',
  'ReputationEvidenceKindSchema',
  'ReputationEvidenceSchema',
  'ReputationIdentitySignalsSchema',
  'ReputationInfluenceContextSchema',
  'ReputationInfluenceResultSchema',
  'ReputationInfluenceSchema',
  'ReputationPointsSchema',
  'ReputationPolicyVersionsSchema',
  'ReputationPurposeSchema',
  'ReputationReliabilitySchema',
  'ReputationReporterSchema',
  'ReputationRestorationReasonSchema',
  'ReputationRestorationSchema',
  'ReputationRuleLimitsSchema',
  'ReputationRuleSchema',
  'ReputationRulesResponseSchema',
  'ReputationSeverityTierSchema',
  'ReputationSubjectReadSchema',
  'ReputationTargetEntityTypeSchema',
  'ReputationTermsSchema',
  'ReputationTransactionPageSchema',
  'ReputationTransactionSchema',
  'ReputationTransactionStatusSchema',
  'ReputationVouchSchema',
] as const;

const exported: Readonly<Record<string, unknown>> = contracts;

describe('the pre-rename names', () => {
  it.each(RENAMED_VALUES)('%s is the same object as its Ethos successor', (name) => {
    const successor = name.replace('REPUTATION', 'ETHOS').replace('Reputation', 'Ethos');
    expect(exported[successor]).toBeDefined();
    expect(exported[name]).toBe(exported[successor]);
  });

  it('keeps the old JSON Schema name for the event, as the same schema', () => {
    expect(contracts.crowdSourceJsonSchema('reputation-event')).toEqual(
      contracts.crowdSourceJsonSchema('ethos-event'),
    );
  });

  it('keeps the old type names assignable both ways', () => {
    // Checked by the test typecheck: a dropped or diverged alias does not compile.
    type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
    const award: Same<ReputationAward, EthosAward> = true;
    const balance: Same<ReputationBalance, EthosBalance> = true;
    const transaction: Same<ReputationTransaction, EthosTransaction> = true;
    expect([award, balance, transaction]).toEqual([true, true, true]);
  });
});
