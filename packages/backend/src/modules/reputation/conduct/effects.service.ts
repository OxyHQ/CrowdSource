import type {
  ConductEffectType,
  ReputationConduct,
  Severity,
  TaxonomyCode,
} from '@crowdsource.you/contracts';
import { REPUTATION_ELIGIBLE_FINDING_SCOPES, TaxonomyCodeSchema } from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../../db/postgres/database';
import {
  effectsOfPerson,
  insertConductEffect,
  insertSessionBinding,
  priorStrikeIncidents,
} from '../../../db/postgres/repositories/reputationConduct';
import { applicationExists } from '../../../db/postgres/repositories/reputationTrust';
import type { PgTransactionHandle } from '../../../db/postgres/withTenant';
import type { ReputationConductEffectRow } from '../../../db/postgres/schema/reputation';
import { withTransaction } from '../../../db/transaction';
import { ApiError } from '../../../http/apiError';
import { newPublicId } from '../../../utils/identifiers';
import type { CatalogRule } from '../catalog/catalogSchema';
import { requireRegionEligible, requireRegionEligibleForWrite } from '../region';
import {
  CONDUCT_POLICY,
  conductFamilyOf,
  riskOf,
  severityRank,
  type ConductFamily,
} from './policy';
import { deriveConduct, strikeIsActive } from './standing';

/**
 * The consequence engine (moved from Oxy Trust's `moderationReputation.service`).
 *
 * There is no event and no emitter any more: the decision is this service's own, so
 * the consequence is written in the SAME transaction as the deduction it belongs to.
 * The figures it owns are risk, expiry and standing. Points stay the catalog's.
 */

/** One finding of a stored decision, as far as the conduct axis reads it. */
export interface DecisionFindingFacts {
  readonly code: string;
  readonly severity?: string;
  readonly scope?: string;
  readonly attribution?: string;
}

/** The decision a deduction rests on, as `requireDecisionAbout` verified it. */
export interface DecisionFacts {
  readonly decisionId: string;
  readonly caseId: string;
  readonly incidentId: string;
  readonly revision: number;
  readonly findings: readonly DecisionFindingFacts[];
}

export function effectTypeOf(rule: CatalogRule): ConductEffectType {
  if (rule.basis === 'jury_service') return 'review_abuse_penalty';
  return rule.subjectRole === 'reporter' ? 'report_abuse_penalty' : 'conduct_penalty';
}

interface Primary {
  readonly severity: Severity;
  readonly family: ConductFamily;
  /** How many findings the policy recognised. */
  readonly count: number;
}

const NETWORK_SCOPES: ReadonlySet<string> = new Set(REPUTATION_ELIGIBLE_FINDING_SCOPES);

/**
 * The finding that sets the risk: the most severe one about this role that reaches
 * beyond the application and that the policy names. Ties keep the decision's order.
 * `null` where nothing qualifies: a local restriction never becomes a global one.
 */
export function primaryFinding(
  findings: readonly DecisionFindingFacts[],
  role: 'author' | 'reporter',
): Primary | null {
  const recognised: { severity: Severity; family: ConductFamily }[] = [];
  for (const finding of findings) {
    if (finding.attribution !== role || !NETWORK_SCOPES.has(finding.scope ?? '')) continue;
    const code = TaxonomyCodeSchema.safeParse(finding.code);
    const family = code.success ? conductFamilyOf(code.data as TaxonomyCode) : null;
    const rule = CONDUCT_POLICY.severityRisk.find((entry) => entry.severity === finding.severity);
    if (family && rule) recognised.push({ severity: rule.severity, family });
  }
  const [first, ...rest] = recognised;
  if (!first) return null;
  const worst = rest.reduce(
    (current, next) =>
      severityRank(next.severity) > severityRank(current.severity) ? next : current,
    first,
  );
  return { ...worst, count: recognised.length };
}

/**
 * Write the consequence beside its ledger row. A second one for the same incident,
 * person, axis and revision fails on the unique index, and the caller answers 409.
 */
