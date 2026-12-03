import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { sql } from 'drizzle-orm';
import {
  OXY_CONDUCT_POLICY_VERSION,
  UNIVERSAL_TAXONOMY_VERSION,
  type DecisionOutcome,
} from '@crowdsource.you/contracts';

/**
 * Civic cases in this service's own jury: the vouch graph, the cascade a personhood
 * audit sets off, its reversal on correction, the juror rewards and the five-seat
 * floor. Stubbed: which AUTHORITY a presented token resolves to.
 */
const actualCredentials = await import('../modules/tenancy/credential.service');
// Taken before the mock: afterwards the module's own binding IS the mock.
const realAuthenticate = actualCredentials.authenticateServiceCredential;
const firstParty = new Map<string, { organizationId: string; applicationId: string }>();
mock.module('../modules/tenancy/credential.service', () => ({
  ...actualCredentials,
  authenticateServiceCredential: async (token: string) => {
    const tenant = firstParty.get(token);
    if (!tenant) return realAuthenticate(token);
    return { credentialId: 'oxy:first-party-test', tenant, authority: 'first_party' as const };
  },
}));

const { createApp } = await import('../app');
const { BASELINE_POLICY_VERSION } = await import('../modules/policy/policyBaseline');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { createTenantContext } = await import('../db/tenantScope');
const { withTenant } = await import('../db/postgres/withTenant');
const { publishDecision } = await import('../modules/decision/decision.service');
const { handleCivicDecided, registerCivicWorker } = await import(
  '../modules/reputation/civic/civic.worker'
);
const { applyCivicDecision } = await import('../modules/reputation/civic/consequences');
const { minimumPanelRound } = await import('../modules/reputation/civic/source');
const { cascadePenalty, planVouchCascade } = await import(
  '../modules/reputation/civic/vouchCascade'
);
const { getBalance } = await import('../modules/reputation/reputation.service');
const { registerOutboxWorkers } = await import('../modules/outbox/workers');
const { drainUntil, provisionTenant, sampleEnvelope, startDatabase } = await import(
  './support/tenants'
);
const { createReviewer } = await import('./support/reviewers');
const { reviewerAxesFor } = await import('./support/reviewerAxes');
const axes = reviewerAxesFor(import.meta.url);
const { applySettings, clearSettings, person, trust } = await import('./support/reputation');

type Tenant = Awaited<ReturnType<typeof provisionTenant>>;

const app = createApp();
let identity: Tenant;
let token = '';

beforeAll(async () => {
  await startDatabase();
  identity = await provisionTenant();
  await trust(identity);
  token = `first-party-${randomUUID()}`;
  firstParty.set(token, createTenantContext(identity.organizationId, identity.applicationId));
  registerCivicWorker();
});
beforeEach(async () => {
  await applySettings({ identitySourceApplicationId: identity.applicationId });
});
afterAll(clearSettings);

const context = () => createTenantContext(identity.organizationId, identity.applicationId);
/** A write the row security of this tenant admits. */
const asTenant = (query: ReturnType<typeof sql>) =>
  withTenant(getPostgresDatabase(), context(), (tx) => tx.execute(query));

const vouch = (
  voucherUserId: string,
  subjectUserId: string,
  over: Record<string, unknown> = {},
  vouchId = `vouch_${randomUUID().replace(/-/g, '')}`,
  bearer = token,
) =>
  request(app)
    .put(`/v1/reputation/vouches/${vouchId}`)
    .set({ authorization: `Bearer ${bearer}` })
    .send({
      voucherUserId,
      subjectUserId,
      stake: 20,
      status: 'active',
      vouchedAt: '2026-01-01T00:00:00.000Z',
      ...over,
    });

/** A case about a profile, filed by the identity service, naming `userId` as its subject. */
async function profileCase(
  userId: string,
  type = 'identity.profile',
  language?: string,
): Promise<string> {
  const unique = randomUUID();
  const envelope = sampleEnvelope({
    applicationId: identity.applicationId,
    externalReportId: unique,
    subjectExternalId: `profile_${unique}`,
    text: `profile ${unique}`,
    ...(language ? { language } : {}),
  });
  const response = await request(app)
    .post('/v1/reports')
    .set('authorization', `Bearer ${identity.token}`)
    .set('idempotency-key', unique)
    .send({
      externalReportId: unique,
      envelope: {
        ...envelope,
        subject: { ...envelope.subject, type },
        principalBindings: [
          {
            principalRef: 'author_1',
            type: 'oxy_user',
            externalPrincipalId: userId,
            bindingProofId: userId,
          },
          { principalRef: 'reporter_1', type: 'local_user', externalPrincipalId: 'audit' },
        ],
      },
    });
  if (response.status >= 300) throw new Error(`report refused: ${JSON.stringify(response.body)}`);
  return response.body.caseId as string;
}

