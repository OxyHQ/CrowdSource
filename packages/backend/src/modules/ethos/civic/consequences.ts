import { getPostgresDatabase } from '../../../db/postgres/database';
import { readEthosSettings } from '../../../db/postgres/repositories/ethosSettings';
import {
  cascadeLossSince,
  liveCascadeRowsOfCase,
  slashVouches,
} from '../../../db/postgres/repositories/ethosCivic';
import { findSubject, insertTransaction, lockKeys } from '../../../db/postgres/repositories/ethos';
import { findReviewerProfilesByIds } from '../../../db/postgres/repositories/reviewers';
import { findCaseById } from '../../../db/postgres/repositories/scoped/cases';
import { findDecisionById } from '../../../db/postgres/repositories/scoped/decisions';
import { listEnvelopesForCase } from '../../../db/postgres/repositories/scoped/reports';
import { withTenant } from '../../../db/postgres/withTenant';
import type { TenantContext } from '../../../db/tenantScope';
import { withTransaction } from '../../../db/transaction';
import { newPublicId } from '../../../utils/identifiers';
import {
  applicationTrustFor,
  mayProduceGlobalEthosEffects,
} from '../../trust/applicationTrust.service';
import { findRule } from '../catalog';
import type { CatalogFile, CatalogRule } from '../catalog/catalogSchema';
import { monthsAfter } from '../../../domain/calendar';
import { APPEAL_WINDOW_MONTHS } from '../constants';
import { meetsJuryRule, personsInRole } from '../decisionAuthority';
import { fromCenti, toCenti } from '../points';
import { eligiblePeople } from '../region';
import { awardEthos, catalogInForce, recalculateBalance, reverseWithin } from '../ethos.service';
import { isIdentitySource, isPersonhoodAudit } from './source';
import { planVouchCascade } from './vouchCascade';

/**
 * What a decided civic case does to Ethos (moved from Oxy Trust's civic jury,
 * which this service's own jury replaces).
 *
 *  - Jurors who voted with the outcome are rewarded.
 *  - A personhood audit that finds the profile is not a real person runs the vouch
 *    cascade. A later revision that finds it IS real gives every point back.
 *
 * The subject's own award or protection is the identity service's to report, over
 * the ordinary award route, citing the decision. Everything here is idempotent by
 * decision, so the outbox may deliver it any number of times. Nobody in a closed
 * region is rewarded, penalised or restored; the others on the same case still are.
 */

const DAY_MS = 86_400_000;
const FAKE_PROFILE_CODE = 'integrity.impersonation';
const CASCADE_REASON =
  'A person you vouched for, directly or through others, was found by a jury not to be a real person. ' +
  'Your loss is capped at the stake you put up. You can appeal for at least six months.';

/** The one rule of this name the catalog in force has: the generic one, or the one it replaced. */
function ruleOf(catalog: CatalogFile, ...ids: readonly string[]): CatalogRule {
  const rule = ids.map((id) => findRule(catalog, id)).find((found) => found !== undefined);
  /* v8 ignore next -- both catalogs carry one of the two names. */
  if (!rule) throw new Error(`No catalog rule among ${ids.join(', ')}.`);
  return rule;
}

type Decision = NonNullable<Awaited<ReturnType<typeof findDecisionById>>>;

function findsFakeProfile(decision: Decision): boolean {
  const findings = Array.isArray(decision.findings)
    ? (decision.findings as { code?: string; attribution?: string }[])
    : [];
  return (
    decision.outcome === 'violation' &&
    meetsJuryRule(decision.jurySize, decision.juryWinningVotes) &&
    findings.some((f) => f.code === FAKE_PROFILE_CODE && f.attribution === 'author')
  );
}

