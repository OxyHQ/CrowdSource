import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import type { TaxonomyCode } from '@crowdsource.you/contracts';

import { reviewerAxesFor } from './support/reviewerAxes';
import { stubOxySession } from './support/reviewers';

/**
 * Ethos-weighted votes, end to end against real PostgreSQL: the same panel, the
 * same ballots, decided differently only when scoring is on.
 *
 * Two cases take the identical path through the ladder: round 1 splits two to
 * one, expands to five, and the two new jurors both side with the majority, so
 * round 2 stands at four to one. One case runs with scoring off, the other with
 * scoring on, and in both the lone dissenter holds 600 Ethos (the cap, 1.5):
 *
 *  - **scoring off**: every weight is 1.0, four of five decides, exactly as before;
 *  - **scoring on**: the dissenter weighs 1.5, the leading share is 4 / 5.5 = 0.73
 *    against the 0.8 round 2 asks for, and the panel expands to seven instead.
 *
 * Only the network call that asks Oxy whether a bearer token is a real session is
 * stubbed.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

const { createApp } = await import('../app');
const { registerOutboxWorkers } = await import('../modules/outbox/workers');
const { decisions } = await import('../modules/decision/decision.collection');
const { cases } = await import('../modules/cases/case.collection');
const { assignments } = await import('../modules/sortition/assignment.collection');
const { sortitionDraws } = await import('../modules/sortition/draw.collection');
const { reviews } = await import('../modules/review/review.collection');
const { reviewerProfiles } = await import('../modules/reviewer/reviewer.collection');
const { insertTransaction } = await import('../db/postgres/repositories/ethos');
const { withTransaction } = await import('../db/transaction');
const { createReviewerPool } = await import('./support/reviewers');
const { applySettings, clearSettings } = await import('./support/ethos');
const { deliveryBody, drainUntil, provisionTenant, startDatabase, stopDatabase } = await import(
  './support/tenants'
);
type ProvisionedTenant = Awaited<ReturnType<typeof provisionTenant>>;

const app = createApp();
const axes = reviewerAxesFor(import.meta.url);
const CODE: TaxonomyCode = 'integrity.spam';
const FAMILY = axes('weighted').family;

let tenant: ProvisionedTenant;

const asReviewer = (oxyUserId: string) => ({ 'x-test-oxy-user': oxyUserId });

async function openCase(subject: string, language: string): Promise<string> {
  const externalReportId = `${subject}-${Date.now()}`;
  const created = await request(app)
    .post('/v1/reports')
    .set('Authorization', `Bearer ${tenant.token}`)
    .set('Idempotency-Key', externalReportId)
    .send(
      deliveryBody(tenant, externalReportId, {
        subjectExternalId: subject,
        allegationCode: CODE,
        language,
        text: `material for ${subject}`,
      }),
    );
  expect(created.status).toBe(202);
  await drainUntil(
    async () => (await sortitionDraws.findOne({ caseId: created.body.caseId })) !== null,
    `a sortition draw for case '${String(created.body.caseId)}'`,
  );
  return created.body.caseId;
}

async function vote(reviewerId: string, agrees: boolean): Promise<void> {
  const profile = await reviewerProfiles.findOne({ reviewerId });
  if (!profile) throw new Error(`no profile for ${reviewerId}`);
  const opened = await request(app)
    .post('/v1/reviewer/assignments/next')
    .set(asReviewer(profile.oxyUserId));
  expect(opened.status).toBe(200);
  const submitted = await request(app)
    .post(`/v1/reviewer/assignments/${String(opened.body.assignmentId)}/reviews`)
    .set(asReviewer(profile.oxyUserId))
    .set('x-assignment-token', opened.body.token)
    .send({
      outcome: agrees ? 'violation' : 'no_violation',
      contextSufficiency: 'sufficient',
      findings: agrees
        ? [{ code: CODE, resourceIds: ['res_post'], severity: 'medium', confidence: 0.9 }]
        : [],
      recommendedActions: [],
    });
  expect(submitted.status).toBe(201);
}

async function seatsOf(caseId: string): Promise<string[]> {
  const stored = await cases.findOne(tenant.tenant, { caseId });
  const panel = await assignments.find({ caseId, caseRevision: stored?.currentRevision ?? 1 });
  return panel
    .filter((seat) => seat.status !== 'recused' && seat.status !== 'expired')
    .map((seat) => seat.reviewerId);
}

async function unvotedSeatsOf(caseId: string): Promise<string[]> {
  const voted = new Set((await reviews.find({ caseId })).map((review) => review.reviewerId));
  return (await seatsOf(caseId)).filter((reviewerId) => !voted.has(reviewerId));
}

/** Moves 600 points to a juror's account, as the cutover would: the cap weight. */
async function giveEthos(reviewerId: string, points: number): Promise<void> {
  const profile = await reviewerProfiles.findOne({ reviewerId });
  if (!profile) throw new Error(`no profile for ${reviewerId}`);
  await withTransaction((tx) =>
    insertTransaction(tx, {
      id: `rtx_${randomUUID().replace(/-/g, '')}`,
      userId: profile.oxyUserId,
      points,
      ruleId: 'lease_signed',
      rulesVersion: 4,
      category: 'trust',
      status: 'active',
      reason: 'Seeded for the vote weight.',
      origin: 'oxy_import',
      importBatch: 'batch_consensus_weighted',
    }),
  );
}

