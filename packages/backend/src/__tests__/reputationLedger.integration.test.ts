import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { sql } from 'drizzle-orm';
import type { ReputationAward } from '@crowdsource.you/contracts';

import type { ApiErrorCode } from '../http/apiError';

const { getPostgresDatabase } = await import('../db/postgres/database');
const { createTenantContext } = await import('../db/tenantScope');
const { withTransaction } = await import('../db/transaction');
const { ApiError } = await import('../http/apiError');
const {
  awardReputation,
  eraseReputation,
  getBalance,
  listTransactions,
  restoreDeduction,
  reverseTransaction,
} = await import('../modules/reputation/reputation.service');
const { provisionTenant, startDatabase } = await import('./support/tenants');
const { BASELINE_CATALOG, findRule } = await import('../modules/reputation/catalog');
const { logger } = await import('../utils/logger');
const { boundCase, clearSettings, decisionFor, eventId, person, trust, applySettings } =
  await import('./support/reputation');
type Tenant = Awaited<ReturnType<typeof provisionTenant>>;

/**
 * The reputation ledger against real PostgreSQL under catalog v4: what the service
 * enforces and, separately, what the database refuses whatever the service does.
 *
 * Both halves are asserted on purpose. A rule only the service holds is one a second
 * code path forgets, and a rule only the database holds answers with a 500 where it
 * should answer with the reason.
 */

beforeAll(async () => {
  await startDatabase();
  await applySettings();
});
afterAll(clearSettings);

/** A tenant whose application is trusted, which is what lets it move anyone's points. */
async function trustedTenant(): Promise<Tenant> {
  const tenant = await provisionTenant();
  await trust(tenant);
  return tenant;
}

const reporterOf = (tenant: Tenant, authority: 'first_party' | 'application' = 'first_party') => ({
  tenant: createTenantContext(tenant.organizationId, tenant.applicationId),
  credentialId: `oxy:cred_${randomUUID()}`,
  authority,
});

const event = eventId;

function award(
  over: Partial<ReputationAward> & Pick<ReputationAward, 'userId' | 'ruleId'>,
): ReputationAward {
  return {
    sourceEventId: event(),
    evidence: { kind: 'signed_event', reference: `ev_${randomUUID().replace(/-/g, '')}` },
    ...over,
  };
}

/** A decided case that names `userId` as the author: the pair a deduction has to name. */
async function decided(
  tenant: Tenant,
  userId: string,
  over: Parameters<typeof decisionFor>[2] = {},
): Promise<{ caseId: string; decisionId: string }> {
  const caseId = await boundCase(tenant, userId);
  return { caseId, decisionId: await decisionFor(tenant, caseId, over) };
}

async function refusal(promise: Promise<unknown>): Promise<InstanceType<typeof ApiError>> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected the call to be refused, and it was not.');
}