async function cascade(
  tenant: TenantContext,
  decision: Decision,
  subjectUserId: string,
  catalog: CatalogFile,
  now: Date,
): Promise<void> {
  const rule = ruleOf(catalog, 'vouch_proven_fake', 'vouch_cascade_slashed');
  const cap = rule.limits?.deductionCap ?? { points: 50, windowDays: 30 };

  await withTransaction(async (tx) => {
    const plan = await planVouchCascade(tx, subjectUserId, decision.publishedAt);
    await lockKeys(
      tx,
      plan.penalties.map((penalty) => `conduct:${penalty.userId}`),
    );
    for (const penalty of plan.penalties) {
      if ((await findSubject(tx, penalty.userId))?.noDeductions) continue;
      const lost = await cascadeLossSince(
        tx,
        penalty.userId,
        new Date(now.getTime() - cap.windowDays * DAY_MS),
      );
      const room = toCenti(cap.points) - toCenti(lost);
      const points = fromCenti(Math.max(0, Math.min(toCenti(penalty.points), room, toCenti(50))));
      if (points === 0) continue;
      const inserted = await insertTransaction(tx, {
        id: newPublicId('ethosTransaction'),
        userId: penalty.userId,
        points: -points,
        ruleId: rule.ruleId,
        rulesVersion: catalog.version,
        category: rule.category,
        applicationId: tenant.applicationId,
        sourceEventId: `cascade.${decision.decisionId}.${penalty.userId}`,
        sourceActionType: 'vouch_cascade',
        status: 'active',
        reason: CASCADE_REASON,
        decisionId: decision.decisionId,
        caseId: decision.caseId,
        causedBy: decision.decisionId,
        depth: penalty.depth,
        evidenceKind: 'jury_decision',
        evidenceReference: decision.decisionId,
        sourceGroupId: tenant.organizationId,
        sourceContext: rule.context ?? null,
        appealableUntil: monthsAfter(now, APPEAL_WINDOW_MONTHS),
        createdAt: now,
        updatedAt: now,
      });
      if (inserted) await recalculateBalance(tx, penalty.userId, now);
    }
    await slashVouches(tx, plan.vouchIds, now);
  });
}

async function rewardJurors(
  tenant: TenantContext,
  decision: Decision,
  catalog: CatalogFile,
  now: Date,
): Promise<void> {
  const rule = ruleOf(catalog, 'juror_vote_accurate', 'validation_correct');
  const jurors = await findReviewerProfilesByIds(getPostgresDatabase(), [
    ...decision.agreeingReviewerIds,
  ]);
  const eligible = await eligiblePeople(
    getPostgresDatabase(),
    jurors.map((juror) => juror.oxyUserId),
  );
  for (const juror of jurors.filter((candidate) => eligible.has(candidate.oxyUserId))) {
    await awardEthos(
      { tenant, credentialId: 'internal:civic', authority: 'first_party' },
      {
        userId: juror.oxyUserId,
        ruleId: rule.ruleId,
        sourceEventId: `civic.juror.${decision.decisionId}.${juror.oxyUserId}`,
        evidence: { kind: 'signed_event', reference: decision.decisionId },
      },
      now,
    );
  }
}

export async function applyCivicDecision(
  tenant: TenantContext,
  decisionId: string,
  now: Date = new Date(),
): Promise<void> {
  const settings = await readEthosSettings(getPostgresDatabase());
  if (!settings.ledgerEnabled || !(await isIdentitySource(tenant.applicationId))) return;
  if (!mayProduceGlobalEthosEffects(await applicationTrustFor(tenant))) return;

  const found = await withTenant(getPostgresDatabase(), tenant, async (tx) => {
    const decision = await findDecisionById(tx, decisionId);
    if (!decision) return null;
    return {
      decision,
      theCase: await findCaseById(tx, decision.caseId),
      envelopes: await listEnvelopesForCase(tx, decision.caseId),
    };
  });
  // A superseded revision has a later event of its own.
  if (!found?.theCase || found.decision.status !== 'final') return;
  const { decision, theCase, envelopes } = found;
  const catalog = catalogInForce(settings, now);

  await rewardJurors(tenant, decision, catalog, now);

  if (!(await isPersonhoodAudit(tenant.applicationId, theCase.subjectType))) return;
  const standing = await liveCascadeRowsOfCase(getPostgresDatabase(), decision.caseId);
  if (findsFakeProfile(decision)) {
    // One cascade per case: an appeal that upholds it must not charge twice.
    if (standing.length > 0) return;
    const authors = personsInRole(theCase.contentSnapshot, envelopes, 'author');
    for (const subject of await eligiblePeople(getPostgresDatabase(), authors)) {
      await cascade(tenant, decision, subject, catalog, now);
    }
  } else if (decision.outcome === 'no_violation' && standing.length > 0) {
    // `inconclusive` is not `no_violation`: only a jury saying the person is real
    // gives the points back.
    await withTransaction(async (tx) => {
      const eligible = await eligiblePeople(
        tx,
        standing.map((row) => row.userId),
      );
      for (const row of standing.filter((candidate) => eligible.has(candidate.userId))) {
        await reverseWithin(
          tx,
          row.id,
          {
            reviewedByUserId: null,
            reason:
              decision.jurySize === 0
                ? 'The decision was appealed after its record was deleted and could not be reviewed, so the points were returned.'
                : 'A later jury found the person is real, so the points were returned.',
            basis: 'decision',
            decisionId,
          },
          now,
        );
      }
    });
  }
}
