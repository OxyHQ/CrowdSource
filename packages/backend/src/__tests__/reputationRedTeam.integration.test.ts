import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { sql } from 'drizzle-orm';
import type { ReputationAward } from '@crowdsource.you/contracts';

const { getPostgresDatabase } = await import('../db/postgres/database');
const { upsertSourceWeight, findSourceWeight } = await import(
  '../db/postgres/repositories/reputationTrust'
);
const { createTenantContext } = await import('../db/tenantScope');
const { awardReputation, getBalance, listTransactions, toSummary } = await import(
  '../modules/reputation/reputation.service'
);
const { recomputeSourceWeights, recordFraudFinding, sweepReciprocity } = await import(
  '../modules/reputation/integrity.service'
);
const { listApplicationCredentials } = await import('../modules/tenancy/provisioning.service');
const { provisionTenant, startDatabase } = await import('./support/tenants');
const {
  applySettings,
  boundCase,
  clearSettings,
  decisionFor,
  eventId,
  person,
  provisionWithTerms,
  trust,
} = await import('./support/reputation');
type Tenant = Awaited<ReturnType<typeof provisionTenant>>;

/**
 * Catalog v6 against real PostgreSQL: the red-team cases, each of which is a way to
 * mint or take points that the ledger has to refuse by itself.
 *
 * Every award here is reported at `NOW`, after v6's effective date, so the generic
 * catalog and the formula price it.
 */

const EFFECTIVE = new Date('2027-01-02T00:00:00.000Z');
const NOW = new Date('2027-03-01T12:00:00.000Z');

beforeAll(async () => {
  await startDatabase();
  await applySettings({ nextCatalogEffectiveFrom: EFFECTIVE });
});
afterAll(clearSettings);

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

const report = (
  tenant: Tenant,
  over: Partial<ReputationAward> & Pick<ReputationAward, 'userId' | 'ruleId'>,
  at: Date = NOW,
) =>
  awardReputation(
    reporterOf(tenant),
    {
      sourceEventId: eventId(),
      evidence: { kind: 'signed_event', reference: eventId() },
      ...over,
    },
    at,
  );

const counterparty = () => ({ kind: 'counterparty_attestation' as const, reference: eventId() });

async function verify(userId: string): Promise<void> {
  await getPostgresDatabase().execute(sql`
    insert into reputation_subjects (user_id, verified, verified_source)
    values (${userId}, true, 'ledger') on conflict (user_id) do update set verified = true, verified_source = 'ledger'`);
}

async function decidedDeduction(tenant: Tenant, userId: string, ruleId: string, at: Date = NOW) {
  const caseId = await boundCase(tenant, userId);
  const decisionId = await decisionFor(tenant, caseId);
  return report(
    tenant,
    {
      userId,
      ruleId,
      caseId,
      decisionId,
      evidence: { kind: 'jury_decision', reference: decisionId },
    },
    at,
  );
}

