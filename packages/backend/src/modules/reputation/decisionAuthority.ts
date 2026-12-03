import { findDecisionById } from '../../db/postgres/repositories/scoped/decisions';
import { getPostgresDatabase } from '../../db/postgres/database';
import { withTenant } from '../../db/postgres/withTenant';
import type { TenantContext } from '../../db/tenantScope';
import { ApiError } from '../../http/apiError';
import { DEDUCTION_JURY } from './constants';

/**
 * The human decision behind a change of points.
 *
 * Nobody loses points because a report said so, and nobody loses them because an
 * application said so: a deduction needs a jury decision, and "a jury" is not a
 * word that can be taken on trust. The decision is read from the CALLER'S OWN
 * decisions (row security scopes the read, so another tenant's decision does not
 * exist for this caller) and has to be exactly what the rule says:
 *
 *  - FINAL. A provisional decision can still change; a superseded or corrected one
 *    has been replaced. Neither may move points.
 *  - A panel of at least five jurors, with at least three of every five agreeing.
 *    Three of five is 60%, deliberately not a bare majority.
 *  - For a deduction, the outcome is `violation`. `inconclusive` is its own
 *    outcome and never counts as one, and `no_violation` is the jury saying there
 *    was nothing to deduct for.
 *
 * What this does NOT establish, said so it is not read as more: that the decision
 * is ABOUT this person. A decision names its case, and the link from a case to an
 * Oxy account is the tenant's own statement. One decision can justify at most one
 * change to one person under one rule (a unique index), and the tenant is
 * contractually liable for what it reports; the stronger link needs the principal
 * binding the envelope carries, which is a later change.
 */

export interface JuryDecision {
  readonly decisionId: string;
  readonly outcome: string;
  readonly jurySize: number;
  readonly juryWinningVotes: number;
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

export async function requireJuryDecision(
  tenant: TenantContext,
  decisionId: string,
  { deduction }: { deduction: boolean },
): Promise<JuryDecision> {
  const decision = await withTenant(getPostgresDatabase(), tenant, (tx) =>
    findDecisionById(tx, decisionId),
  );
  if (!decision) {
    throw new ApiError('invalid_request', 'The decisionId names no decision of this application.');
  }
  if (decision.status !== 'final') {
    throw new ApiError('conflict', 'Only a final decision can change anyone’s points.', {
      status: decision.status,
    });
  }
  if (!meetsJuryRule(decision.jurySize, decision.juryWinningVotes)) {
    throw new ApiError(
      'unprocessable_envelope',
      'A decision needs at least five jurors with three of every five agreeing to change anyone’s points.',
      { jurySize: decision.jurySize, winningVotes: decision.juryWinningVotes },
    );
  }
  const outcomeFits = deduction
    ? decision.outcome === 'violation'
    : DECISIVE_OUTCOMES.has(decision.outcome);
  if (!outcomeFits) {
    throw new ApiError(
      'unprocessable_envelope',
      'The decision’s outcome does not support this change.',
      {
        outcome: decision.outcome,
      },
    );
  }
  return {
    decisionId: decision.decisionId,
    outcome: decision.outcome,
    jurySize: decision.jurySize,
    juryWinningVotes: decision.juryWinningVotes,
  };
}