async function decide(
  caseId: string,
  outcome: DecisionOutcome,
  over: { revision?: number; size?: number; jurors?: string[] } = {},
): Promise<string> {
  const revision = over.revision ?? 1;
  if (revision > 1) {
    await asTenant(sql`update cases set current_revision = ${revision} where case_id = ${caseId}`);
  }
  const size = over.size ?? 5;
  const published = await publishDecision({
    context: context(),
    caseId,
    revision,
    outcome,
    contextSufficiency: 'sufficient',
    confidence: 0.9,
    findings:
      outcome === 'violation'
        ? [
            {
              code: 'integrity.impersonation',
              severity: 'high',
              scope: 'identity_integrity',
              attribution: 'author',
              resourceIds: ['res_post'],
              policyRuleIds: [],
            } as never,
          ]
        : [],
    recommendedActions: [],
    jury: {
      size,
      decisiveVotes: size,
      winningVotes: size,
      agreement: 1,
      specialistPresent: false,
    },
    policyVersions: {
      taxonomy: UNIVERSAL_TAXONOMY_VERSION,
      application: BASELINE_POLICY_VERSION,
      oxyConduct: OXY_CONDUCT_POLICY_VERSION,
    },
    agreeingReviewerIds: over.jurors ?? [],
    supersedes: null,
    now: new Date(),
  });
  if (!published.published) throw new Error('not published');
  return published.decisionId;
}

const rows = async <T>(query: ReturnType<typeof sql>) =>
  (await getPostgresDatabase().execute(query)) as unknown as T[];
const total = async (userId: string) => (await getBalance(userId)).total;

describe('the vouch route', () => {
  it('is the identity service’s alone, idempotent, and never rewrites an edge', async () => {
    const [a, b] = [person(), person()];
    const product = await provisionTenant(['crowdsource:reports:read']);
    expect((await vouch(a, b, {}, 'vouch_x', product.token)).status).toBe(403);
    const id = `vouch_${randomUUID().replace(/-/g, '')}`;
    expect((await vouch(a, b, {}, id)).status).toBe(204);
    expect((await vouch(a, b, {}, id)).status).toBe(204);
    expect((await vouch(a, b, { stake: 99 }, id)).status).toBe(409);
    expect(
      (await vouch(a, b, { status: 'withdrawn', endedAt: '2026-02-01T00:00:00.000Z' }, id)).status,
    ).toBe(204);
    expect((await vouch(a, a)).status).toBe(400);
    expect((await vouch(a, b, {}, 'not%20an%20id')).status).toBe(404);
  });
});