describe('an award', () => {
  it('prices the row from the catalog and explains it', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { transaction, created } = await awardReputation(
      reporterOf(tenant),
      award({
        userId,
        ruleId: 'lease_signed',
        evidence: {
          kind: 'counterparty_attestation',
          reference: 'lease_1',
          digest: `sha256:${'a'.repeat(64)}`,
        },
      }),
    );

    expect(created).toBe(true);
    expect(transaction).toMatchObject({
      userId,
      points: 10,
      ruleId: 'lease_signed',
      rulesVersion: 4,
      category: 'trust',
      applicationId: tenant.applicationId,
      status: 'active',
      reason: 'Lease fully signed by landlord and tenant (Homiio)',
      evidenceKind: 'counterparty_attestation',
      evidenceReference: 'lease_1',
      appealableUntil: null,
      sourceWeight: 1,
      sourceWeightVersion: 0,
      dailyDecay: 1,
      perSourceDecay: 1,
      sourceGroupId: tenant.organizationId,
      origin: 'crowdsource',
      importBatch: null,
    });
    const balance = await getBalance(userId);
    expect(balance).toMatchObject({
      total: 10,
      positive: 10,
      negative: 0,
      breakdownTrust: 10,
      trustTier: 'new',
    });
  });

  it('answers a retry with the first row, and refuses the same key for a different award', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const first = award({ userId, ruleId: 'lease_signed' });
    const a = await awardReputation(reporterOf(tenant), first);
    const b = await awardReputation(reporterOf(tenant), first);
    expect(b.created).toBe(false);
    expect(b.transaction.id).toBe(a.transaction.id);
    expect((await getBalance(userId)).total).toBe(10);

    const other = await refusal(
      awardReputation(reporterOf(tenant), { ...first, userId: person() }),
    );
    expect(other.code).toBe('conflict');
    const differentRule = await refusal(
      awardReputation(reporterOf(tenant), { ...first, ruleId: 'lease_completed' }),
    );
    expect(differentRule.code).toBe('conflict');
  });

  it('is idempotent under a race: ten concurrent retries write one row', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const same = award({ userId, ruleId: 'lease_signed' });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => awardReputation(reporterOf(tenant), same)),
    );
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.transaction.id)).size).toBe(1);
    expect((await listTransactions(userId, 50, 0)).total).toBe(1);
    expect((await getBalance(userId)).total).toBe(10);
  });

  it('keeps two applications’ idempotency keys apart', async () => {
    const a = await trustedTenant();
    const b = await trustedTenant();
    const userId = person();
    const key = event();
    await awardReputation(
      reporterOf(a),
      award({ userId, ruleId: 'lease_signed', sourceEventId: key }),
    );
    const second = await awardReputation(
      reporterOf(b),
      award({ userId, ruleId: 'lease_signed', sourceEventId: key }),
    );
    expect(second.created).toBe(true);
    expect((await getBalance(userId)).total).toBe(20);
  });

  it('refuses an unknown rule rather than pricing it', async () => {
    const tenant = await trustedTenant();
    const error = await refusal(
      awardReputation(reporterOf(tenant), award({ userId: person(), ruleId: 'bought_plus' })),
    );
    expect(error.code).toBe('invalid_request');
  });

  it('refuses a first-party rule to an application that is not an Oxy service', async () => {
    const tenant = await trustedTenant();
    const error = await refusal(
      awardReputation(
        reporterOf(tenant, 'application'),
        award({ userId: person(), ruleId: 'lease_signed' }),
      ),
    );
    expect(error.code).toBe('forbidden');
  });

  it('refuses an application that has not been trusted, and writes nothing', async () => {
    const sandbox = await provisionTenant();
    const userId = person();
    const error = await refusal(
      awardReputation(reporterOf(sandbox), award({ userId, ruleId: 'lease_signed' })),
    );
    expect(error.code).toBe('forbidden');
    expect((await listTransactions(userId, 50, 0)).total).toBe(0);
  });

  it('records a self-claim at zero points, with the reason', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { transaction } = await awardReputation(
      reporterOf(tenant),
      award({ userId, actorId: userId, ruleId: 'endorsement_received' }),
    );
    expect(transaction.points).toBe(0);
    expect(transaction.reason).toContain('does not earn points');
    expect((await getBalance(userId)).total).toBe(0);
  });
});