/**
 * Walks one case to round 2 standing at four to one, the lone dissenter being the
 * first round's `no_violation`, who holds 600 Ethos. Returns once round 2 is
 * complete and the engine has had its say.
 */
async function walkToFourToOne(
  language: string,
  subject: string,
  scoring: boolean,
): Promise<string> {
  await createReviewerPool(FAMILY, 20, [language]);
  const caseId = await openCase(`${subject}_${Date.now()}`, language);

  const seats = await seatsOf(caseId);
  expect(seats).toHaveLength(3);
  // The ledger can only be written while the region is open; scoring is then set.
  await applySettings();
  await giveEthos(seats[2], 600);
  if (scoring) await applySettings();
  else await clearSettings();
  await vote(seats[0], true);
  await vote(seats[1], true);
  await vote(seats[2], false);
  await drainUntil(
    async () => (await seatsOf(caseId)).length >= 5,
    'the panel to reach five seats',
  );

  const pending = await unvotedSeatsOf(caseId);
  expect(pending).toHaveLength(2);
  await vote(pending[0], true);
  await vote(pending[1], true);
  return caseId;
}

beforeAll(async () => {
  await startDatabase();
  registerOutboxWorkers();
  tenant = await provisionTenant();
}, 180_000);

afterAll(async () => {
  await clearSettings();
  await stopDatabase();
});

describe('scoring off: four to one decides, whoever the dissenter is', () => {
  let caseId: string;

  beforeAll(async () => {
    caseId = await walkToFourToOne(axes('unweighted').language, 'post_unweighted', false);
  }, 180_000);

  it('publishes the violation at round 2, as it always did', async () => {
    await drainUntil(
      async () => (await decisions.countDocuments(tenant.tenant, { caseId })) === 1,
      'a decision for the four-to-one panel',
    );
    const [decision] = await decisions.find(tenant.tenant, { caseId });

    expect(decision.outcome).toBe('violation');
    expect(decision.jury).toMatchObject({ size: 5, decisiveVotes: 5, winningVotes: 4 });
    expect(await seatsOf(caseId)).toHaveLength(5);
  });
});

describe('scoring on: a dissenter at the cap weighs 1.5 and four to one no longer decides', () => {
  let caseId: string;

  beforeAll(async () => {
    caseId = await walkToFourToOne(axes('weighted').language, 'post_weighted', true);
  }, 180_000);

  it('expands to seven seats instead of publishing', async () => {
    await drainUntil(async () => (await seatsOf(caseId)).length >= 7, 'the panel to reach seven');

    expect(await decisions.countDocuments(tenant.tenant, { caseId })).toBe(0);
    const draws = await sortitionDraws.find({ caseId }, { sort: { drawnAt: 1 } });
    expect(draws.filter((draw) => draw.status === 'drawn').map((draw) => draw.round)).toEqual([
      1, 2, 3,
    ]);
  });

  it('and the headcount that decides is still the people: five of seven agreeing publishes', async () => {
    const pending = await unvotedSeatsOf(caseId);
    expect(pending).toHaveLength(2);
    await vote(pending[0], true);
    await vote(pending[1], true);

    await drainUntil(
      async () => (await decisions.countDocuments(tenant.tenant, { caseId })) === 1,
      'a decision once six of seven agree',
    );
    const [decision] = await decisions.find(tenant.tenant, { caseId });

    // Six of seven: 6 / 7.5 = 0.8 clears 5/7, and six people clear the headcount.
    expect(decision.outcome).toBe('violation');
    expect(decision.jury).toMatchObject({ size: 7, decisiveVotes: 7, winningVotes: 6 });
    // The decision record states headcounts; a weight is on no review or assignment.
    expect(decision.jury.agreement).toBeCloseTo(6 / 7, 10);
  });
});