describe('v6 pricing in the ledger', () => {
  it('prices by tier x source weight and records every factor', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { transaction } = await report(tenant, {
      userId,
      ruleId: 'agreement_formalized',
      actorId: person(),
    });
    expect(transaction).toMatchObject({
      rulesVersion: 6,
      points: 5,
      sourceWeight: 0.5,
      sourceWeightVersion: 1,
      dailyDecay: 1,
      perSourceDecay: 1,
      sourceContext: 'dealings',
      sourceGroupId: tenant.organizationId,
    });
  });

  it('prices an award reported before the effective date by v4, never retroactively', async () => {
    const tenant = await trustedTenant();
    const { transaction } = await report(
      tenant,
      { userId: person(), ruleId: 'lease_signed' },
      new Date('2027-01-01T00:00:00.000Z'),
    );
    expect(transaction).toMatchObject({ rulesVersion: 4, points: 10 });
  });

  it('decays further gains from the same source, and restarts for an independent one', async () => {
    const first = await trustedTenant();
    const other = await trustedTenant();
    const userId = person();
    await report(first, { userId, ruleId: 'agreement_formalized', actorId: person() });
    const second = await report(first, {
      userId,
      ruleId: 'agreement_formalized',
      actorId: person(),
    });
    expect(second.transaction.perSourceDecay).toBeCloseTo(1 / (1 + 4 / 50), 10);
    const independent = await report(other, {
      userId,
      ruleId: 'agreement_formalized',
      actorId: person(),
    });
    expect(independent.transaction.perSourceDecay).toBe(1);
  });

  it('refuses a third party with no signed terms, and refuses a purchase', async () => {
    const tenant = await trustedTenant();
    await expect(
      awardReputation(
        reporterOf(tenant, 'application'),
        {
          userId: person(),
          ruleId: 'content_published',
          sourceEventId: eventId(),
          evidence: { kind: 'signed_event', reference: 'x' },
        },
        NOW,
      ),
    ).rejects.toThrow('no signed reputation terms');
    await expect(
      report(tenant, {
        userId: person(),
        ruleId: 'content_published',
        targetEntityType: 'purchase',
        targetEntityId: 'order_1',
      }),
    ).rejects.toThrow('never about a purchase');
  });

  it('lets a third party with signed terms report an application rule, with no weight advantage either way', async () => {
    const third = await provisionWithTerms(['crowdsource:reputation:write']);
    await trust(third);
    const own = await trustedTenant();
    const theirs = await awardReputation(
      reporterOf(third, 'application'),
      {
        userId: person(),
        ruleId: 'agreement_formalized',
        actorId: person(),
        sourceEventId: eventId(),
        evidence: { kind: 'signed_event', reference: 'x' },
      },
      NOW,
    );
    const ours = await report(own, {
      userId: person(),
      ruleId: 'agreement_formalized',
      actorId: person(),
    });
    expect(theirs.transaction.points).toBe(ours.transaction.points);
    expect(theirs.transaction.sourceWeight).toBe(ours.transaction.sourceWeight);
  });
});

describe('big gains with no decay (red team 1)', () => {
  it('counts each unordered pair once per rolling 12 months per action, whichever way round', async () => {
    const tenant = await trustedTenant();
    const alice = person();
    const bob = person();
    const first = await report(tenant, {
      userId: alice,
      actorId: bob,
      ruleId: 'agreement_formalized',
    });
    const reversed = await report(tenant, {
      userId: bob,
      actorId: alice,
      ruleId: 'agreement_formalized',
    });
    const again = await report(tenant, {
      userId: alice,
      actorId: bob,
      ruleId: 'agreement_formalized',
    });
    expect(first.transaction.points).toBeGreaterThan(0);
    expect(reversed.transaction.points).toBe(0);
    expect(again.transaction.points).toBe(0);
    expect(reversed.transaction.reason).toContain('last 12 months');
    // A different action between the same two people is a different thing.
    const other = await report(tenant, {
      userId: alice,
      actorId: bob,
      ruleId: 'agreement_fulfilled',
    });
    expect(other.transaction.points).toBeGreaterThan(0);
    const retry = (at: string) =>
      report(tenant, { userId: bob, actorId: alice, ruleId: 'agreement_formalized' }, new Date(at));
    // NOW is 2027-03-01 and the span holds a 29 February: 365 days on is not yet 12 months.
    for (const early of ['2027-05-31T12:00:00.000Z', '2028-02-29T12:00:00.000Z']) {
      expect((await retry(early)).transaction.points, early).toBe(0);
    }
    expect((await retry('2028-03-01T12:00:00.000Z')).transaction.points).toBeGreaterThan(0);
  });

  it('counts an in-person attestation between two counterparts once per 12 months', async () => {
    const tenant = await trustedTenant();
    const alice = person();
    const bob = person();
    const attest = (userId: string, actorId: string, at: string) =>
      report(
        tenant,
        { userId, actorId, ruleId: 'interaction_attested', evidence: counterparty() },
        new Date(at),
      );
    const first = await attest(alice, bob, NOW.toISOString());
    expect(first.transaction.points).toBeGreaterThan(0);
    expect((await attest(bob, alice, '2028-02-28T12:00:00.000Z')).transaction.points).toBe(0);
    expect(
      (await attest(bob, alice, '2028-03-01T12:00:00.000Z')).transaction.points,
    ).toBeGreaterThan(0);
  });

  it('counts a counterparty’s word alone as 0 for an agreement, and in full for an attested meeting', async () => {
    const tenant = await trustedTenant();
    const alone = await report(tenant, {
      userId: person(),
      actorId: person(),
      ruleId: 'agreement_fulfilled',
      evidence: counterparty(),
    });
    expect(alone.transaction.points).toBe(0);
    expect(alone.transaction.reason).toContain('third party');
    const met = await report(tenant, {
      userId: person(),
      actorId: person(),
      ruleId: 'interaction_attested',
      evidence: counterparty(),
    });
    expect(met.transaction.points).toBe(5);
    await expect(
      report(tenant, {
        userId: person(),
        ruleId: 'interaction_attested',
        evidence: counterparty(),
      }),
    ).rejects.toThrow('actorId');
  });

  it('records a self-claim at zero', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { transaction } = await report(tenant, {
      userId,
      actorId: userId,
      ruleId: 'interaction_attested',
      evidence: counterparty(),
    });
    expect(transaction.points).toBe(0);
  });
});