describe('the limits the ledger enforces', () => {
  it('stops an endorsement from the same endorser a second time, however the key changes', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const endorser = person();
    const first = await awardReputation(
      reporterOf(tenant),
      award({ userId, actorId: endorser, ruleId: 'endorsement_received' }),
    );
    const second = await awardReputation(
      reporterOf(tenant),
      award({ userId, actorId: endorser, ruleId: 'endorsement_received' }),
    );
    expect(first.transaction.points).toBe(2);
    expect(second.transaction.points).toBe(0);
    expect(second.transaction.reason).toContain('already been credited');
    expect((await getBalance(userId)).total).toBe(2);
  });

  it('pays a person for at most ten distinct endorsers', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const paid: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const { transaction } = await awardReputation(
        reporterOf(tenant),
        award({ userId, actorId: person(), ruleId: 'endorsement_received' }),
      );
      paid.push(transaction.points);
    }
    expect(paid.filter((points) => points > 0)).toHaveLength(10);
    expect(paid.slice(10)).toEqual([0, 0]);
    expect((await getBalance(userId)).total).toBe(20);
  });

  it('holds the ten-endorser limit under concurrency, not only in sequence', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const results = await Promise.all(
      Array.from({ length: 16 }, () =>
        awardReputation(
          reporterOf(tenant),
          award({ userId, actorId: person(), ruleId: 'endorsement_received' }),
        ),
      ),
    );
    expect(results.filter((r) => r.transaction.points > 0)).toHaveLength(10);
    expect((await getBalance(userId)).total).toBe(20);
  });

  it('stops one endorser paying out past 300 people in a day', async () => {
    const tenant = await trustedTenant();
    const endorser = person();
    const db = getPostgresDatabase();
    // 300 paying rows the endorser caused in the last day, written directly: the
    // limit is a count over the ledger, and posting 300 awards says nothing more.
    await db.execute(sql`
      insert into reputation_transactions
        (id, user_id, points, rule_id, rules_version, category, application_id, source_event_id,
         reason, evidence_kind, evidence_reference, created_by_user_id, created_at)
      select 'rpx_' || md5(random()::text || g::text), 'user_' || md5(g::text || ${endorser}), 2,
             'endorsement_received', 4, 'social', ${tenant.applicationId}, 'seed_' || g || ${endorser},
             'seed', 'signed_event', 'seed', ${endorser}, now() - interval '1 hour'
      from generate_series(1, 300) g`);
    const userId = person();
    const { transaction } = await awardReputation(
      reporterOf(tenant),
      award({ userId, actorId: endorser, ruleId: 'endorsement_received' }),
    );
    expect(transaction.points).toBe(0);
    expect(transaction.reason).toContain('what one person can award');
  });

  it('earns a once-per-person rule once, however many reports race', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        awardReputation(reporterOf(tenant), award({ userId, ruleId: 'personhood_verified' })),
      ),
    );
    expect(new Set(results.map((r) => r.transaction.id)).size).toBe(1);
    const balance = await getBalance(userId);
    expect(balance.total).toBe(10);
    // The same award sets the verification fact that lifts the tier.
    expect(balance.trustTier).toBe('verified');
  });
});