describe('a personhood audit', () => {
  it('takes each live voucher’s stake by distance, once, and gives it back on correction', async () => {
    const [fake, direct, second, early, young] = [person(), person(), person(), person(), person()];
    await vouch(direct, fake);
    await vouch(second, direct);
    await vouch(early, fake, { status: 'withdrawn', endedAt: '2026-02-01T00:00:00.000Z' });
    await vouch(young, fake);
    await getPostgresDatabase().execute(
      sql`insert into reputation_subjects (user_id, no_deductions) values (${young}, true)`,
    );
    const { family, language } = axes('juror');
    const juror = await createReviewer({ family, languages: [language], available: false });

    const caseId = await profileCase(fake);
    const decisionId = await decide(caseId, 'violation', { jurors: [juror.reviewerId] });

    // The decision queued the work in its own transaction.
    const [event] = await rows<{ event_id: string }>(
      sql`select event_id from outbox_events where type = 'civic.decided' and payload->>'decisionId' = ${decisionId}`,
    );
    expect(event).toBeDefined();
    const delivered = {
      eventId: event?.event_id ?? '',
      organizationId: identity.organizationId,
      applicationId: identity.applicationId,
      payload: { caseId, decisionId },
    } as never;
    await handleCivicDecided(delivered);
    await handleCivicDecided(delivered);

    expect(await total(direct)).toBe(-20);
    expect(await total(second)).toBe(-10);
    expect(await total(early)).toBe(0);
    expect(await total(young)).toBe(0);
    expect(await total(fake)).toBe(0);
    expect(await total(juror.oxyUserId)).toBe(3);
    const [row] = await rows<{ reason: string; depth: number; appealable_until: string }>(
      sql`select reason, depth, appealable_until from reputation_transactions where user_id = ${second}`,
    );
    expect(row?.depth).toBe(2);
    expect(row?.reason).not.toContain(fake);
    expect(row?.appealable_until).not.toBeNull();
    const [edge] = await rows<{ status: string }>(
      sql`select status from reputation_vouches where voucher_user_id = ${direct}`,
    );
    expect(edge?.status).toBe('slashed');
    // A slashed edge cannot be rewritten by a later report of the same vouch.
    const [stored] = await rows<{ vouch_id: string }>(
      sql`select vouch_id from reputation_vouches where voucher_user_id = ${direct}`,
    );
    expect((await vouch(direct, fake, {}, stored?.vouch_id)).status).toBe(409);

    // An appeal that upholds it charges nothing again.
    const upheld = await decide(caseId, 'violation', { revision: 2 });
    await applyCivicDecision(context(), upheld);
    expect(await total(direct)).toBe(-20);

    // `inconclusive` is not "the person is real".
    const unsure = await decide(caseId, 'inconclusive', { revision: 3 });
    await applyCivicDecision(context(), unsure);
    expect(await total(direct)).toBe(-20);

    const cleared = await decide(caseId, 'no_violation', { revision: 4 });
    await applyCivicDecision(context(), cleared);
    await applyCivicDecision(context(), cleared);
    expect(await total(direct)).toBe(0);
    expect(await total(second)).toBe(0);
  });

  it('caps what one person loses to cascades, and needs five jurors', async () => {
    const voucher = person();
    for (let index = 0; index < 3; index += 1) {
      const fake = person();
      await vouch(voucher, fake, { stake: 40 });
      await applyCivicDecision(context(), await decide(await profileCase(fake), 'violation'));
    }
    expect(await total(voucher)).toBe(-50);

    const [fake, other] = [person(), person()];
    await vouch(other, fake);
    await applyCivicDecision(
      context(),
      await decide(await profileCase(fake), 'violation', { size: 3 }),
    );
    expect(await total(other)).toBe(0);
  });

  it('does nothing while the ledger is off, or for another application’s case', async () => {
    const [fake, voucher] = [person(), person()];
    await vouch(voucher, fake);
    const caseId = await profileCase(fake);
    const decisionId = await decide(caseId, 'violation');
    await applySettings({ identitySourceApplicationId: null });
    await applyCivicDecision(context(), decisionId);
    await clearSettings();
    await applyCivicDecision(context(), decisionId);
    // Read with the switches back: with no row, a balance is not read at all.
    await applySettings();
    expect(await total(voucher)).toBe(0);
  });

  it('refuses an event that names no decision', async () => {
    await expect(handleCivicDecided({ eventId: 'evt', payload: {} } as never)).rejects.toThrow(
      'no decisionId',
    );
  });

  it('opens with five seats, and no other case does', async () => {
    expect(await minimumPanelRound(identity.applicationId, 'identity.profile')).toBe(2);
    expect(await minimumPanelRound(identity.applicationId, 'social.post')).toBe(1);
    expect(await minimumPanelRound('app_other', 'identity.profile')).toBe(1);

    // Through the real chain: triage routes it, sortition records the draw. A
    // language no reviewer has, so the draw is refused and seats nobody.
    registerOutboxWorkers();
    const caseId = await profileCase(person(), 'identity.profile', axes('unserved').language);
    const drawn = async () =>
      (await asTenant(
        sql`select round from sortition_draws where case_id = ${caseId}`,
      )) as unknown as { round: number }[];
    await drainUntil(async () => (await drawn()).length > 0, 'a draw for the audit');
    const [draw] = await drawn();
    expect(draw?.round).toBe(2);
  });
});

describe('the cascade’s arithmetic', () => {
  it('halves by hop, never exceeds the stake and stops at three', async () => {
    expect([1, 2, 3, 4].map((depth) => cascadePenalty(20, depth))).toEqual([20, 10, 5, 0]);
    expect(cascadePenalty(1, 3)).toBe(1);
    expect(cascadePenalty(0, 1)).toBe(0);
    // A ring ends: nobody is expanded twice and the person found fake is never charged.
    const [fake, a, b] = [person(), person(), person()];
    await vouch(a, fake);
    await vouch(b, a);
    await vouch(a, b);
    await vouch(fake, a);
    const plan = await planVouchCascade(getPostgresDatabase(), fake, new Date());
    expect(plan.penalties.map((p) => [p.userId, p.depth]).sort()).toEqual(
      [
        [a, 1],
        [b, 2],
      ].sort(),
    );
  });
});