describe('organizing an event (red team 3)', () => {
  const attend = (tenant: Tenant, event: string, organizer: string, attendee: string) =>
    report(tenant, {
      userId: attendee,
      actorId: organizer,
      ruleId: 'event_attended',
      targetEntityId: event,
      targetEntityType: 'event',
    });
  const organize = (tenant: Tenant, event: string, organizer: string) =>
    report(tenant, {
      userId: organizer,
      ruleId: 'event_organized',
      targetEntityId: event,
      targetEntityType: 'event',
    });

  async function attendees(count: number): Promise<string[]> {
    const people = Array.from({ length: count }, person);
    for (const id of people) await verify(id);
    return people;
  }

  it('counts with five verified independent attendees, once per event', async () => {
    const tenant = await trustedTenant();
    const organizer = person();
    const event = eventId();
    for (const attendee of await attendees(5)) await attend(tenant, event, organizer, attendee);
    const counted = await organize(tenant, event, organizer);
    expect(counted.transaction.points).toBeGreaterThan(0);
    expect((await organize(tenant, event, organizer)).transaction.points).toBe(0);
  });

  it('does not count four, unverified people, or the organizer themselves', async () => {
    const tenant = await trustedTenant();
    const organizer = person();
    await verify(organizer);
    const event = eventId();
    for (const attendee of await attendees(4)) await attend(tenant, event, organizer, attendee);
    await attend(tenant, event, organizer, person());
    await attend(tenant, event, organizer, organizer);
    const result = await organize(tenant, event, organizer);
    expect(result.transaction.points).toBe(0);
    expect(result.transaction.reason).toContain('independent');
  });

  it('does not count a reciprocal partner or a voucher of the organizer', async () => {
    const tenant = await trustedTenant();
    for (const tie of ['partner', 'voucher'] as const) {
      const organizer = person();
      const event = eventId();
      const people = await attendees(5);
      for (const attendee of people) await attend(tenant, event, organizer, attendee);
      const tied = people[0] as string;
      await report(tenant, {
        userId: organizer,
        actorId: tied,
        ruleId: tie === 'partner' ? 'interaction_attested' : 'vouched_in_person',
        evidence: counterparty(),
      });
      expect((await organize(tenant, event, organizer)).transaction.points, tie).toBe(0);
    }
  });
});