describe('a human decision before any deduction', () => {
  it('refuses a deduction that names no decision, or a decision with no case', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { decisionId } = await decided(tenant, userId);
    for (const extra of [{}, { decisionId }]) {
      const error = await refusal(
        awardReputation(reporterOf(tenant), award({ userId, ruleId: 'lease_default', ...extra })),
      );
      expect(error.code).toBe('invalid_request');
      expect(error.message).toContain('caseId');
    }
  });

  it('refuses a decision on an automatic action', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const error = await refusal(
      awardReputation(
        reporterOf(tenant),
        award({ userId, ruleId: 'lease_signed', ...(await decided(tenant, userId)) }),
      ),
    );
    expect(error.code).toBe('invalid_request');
  });

  it('refuses a decision that does not exist for this application, including another tenant\u2019s', async () => {
    const tenant = await trustedTenant();
    const other = await trustedTenant();
    const userId = person();
    const theirs = await decided(other, userId);
    const caseId = await boundCase(tenant, userId);
    for (const decisionId of ['dec_does_not_exist', theirs.decisionId]) {
      const error = await refusal(
        awardReputation(
          reporterOf(tenant),
          award({ userId, ruleId: 'lease_default', caseId, decisionId }),
        ),
      );
      expect(error.code, decisionId).toBe('invalid_request');
    }
  });

  it('binds the decision to the case: a decision about another case is refused', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const first = await decided(tenant, userId);
    const otherCase = await boundCase(tenant, userId);
    const error = await refusal(
      awardReputation(
        reporterOf(tenant),
        award({ userId, ruleId: 'lease_default', decisionId: first.decisionId, caseId: otherCase }),
      ),
    );
    expect(error.code).toBe('unprocessable_envelope');
    expect(error.message).toContain('not about this case');
  });

  it('binds the decision to the person: nobody else can be charged with it', async () => {
    const tenant = await trustedTenant();
    const subject = person();
    const stranger = person();
    const pair = await decided(tenant, subject);
    const error = await refusal(
      awardReputation(
        reporterOf(tenant),
        award({ userId: stranger, ruleId: 'lease_default', ...pair }),
      ),
    );
    expect(error.code).toBe('unprocessable_envelope');
    expect(error.message).toContain('does not name this person');
    expect((await listTransactions(stranger, 50, 0)).total).toBe(0);
  });

  it('does not accept the reporter of the case as its author', async () => {
    const tenant = await trustedTenant();
    const reporter = person();
    const caseId = await boundCase(tenant, reporter, 'reporter');
    const decisionId = await decisionFor(tenant, caseId);
    const error = await refusal(
      awardReputation(
        reporterOf(tenant),
        award({ userId: reporter, ruleId: 'lease_default', caseId, decisionId }),
      ),
    );
    expect(error.message).toContain('does not name this person');
  });

  it.each([
    ['a provisional decision', { status: 'provisional' }, 'conflict'],
    ['a superseded decision', { status: 'superseded' }, 'conflict'],
    ['a panel of three', { jurySize: 3, juryWinningVotes: 3 }, 'unprocessable_envelope'],
    ['two of five agreeing', { jurySize: 5, juryWinningVotes: 2 }, 'unprocessable_envelope'],
    ['a bare majority of seven', { jurySize: 7, juryWinningVotes: 4 }, 'unprocessable_envelope'],
    ['an inconclusive outcome', { outcome: 'inconclusive' }, 'unprocessable_envelope'],
    ['a no-violation outcome', { outcome: 'no_violation' }, 'unprocessable_envelope'],
    ['no finding against the author', { findings: [] }, 'unprocessable_envelope'],
  ])('refuses %s', async (_name, over, code) => {
    const tenant = await trustedTenant();
    const userId = person();
    const error = await refusal(
      awardReputation(
        reporterOf(tenant),
        award({ userId, ruleId: 'lease_default', ...(await decided(tenant, userId, over)) }),
      ),
    );
    expect(error.code).toBe(code as ApiErrorCode);
    expect((await listTransactions(userId, 50, 0)).total).toBe(0);
  });

  it('writes the deduction with its decision and case, and an appeal window', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const pair = await decided(tenant, userId);
    const now = new Date('2026-12-03T10:00:00.000Z');
    const { transaction } = await awardReputation(
      reporterOf(tenant),
      award({ userId, ruleId: 'lease_default', ...pair }),
      now,
    );
    expect(transaction).toMatchObject({
      points: -12,
      ...pair,
      category: 'penalty',
      expiresAt: null,
    });
    expect(transaction.appealableUntil?.toISOString()).toBe('2027-01-02T10:00:00.000Z');
    expect(await getBalance(userId)).toMatchObject({
      total: -12,
      negative: -12,
      breakdownPenalties: 12,
      trustTier: 'restricted',
    });
  });

  it('lets one decision change one person under one rule once', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const pair = await decided(tenant, userId);
    await awardReputation(reporterOf(tenant), award({ userId, ruleId: 'lease_default', ...pair }));
    const error = await refusal(
      awardReputation(reporterOf(tenant), award({ userId, ruleId: 'lease_default', ...pair })),
    );
    expect(error.code).toBe('conflict');
    expect((await getBalance(userId)).total).toBe(-12);
  });

  it('needs a decision for a gain a jury produced, and accepts a no-violation one', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const missing = await refusal(
      awardReputation(reporterOf(tenant), award({ userId, ruleId: 'peer_validated' })),
    );
    expect(missing.code).toBe('invalid_request');
    const { transaction } = await awardReputation(
      reporterOf(tenant),
      award({
        userId,
        ruleId: 'peer_validated',
        ...(await decided(tenant, userId, { outcome: 'no_violation' })),
      }),
    );
    expect(transaction.points).toBe(8);
  });

  it('records no deduction against an account marked as protected from them', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await getPostgresDatabase().execute(
      sql`insert into reputation_subjects (user_id, no_deductions) values (${userId}, true)`,
    );
    const { transaction } = await awardReputation(
      reporterOf(tenant),
      award({ userId, ruleId: 'lease_default', ...(await decided(tenant, userId)) }),
    );
    expect(transaction.points).toBe(0);
    expect(transaction.reason).toContain('No deduction applies');
  });
});

