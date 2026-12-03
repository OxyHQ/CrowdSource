import { findCaseById } from '../../db/postgres/repositories/scoped/cases';
import { findDecisionById } from '../../db/postgres/repositories/scoped/decisions';
import { listEnvelopesForCase } from '../../db/postgres/repositories/scoped/reports';
import { getPostgresDatabase } from '../../db/postgres/database';
import { withTenant } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { ApiError } from '../../http/apiError';
import type { DecisionFacts } from './conduct/effects.service';
import { DEDUCTION_JURY } from './constants';

/**
 * The human decision behind a change of points.
 *
 * Nobody loses points because a report said so, and nobody loses them because an
 * application said so: a deduction needs a jury decision, and "a jury" is not a
 * word taken on trust. Everything is read from the CALLER'S OWN records (row
 * security scopes the reads, so another tenant's decision does not exist for this
 * caller), and all of it has to hold:
 *
 *  - The decision is FINAL, from at least five jurors with at least three of every
 *    five agreeing (60%, deliberately not a bare majority).
 *  - It is the decision OF THE CASE the caller names. The report binds both.
 *  - That case names THIS person: an `oxy_user` binding, with its proof, for the
 *    principal in the role the rule is about (the author of the material, or the
 *    person who reported it).
 *  - The jury found what the rule is about: `violation` for a deduction, a finding
 *    attributed to that role, and, where the rule says so, one of its codes (a
 *    report costs points only on a finding of report abuse).
 *
 * The subject is therefore read from the case and not from the caller: an
 * application cannot take a decision about one person and point it at another.
 */

export interface DecisionRequirement {
  readonly decisionId: string;
  readonly caseId: string;
  readonly userId: string;
  readonly deduction: boolean;
  readonly role: 'author' | 'reporter';
  readonly findingCodes?: readonly string[];
}

/** Whether a panel meets the rule: at least five jurors and at least three of every five agreeing. */
export function meetsJuryRule(jurySize: number, winningVotes: number): boolean {
  return (
    jurySize >= DEDUCTION_JURY.minJurors &&
    winningVotes * DEDUCTION_JURY.agreementDenominator >=
      jurySize * DEDUCTION_JURY.agreementNumerator
  );
}

/** Outcomes that are a jury reaching an answer. Everything else reached none. */
const DECISIVE_OUTCOMES: ReadonlySet<string> = new Set(['violation', 'no_violation']);

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/**
 * The people a case names in `role`, from its snapshot and the reports on it. A
 * binding counts only as `oxy_user` with its proof naming the account: an
 * application's own opaque principal id is not an Oxy account.
 */
export function personsInRole(
  snapshot: unknown,
  envelopes: readonly unknown[],
  role: 'author' | 'reporter',
): string[] {
  const contentRefs = new Set(
    list(isRecord(snapshot) ? snapshot.principals : undefined).map((p) => p.principalRef),
  );
  const people = new Set<string>();
  for (const envelope of envelopes) {
    if (!isRecord(envelope)) continue;
    const reporters = new Set(list(envelope.allegations).map((a) => a.reporterPrincipalRef));
    for (const binding of list(envelope.principalBindings)) {
      if (
        binding.type === 'oxy_user' &&
        typeof binding.bindingProofId === 'string' &&
        (role === 'author'
          ? contentRefs.has(binding.principalRef)
          : reporters.has(binding.principalRef))
      ) {
        people.add(binding.bindingProofId);
      }
    }
  }
  return [...people];
}

/** Whether the case names `userId` in `role`. */
export function caseNamesPerson(
  snapshot: unknown,
  envelopes: readonly unknown[],
  userId: string,
  role: 'author' | 'reporter',
): boolean {
  return personsInRole(snapshot, envelopes, role).includes(userId);
}

const refuse = (message: string, details?: Record<string, string | number>): never => {
  throw new ApiError('unprocessable_envelope', message, details);
};

/** When the reported action happened: the subject's own date, or the first report of it. */
function actionTime(snapshot: unknown, firstReportedAt: Date): Date {
  const subject = list(isRecord(snapshot) ? snapshot.resources : undefined).find(
    (resource) => resource.role === 'subject',
  );
  const created = typeof subject?.createdAt === 'string' ? Date.parse(subject.createdAt) : NaN;
  // Never later than the first report: nothing can be reported before it happened.
  return Number.isNaN(created) || created > firstReportedAt.getTime()
    ? firstReportedAt
    : new Date(created);
}

export async function requireDecisionAbout(
  tenant: TenantContext,
  requirement: DecisionRequirement,
): Promise<DecisionFacts & { readonly occurredAt: Date }> {
  const found = await withTenant(getPostgresDatabase(), tenant, async (tx) => {
    const decision = await findDecisionById(tx, requirement.decisionId);
    if (!decision || decision.caseId !== requirement.caseId)
      return { decision, theCase: null, envelopes: [] };
    return {
      decision,
      theCase: await findCaseById(tx, requirement.caseId),
      envelopes: await listEnvelopesForCase(tx, requirement.caseId),
    };
  });
  const { decision, theCase, envelopes } = found;

  if (!decision) {
    throw new ApiError('invalid_request', 'The decisionId names no decision of this application.');
  }
  if (decision.caseId !== requirement.caseId) {
    refuse('The decision is not about this case.');
  }
  if (decision.status !== 'final') {
    throw new ApiError('conflict', 'Only a final decision can change anyone’s points.', {
      status: decision.status,
    });
  }
  if (!meetsJuryRule(decision.jurySize, decision.juryWinningVotes)) {
    refuse(
      'A decision needs at least five jurors with three of every five agreeing to change anyone’s points.',
      { jurySize: decision.jurySize, winningVotes: decision.juryWinningVotes },
    );
  }
  const decisive = requirement.deduction
    ? decision.outcome === 'violation'
    : DECISIVE_OUTCOMES.has(decision.outcome);
  if (!decisive) {
    refuse('The decision’s outcome does not support this change.', { outcome: decision.outcome });
  }
  if (!theCase) return refuse('The decision is not about this case.');
  if (!caseNamesPerson(theCase.contentSnapshot, envelopes, requirement.userId, requirement.role)) {
    refuse('The case does not name this person in the role this rule is about.', {
      role: requirement.role,
    });
  }

  const findings = list(decision.findings);
  if (requirement.findingCodes) {
    const matches = findings.some(
      (f) =>
        requirement.findingCodes?.includes(String(f.code)) && f.attribution === requirement.role,
    );
    if (!matches) refuse('The jury did not confirm the finding this rule needs.');
  } else if (requirement.role === 'author' && requirement.deduction) {
    if (!findings.some((f) => f.attribution === 'author')) {
      refuse('The jury confirmed nothing attributed to the author.');
    }
  }
  return {
    decisionId: requirement.decisionId,
    caseId: requirement.caseId,
    incidentId: theCase.incidentId ?? requirement.caseId,
    revision: decision.revision,
    findings: findings as unknown as DecisionFacts['findings'],
    occurredAt: actionTime(theCase.contentSnapshot, theCase.firstReportedAt),
  };
}