describe('collusion (red team 2)', () => {
  it('zeroes a mutual ring by compensating rows, flags it, and is idempotent', async () => {
    const tenant = await trustedTenant();
    const [hub, b, c, d] = [person(), person(), person(), person()] as [
      string,
      string,
      string,
      string,
    ];
    const vouch = (userId: string, actorId: string) =>
      report(tenant, { userId, actorId, ruleId: 'vouched_in_person', evidence: counterparty() });
    for (const friend of [b, c, d]) {
      await vouch(hub, friend);
      await vouch(friend, hub);
    }
    expect((await getBalance(hub, getPostgresDatabase(), NOW)).total).toBeGreaterThan(0);

    const swept = await sweepReciprocity(NOW);
    expect(swept.people).toBeGreaterThanOrEqual(1);
    expect((await getBalance(hub, getPostgresDatabase(), NOW)).total).toBe(0);
    const rows = (await listTransactions(hub, 50, 0)).items;
    expect(rows.filter((row) => row.reversalBasis === 'collusion')).toHaveLength(3);
    // Append-only: the originals are still there, marked reversed.
    expect(rows.filter((row) => row.status === 'reversed')).toHaveLength(3);
    const [flag] = (await getPostgresDatabase().execute(
      sql`select kind, status from reputation_flags where subject_user_id = ${hub}`,
    )) as unknown as { kind: string; status: string }[];
    expect(flag).toEqual({ kind: 'reciprocity', status: 'open' });

    await sweepReciprocity(NOW);
    expect((await listTransactions(hub, 50, 0)).total).toBe(rows.length);
  });
});

describe('deductions under v6', () => {
  it('caps what vouching for a proven fake can take in 30 days at 50', async () => {
    const tenant = await trustedTenant();
    await upsertSourceWeight(getPostgresDatabase(), {
      sourceGroupId: tenant.organizationId,
      context: 'community',
      weight: 1.5,
      weightVersion: 1,
      upheld: 0,
      reviewed: 0,
      verifiedUsers: 0,
      ageMonths: 0,
      computedAt: NOW,
    });
    const userId = person();
    const taken: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      taken.push((await decidedDeduction(tenant, userId, 'vouch_proven_fake')).transaction.points);
    }
    expect(taken).toEqual([-15, -15, -15, -5, 0]);
  });

  it('expires a deduction after twelve months, in the balance and not in the ledger', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const { transaction } = await decidedDeduction(tenant, userId, 'content_breach_serious');
    expect(transaction.points).toBe(-5);
    expect(transaction.expiresAt?.toISOString()).toBe('2028-03-01T12:00:00.000Z');
    expect((await getBalance(userId, getPostgresDatabase(), NOW)).total).toBe(-5);
    expect(
      (await getBalance(userId, getPostgresDatabase(), new Date('2028-03-02T00:00:00.000Z'))).total,
    ).toBe(0);
    expect((await listTransactions(userId, 10, 0)).total).toBe(1);
  });

  it('never shows a service less than the floor, while the person sees the true figure', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await decidedDeduction(tenant, userId, 'content_breach_serious');
    const balance = await getBalance(userId, getPostgresDatabase(), NOW);
    expect(balance.total).toBe(-5);
    expect(toSummary(balance, 0).total).toBe(0);
  });

  it('needs the report of bad faith to be a finding of report abuse against the reporter', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const award = async (findings: unknown[]) => {
      const caseId = await boundCase(tenant, userId, 'reporter');
      const decisionId = await decisionFor(tenant, caseId, { findings });
      return report(tenant, {
        userId,
        ruleId: 'report_bad_faith',
        caseId,
        decisionId,
        evidence: { kind: 'jury_decision', reference: decisionId },
      });
    };
    await expect(
      award([{ code: 'harassment.targeted_abuse', attribution: 'author' }]),
    ).rejects.toThrow('finding this rule needs');
    const found = await award([{ code: 'platform_abuse.report_abuse', attribution: 'reporter' }]);
    expect(found.transaction.points).toBe(-0.5);
  });

  it('requires every legal condition to be attested for a default', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    const caseId = await boundCase(tenant, userId);
    const decisionId = await decisionFor(tenant, caseId);
    const base = {
      userId,
      ruleId: 'agreement_default',
      caseId,
      decisionId,
      evidence: { kind: 'jury_decision' as const, reference: decisionId },
    };
    await expect(report(tenant, { ...base, attestations: ['debt_due'] })).rejects.toThrow(
      'must attest',
    );
    const { transaction } = await report(tenant, {
      ...base,
      attestations: ['debt_certain', 'debt_due', 'debt_undisputed', 'prior_notice_given'],
    });
    expect(transaction.points).toBe(-5);
  });
});