describe('a reversal', () => {
  const deduct = async (tenant: Tenant, userId: string) => {
    const sourceEventId = event();
    const { transaction } = await awardReputation(
      reporterOf(tenant),
      award({ userId, sourceEventId, ruleId: 'lease_default', ...(await decided(tenant, userId)) }),
    );
    return { transaction, sourceEventId };
  };

  it('restores a deduction for the application that reported it, once', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { transaction, sourceEventId } = await deduct(tenant, userId);
    const reversal = await restoreDeduction(reporterOf(tenant), {
      sourceEventId,
      reason: 'obligation_settled',
    });
    expect(reversal).toMatchObject({
      points: 12,
      reversedTransactionId: transaction.id,
      reversalBasis: 'resolved',
      reason: 'The obligation was settled, so the points were returned.',
    });
    expect((await getBalance(userId)).total).toBe(0);

    const again = await restoreDeduction(reporterOf(tenant), {
      sourceEventId,
      reason: 'obligation_settled',
    });
    expect(again.id).toBe(reversal.id);
    expect((await listTransactions(userId, 50, 0)).total).toBe(2);
  });

  it('never restores another application\u2019s report, or a gain', async () => {
    const tenant = await trustedTenant();
    const other = await trustedTenant();
    const userId = person();
    const { sourceEventId } = await deduct(tenant, userId);
    expect(
      (
        await refusal(
          restoreDeduction(reporterOf(other), { sourceEventId, reason: 'reported_in_error' }),
        )
      ).code,
    ).toBe('not_found');
    const gain = event();
    await awardReputation(
      reporterOf(tenant),
      award({ userId, sourceEventId: gain, ruleId: 'lease_signed' }),
    );
    expect(
      (
        await refusal(
          restoreDeduction(reporterOf(tenant), {
            sourceEventId: gain,
            reason: 'reported_in_error',
          }),
        )
      ).code,
    ).toBe('invalid_request');
  });

  it('will not take points away without a decision, except as an integrity reversal', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { transaction } = await awardReputation(
      reporterOf(tenant),
      award({ userId, ruleId: 'lease_signed' }),
    );
    for (const basis of ['decision', 'resolved'] as const) {
      const error = await refusal(
        reverseTransaction(transaction.id, { reviewedByUserId: null, reason: 'No.', basis }),
      );
      expect(error.code, basis).toBe('invalid_request');
    }
    const fraud = await reverseTransaction(transaction.id, {
      reviewedByUserId: null,
      reason: 'Fabricated.',
      basis: 'tenant_fraud',
    });
    expect(fraud.reversal).toMatchObject({
      points: -10,
      reversalBasis: 'tenant_fraud',
      decisionId: null,
    });
  });

  it('never reverses a reversal, and an unknown id is a 404', async () => {
    const tenant = await trustedTenant();
    const { transaction } = await deduct(tenant, person());
    const review = { reviewedByUserId: null, reason: 'paid', basis: 'resolved' as const };
    const { reversal } = await reverseTransaction(transaction.id, review);
    expect((await refusal(reverseTransaction(reversal.id, review))).code).toBe('conflict');
    expect((await refusal(reverseTransaction('rpx_missing', review))).code).toBe('not_found');
  });

  it('clears the verification a reversal of personhood_verified undoes', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { transaction } = await awardReputation(
      reporterOf(tenant),
      award({ userId, ruleId: 'personhood_verified' }),
    );
    expect((await getBalance(userId)).trustTier).toBe('verified');
    await reverseTransaction(transaction.id, {
      reviewedByUserId: null,
      reason: 'Found to be a duplicate account.',
      basis: 'decision',
      decisionId: 'dec_duplicate_review',
    });
    expect(await getBalance(userId)).toMatchObject({ total: 0, trustTier: 'new' });
  });
});