export async function recordConductEffect(
  tx: PgTransactionHandle,
  deduction: {
    readonly rule: CatalogRule;
    readonly decision: DecisionFacts;
    readonly userId: string;
    readonly applicationId: string;
    readonly transactionId: string;
    readonly points: number;
  },
  now: Date,
): Promise<void> {
  const { rule, decision, userId } = deduction;
  const primary = primaryFinding(decision.findings, rule.subjectRole ?? 'author');

  let strike: {
    activeRisk: number;
    severity: Severity;
    family: ConductFamily;
    repetitionMultiplier: number;
    multiFindingMultiplier: number;
    riskExpiresAt: Date | null;
  } | null = null;
  if (primary) {
    const priors = await priorStrikeIncidents(
      tx,
      userId,
      primary.family,
      decision.incidentId,
      new Date(now.getTime() - CONDUCT_POLICY.repetitionWindowDays * 86_400_000),
    );
    const ladder = CONDUCT_POLICY.repetitionMultipliers;
    const repetitionMultiplier = ladder[Math.min(priors.length, ladder.length - 1)] as number;
    const multiFindingMultiplier = Math.min(
      1 + CONDUCT_POLICY.multiFindingSecondaryShare * (primary.count - 1),
      CONDUCT_POLICY.multiFindingCap,
    );
    const { riskPoints, riskExpiryDays } = riskOf(primary.severity);
    strike = {
      activeRisk: Math.round(riskPoints * repetitionMultiplier * multiFindingMultiplier),
      severity: primary.severity,
      family: primary.family,
      repetitionMultiplier,
      multiFindingMultiplier,
      riskExpiresAt:
        riskExpiryDays === null ? null : new Date(now.getTime() + riskExpiryDays * 86_400_000),
    };
  }

  await insertConductEffect(tx, {
    id: newPublicId('reputationConductEffect'),
    incidentId: decision.incidentId,
    caseId: decision.caseId,
    decisionId: decision.decisionId,
    decisionRevision: decision.revision,
    userId,
    applicationId: deduction.applicationId,
    effectType: effectTypeOf(rule),
    points: deduction.points,
    policyVersion: CONDUCT_POLICY.version,
    transactionId: deduction.transactionId,
    appliedAt: now,
    ...(strike ? { ...strike, strikeStatus: 'active' as const } : {}),
  });
}

/**
 * The person's own session proves they use an application. Only somebody holding
 * their token can make this call, which is what makes it a proof of presence.
 */
export async function registerSessionBinding(
  userId: string,
  applicationId: string,
  now: Date = new Date(),
): Promise<void> {
  const db = getPostgresDatabase();
  if (!(await applicationExists(db, applicationId))) {
    throw new ApiError('not_found', 'No such application.');
  }
  await withTransaction(async (tx) => {
    await requireRegionEligibleForWrite(tx, userId);
    await insertSessionBinding(tx, {
      id: newPublicId('reputationBinding'),
      applicationId,
      userId,
      verifiedAt: now,
    });
  });
}

function toWireEffect(row: ReputationConductEffectRow, now: Date) {
  const lapsed = row.strikeStatus === 'active' && !strikeIsActive(row, now);
  return {
    id: row.id,
    type: row.effectType,
    status: row.status,
    points: row.points,
    activeRisk: row.activeRisk,
    strike: lapsed ? 'expired' : row.strikeStatus,
    expiresAt: row.riskExpiresAt?.toISOString() ?? null,
    policyVersion: row.policyVersion,
    decisionId: row.decisionId,
    appliedAt: row.appliedAt.toISOString(),
  };
}

/** The person's own conduct view: the standing and what explains it. */
export async function conductOf(
  userId: string,
  limit: number,
  now: Date = new Date(),
): Promise<ReputationConduct> {
  const db = getPostgresDatabase();
  await requireRegionEligible(db, userId);
  const rows = await effectsOfPerson(db, userId);
  const snapshot = deriveConduct(rows, now);
  return {
    standing: snapshot.standing,
    activeRisk: snapshot.activeRisk,
    activeStrikes: snapshot.activeStrikes,
    nextExpiryAt: snapshot.nextExpiryAt?.toISOString() ?? null,
    effects: rows.slice(0, limit).map((row) => toWireEffect(row, now)),
  } as ReputationConduct;
}