describe('sources', () => {
  it('computes a weight per source and category from reviews, with smoothing', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await decidedDeduction(tenant, userId, 'content_breach_minor');
    await recomputeSourceWeights(NOW);
    const weight = await findSourceWeight(getPostgresDatabase(), tenant.organizationId, 'content');
    expect(weight).toMatchObject({ weightVersion: 1, reviewed: 1, upheld: 1 });
    const age = (Math.log2(1 + (weight?.ageMonths ?? 0)) / Math.log2(37)) * 0.15;
    expect(weight?.weight).toBeCloseTo(0.5 + 0.6 * (1 / 21) + age, 6);
    expect(
      await findSourceWeight(getPostgresDatabase(), tenant.organizationId, 'in_person'),
    ).toBeNull();
  });

  it('on fraud: weight 0, credentials revoked, every minted gain reversed, nothing more accepted', async () => {
    const tenant = await trustedTenant();
    const userId = person();
    await report(tenant, { userId, ruleId: 'agreement_formalized', actorId: person() });
    await report(tenant, { userId, ruleId: 'agreement_fulfilled', actorId: person() });

    const finding = await recordFraudFinding(
      tenant.applicationId,
      {
        oxyUserId: 'staff_test',
        roles: ['security'],
      },
      NOW,
    );
    expect(finding).toMatchObject({ gainsReversed: 2 });
    expect(finding.credentialsRevoked).toBeGreaterThanOrEqual(1);
    expect((await getBalance(userId, getPostgresDatabase(), NOW)).total).toBe(0);
    expect(
      (await listApplicationCredentials(tenant.organizationId, tenant.applicationId)).filter(
        (c) => c.status === 'active',
      ),
    ).toEqual([]);
    const weight = await findSourceWeight(getPostgresDatabase(), tenant.organizationId, 'dealings');
    expect(weight?.weight).toBe(0);
    await recomputeSourceWeights(NOW);
    expect(
      (await findSourceWeight(getPostgresDatabase(), tenant.organizationId, 'dealings'))?.weight,
    ).toBe(0);
    await expect(report(tenant, { userId, ruleId: 'content_published' })).rejects.toThrow(
      'fraud finding',
    );
  });
});

describe('endorsements from accounts that cannot count', () => {
  const endorse = (tenant: Tenant, userId: string, actorId: string, at: Date = NOW) =>
    report(tenant, { userId, actorId, ruleId: 'endorsement_received' }, at);

  it('count nothing from a new account, a restricted one, or one known too briefly', async () => {
    const tenant = await trustedTenant();
    // No history at all: new.
    expect((await endorse(tenant, person(), person())).transaction.points).toBe(0);
    // Known, but for a day.
    const recent = person();
    await report(
      tenant,
      { userId: recent, ruleId: 'content_published' },
      new Date(NOW.getTime() - 86_400_000),
    );
    expect((await endorse(tenant, person(), recent)).transaction.points).toBe(0);
    // Known long enough, but restricted.
    const restricted = person();
    await decidedDeduction(
      tenant,
      restricted,
      'content_breach_serious',
      new Date(NOW.getTime() - 40 * 86_400_000),
    );
    const refused = await endorse(tenant, person(), restricted);
    expect(refused.transaction.points).toBe(0);
    expect(refused.transaction.reason).toContain('cannot count yet');
  });

  it('count from an established account in good standing', async () => {
    const tenant = await trustedTenant();
    const endorser = person();
    await report(
      tenant,
      { userId: endorser, ruleId: 'agreement_formalized', actorId: person() },
      new Date(NOW.getTime() - 40 * 86_400_000),
    );
    expect((await endorse(tenant, person(), endorser)).transaction.points).toBeGreaterThan(0);
  });
});