describe('what the database refuses whatever the service does', () => {
  const db = () => getPostgresDatabase();
  const insert = (over: Record<string, unknown>) => {
    const row = {
      id: `rpx_${randomUUID().replace(/-/g, '')}`,
      user_id: person(),
      points: 1,
      rule_id: 'lease_signed',
      rules_version: 4,
      category: 'trust',
      reason: 'because',
      evidence_kind: 'signed_event',
      evidence_reference: 'ev',
      ...over,
    };
    const columns = Object.keys(row);
    return db().execute(
      sql`insert into reputation_transactions (${sql.raw(columns.join(', '))}) values (${sql.join(
        Object.values(row).map((value) => sql`${value}`),
        sql`, `,
      )})`,
    );
  };
  const constraintOf = async (promise: Promise<unknown>): Promise<string | undefined> => {
    try {
      await promise;
    } catch (error: unknown) {
      const cause = (error as { cause?: { constraint_name?: string } }).cause;
      return cause?.constraint_name ?? (error as { constraint_name?: string }).constraint_name;
    }
    return undefined;
  };

  it('refuses a deduction with no decision', async () => {
    expect(await constraintOf(insert({ points: -1, category: 'penalty' }))).toBe(
      'reputation_transactions_deduction_decision_check',
    );
    // With a decision it is accepted.
    await insert({ points: -1, category: 'penalty', decision_id: 'dec_x' });
  });

  it('lets only a collusion or fraud reversal take points without a decision', async () => {
    const original = `rpx_${randomUUID().replace(/-/g, '')}`;
    await insert({ id: original, points: 5 });
    expect(
      await constraintOf(
        insert({
          points: -5,
          category: 'penalty',
          reversed_transaction_id: original,
          reversal_basis: 'resolved',
        }),
      ),
    ).toBe('reputation_transactions_deduction_decision_check');
    await insert({
      points: -5,
      category: 'penalty',
      reversed_transaction_id: original,
      reversal_basis: 'collusion',
    });
  });

  it('refuses a switch with its legal gate missing, whatever writes it', async () => {
    expect(
      await constraintOf(
        db().execute(
          sql`update reputation_settings set active = true, legal_docs_published_version = null`,
        ),
      ),
    ).toBe('reputation_settings_active_gates_check');
    expect(
      await constraintOf(
        db().execute(
          sql`update reputation_settings set eu_eea_enabled = true, dpia_closed_at = null`,
        ),
      ),
    ).toBe('reputation_settings_eu_eea_gates_check');
  });

  it('exempts only the rows moved from Oxy, which wrote deductions before the rule existed', async () => {
    await insert({
      points: -12,
      category: 'penalty',
      origin: 'oxy_import',
      import_batch: `batch_${randomUUID().slice(0, 8)}`,
      evidence_kind: null,
      evidence_reference: null,
    });
  });

  it('refuses an event of more than 50 points, either way', async () => {
    expect(await constraintOf(insert({ points: 51 }))).toBe(
      'reputation_transactions_single_event_cap_check',
    );
    expect(
      await constraintOf(insert({ points: -51, decision_id: 'dec_x', category: 'penalty' })),
    ).toBe('reputation_transactions_single_event_cap_check');
    await insert({ points: 50 });
  });

  it('refuses a row this service wrote with no evidence, and half an evidence', async () => {
    expect(await constraintOf(insert({ evidence_kind: null, evidence_reference: null }))).toBe(
      'reputation_transactions_evidence_required_check',
    );
    expect(await constraintOf(insert({ evidence_reference: null }))).toBe(
      'reputation_transactions_evidence_pair_check',
    );
  });

  it('refuses a category, a status or an origin outside the closed sets', async () => {
    expect(await constraintOf(insert({ category: 'bought' }))).toBe(
      'reputation_transactions_category_check',
    );
    expect(await constraintOf(insert({ status: 'void' }))).toBe(
      'reputation_transactions_status_check',
    );
    expect(await constraintOf(insert({ origin: 'manual' }))).toBe(
      'reputation_transactions_origin_check',
    );
  });

  it('refuses a factor outside what a multiplier can be', async () => {
    expect(await constraintOf(insert({ source_weight: 1.6 }))).toBe(
      'reputation_transactions_factors_check',
    );
    expect(await constraintOf(insert({ daily_decay: 0 }))).toBe(
      'reputation_transactions_factors_check',
    );
    expect(await constraintOf(insert({ per_source_decay: 1.2 }))).toBe(
      'reputation_transactions_factors_check',
    );
    // 0 is a fraud finding and is allowed.
    await insert({ source_weight: 0 });
  });

  it('stores hundredths exactly and sums them without drift', async () => {
    const userId = person();
    for (let i = 0; i < 3; i += 1) await insert({ user_id: userId, points: 0.01 });
    const [row] = (await db().execute(
      sql`select sum(points)::text as total from reputation_transactions where user_id = ${userId}`,
    )) as unknown as { total: string }[];
    expect(row?.total).toBe('0.03');
    expect((await getBalance(userId)).total).toBe(0.03);
  });
});

describe('reading', () => {
  it('derives a balance for a person with no history without writing one', async () => {
    const userId = person();
    expect(await getBalance(userId)).toMatchObject({ total: 0, trustTier: 'new' });
    const [row] = (await getPostgresDatabase().execute(
      sql`select count(*)::int as n from reputation_balances where user_id = ${userId}`,
    )) as unknown as { n: number }[];
    expect(row?.n).toBe(0);
  });

  it('pages a person’s own ledger, newest first', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    for (let i = 0; i < 3; i += 1) {
      await awardReputation(
        reporterOf(tenant),
        award({ userId, ruleId: 'lease_signed' }),
        new Date(Date.now() + i),
      );
    }
    const page = await listTransactions(userId, 2, 0);
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]?.createdAt.getTime()).toBeGreaterThanOrEqual(
      page.items[1]?.createdAt.getTime() ?? 0,
    );
  });
});

describe('account erasure', () => {
  it('removes a person’s ledger, balance and verification, and detaches them from others’ rows', async () => {
    const tenant = await trustedTenant();
    const erased = person();
    const bystander = person();
    await awardReputation(
      reporterOf(tenant),
      award({ userId: erased, ruleId: 'personhood_verified' }),
    );
    await awardReputation(reporterOf(tenant), award({ userId: erased, ruleId: 'lease_signed' }));
    // Somebody ELSE's row that the erased person caused.
    const endorsed = await awardReputation(
      reporterOf(tenant),
      award({ userId: bystander, actorId: erased, ruleId: 'endorsement_received' }),
    );

    const counts = await withTransaction((tx) => eraseReputation(tx, erased, 'erased-account'));
    expect(counts).toMatchObject({
      transactionsDeleted: 2,
      actorsDetached: 1,
      balancesDeleted: 1,
      subjectsDeleted: 1,
    });

    expect((await listTransactions(erased, 50, 0)).total).toBe(0);
    expect(await getBalance(erased)).toMatchObject({ total: 0, trustTier: 'new' });
    const [row] = (await getPostgresDatabase().execute(
      sql`select created_by_user_id from reputation_transactions where id = ${endorsed.transaction.id}`,
    )) as unknown as { created_by_user_id: string | null }[];
    expect(row?.created_by_user_id).toBeNull();
    // The bystander keeps the points: their ledger is not the erased person's to take.
    expect((await getBalance(bystander)).total).toBe(2);

    expect(
      await withTransaction((tx) => eraseReputation(tx, erased, 'erased-account')),
    ).toMatchObject({
      transactionsDeleted: 0,
      balancesDeleted: 0,
    });
  });
});

describe('cooldowns and anomaly alerts', () => {
  it('refuses a repeat inside a rule\u2019s cooldown', async () => {
    // No v4 rule has a cooldown; the field is part of the catalog and is enforced.
    const rule = findRule(BASELINE_CATALOG, 'lease_completed') as { cooldownInMinutes: number };
    rule.cooldownInMinutes = 60;
    try {
      const tenant = await trustedTenant();
      const userId = person();
      await awardReputation(reporterOf(tenant), award({ userId, ruleId: 'lease_completed' }));
      const error = await refusal(
        awardReputation(reporterOf(tenant), award({ userId, ruleId: 'lease_completed' })),
      );
      expect(error.code).toBe('conflict');
      expect(error.message).toContain('cooldown');
    } finally {
      rule.cooldownInMinutes = 0;
    }
  });

  it('alerts when one source crosses the daily and hourly velocity thresholds, and still records', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const warnings: unknown[] = [];
    const warn = logger.warn.bind(logger);
    logger.warn = ((entry: unknown) => {
      warnings.push(entry);
    }) as typeof logger.warn;
    try {
      const seed = (count: number, subject: string, marker: string) =>
        getPostgresDatabase().execute(sql`
          insert into reputation_transactions
            (id, user_id, points, rule_id, rules_version, category, application_id, source_event_id,
             source_group_id, reason, evidence_kind, evidence_reference)
          select 'rpx_' || md5(random()::text || g::text), ${subject}, 0, 'lease_signed', 4, 'trust',
                 ${tenant.applicationId}, ${marker} || g, ${tenant.organizationId}, 'seed', 'signed_event', 'seed'
          from generate_series(1, ${count}::int) g`);
      await seed(99, userId, `day_${userId}_`);
      await seed(1900, person(), `hour_${userId}_`);
      const result = await awardReputation(
        reporterOf(tenant),
        award({ userId, ruleId: 'lease_signed' }),
      );
      expect(result.created).toBe(true);
    } finally {
      logger.warn = warn;
    }
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: 'reputation.anomaly', kind: 'person_source_velocity' }),
        expect.objectContaining({ event: 'reputation.anomaly', kind: 'application_velocity' }),
      ]),
    );
  });
});
