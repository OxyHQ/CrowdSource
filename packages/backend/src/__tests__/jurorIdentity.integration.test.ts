import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import request from 'supertest';

import { reviewerAxesFor } from './support/reviewerAxes';
import { stubOxySession } from './support/reviewers';

/**
 * Only a verified real adult sits on a case, and Oxy is asked again about
 * whoever is picked and whenever they take, open or vote on one.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

const { createApp } = await import('../app');
const { assignments } = await import('../modules/sortition/assignment.collection');
const { sortitionDraws } = await import('../modules/sortition/draw.collection');
const { replayDraw } = await import('../modules/sortition/sortition.service');
const { reviews } = await import('../modules/review/review.collection');
const { reviewerProfiles } = await import('../modules/reviewer/reviewer.collection');
const { registerOutboxWorkers } = await import('../modules/outbox/workers');
const { createReviewerPool } = await import('./support/reviewers');
const { oxyJurorIdentities } = await import('./support/jurorIdentity');
const { deliveryBody, drainUntil, provisionTenant, startDatabase, stopDatabase } = await import(
  './support/tenants'
);
const { drainOutbox, runOnce } = await import('../modules/outbox/outbox.dispatcher');
const { outboxEvents } = await import('../modules/outbox/outbox.collection');
const { cases } = await import('../modules/cases/case.collection');
const { decisions } = await import('../modules/decision/decision.collection');
const { findEscalatedCasesAcrossTenants } = await import('../modules/trust/crossTenantReads');
const { ASSIGNMENT_TOKEN_HEADER } = await import('@crowdsource.you/contracts');

const app = createApp();
const axes = reviewerAxesFor(import.meta.url);
type Slot = 'serve' | 'draw' | 'outage' | 'unjuried';

let tenant: Awaited<ReturnType<typeof provisionTenant>>;

async function report(slot: Slot, subject: string): Promise<string> {
  const externalReportId = `${subject}-${Date.now()}`;
  const response = await request(app)
    .post('/v1/reports')
    .set('Authorization', `Bearer ${tenant.token}`)
    .set('Idempotency-Key', externalReportId)
    .send(
      deliveryBody(tenant, externalReportId, {
        subjectExternalId: subject,
        allegationCode: 'integrity.spam',
        language: axes(slot).language,
      }),
    );
  expect(response.status).toBe(202);
  return response.body.caseId;
}

const asReviewer = (oxyUserId: string) => ({ 'x-test-oxy-user': oxyUserId });

async function drawFor(caseId: string) {
  await drainUntil(
    async () => (await sortitionDraws.findOne({ caseId })) !== null,
    `a sortition draw for case '${caseId}'`,
  );
  const draw = await sortitionDraws.findOne({ caseId });
  if (!draw) throw new Error('no draw');
  return draw;
}

beforeAll(async () => {
  await startDatabase();
  registerOutboxWorkers();
  tenant = await provisionTenant();
}, 120_000);

afterAll(async () => {
  await stopDatabase();
});

describe('a juror who stops being eligible after the draw', () => {
  it('is refused the case and the vote, and hands back what they held', async () => {
    const pool = await createReviewerPool(axes('serve').family, 6, [axes('serve').language]);
    const caseId = await report('serve', 'post_serve');
    await drawFor(caseId);
    const [seat] = await assignments.find({ caseId });
    const juror = pool.find((entry) => entry.reviewerId === seat?.reviewerId);
    if (!seat || !juror) throw new Error('no seat from this pool');

    const issued = await request(app)
      .post('/v1/reviewer/assignments/next')
      .set(asReviewer(juror.oxyUserId));
    expect(issued.status).toBe(200);

    // Their date of birth is corrected to a minor's between opening and voting.
    oxyJurorIdentities.set(juror.oxyUserId, { realPerson: true, ageBand: 'teen' });
    const vote = await request(app)
      .post(`/v1/reviewer/assignments/${issued.body.assignmentId}/reviews`)
      .set(asReviewer(juror.oxyUserId))
      .set(ASSIGNMENT_TOKEN_HEADER, issued.body.token)
      .send({
        outcome: 'no_violation',
        contextSufficiency: 'sufficient',
        findings: [],
        recommendedActions: [],
      });

    expect(vote.status).toBe(403);
    expect(vote.body.error.details.reason).toBe('under_age');
    expect(await reviews.countDocuments({ caseId })).toBe(0);
    expect((await assignments.findOne({ assignmentId: seat.assignmentId }))?.status).toBe(
      'expired',
    );

    const next = await request(app)
      .post('/v1/reviewer/assignments/next')
      .set(asReviewer(juror.oxyUserId));
    expect(next.status).toBe(403);
  }, 60_000);
});

describe('the juror’s community', () => {
  it('is the primary locale of the Oxy account, followed as it changes', async () => {
    const oxyUserId = `oxy_community_${Date.now()}`;
    const open = (languages: string) =>
      request(app)
        .get('/v1/reviewer/profile')
        .set({ ...asReviewer(oxyUserId), 'x-test-oxy-languages': languages });

    const first = await open('es-AR,en-US');
    expect((await reviewerProfiles.findOne({ oxyUserId }))?.communityLocale).toBe('es-AR');
    // Shown to nobody, the reviewer included.
    expect(JSON.stringify(first.body)).not.toContain('es-AR');

    await open('pt-BR');
    expect((await reviewerProfiles.findOne({ oxyUserId }))?.communityLocale).toBe('pt-BR');
  });
});

describe('a draw', () => {
  it('asks Oxy about everybody it picks, and records who it refused', async () => {
    const pool = await createReviewerPool(axes('draw').family, 9, [axes('draw').language]);
    // Stored as eligible, refused when asked: the stored answer is not trusted.
    const refused = pool.slice(0, 4);
    for (const juror of refused) {
      oxyJurorIdentities.set(juror.oxyUserId, { realPerson: false, ageBand: 'adult' });
    }

    const caseId = await report('draw', 'post_draw');
    const draw = await drawFor(caseId);

    expect(draw.status).toBe('drawn');
    const seated = (await assignments.find({ caseId })).map((seat) => seat.reviewerId);
    expect(seated).toHaveLength(3);
    for (const juror of refused) expect(seated).not.toContain(juror.reviewerId);

    // Whoever was picked and refused is in the record, and out of the snapshot.
    for (const rejection of draw.rejections) {
      if (!refused.some((juror) => juror.reviewerId === rejection.reviewerId)) continue;
      expect(rejection.reason).toBe('personhood_not_verified');
      expect(draw.candidateSnapshot.map((c) => c.reviewerId)).not.toContain(rejection.reviewerId);
      const stored = await reviewerProfiles.findOne({ reviewerId: rejection.reviewerId });
      expect(stored?.oxyRealPerson).toBe(false);
    }
    // §16.3: the record still reproduces the panel it seated.
    expect([...((await replayDraw(draw.drawId)) ?? [])].sort()).toEqual([...seated].sort());
  }, 60_000);

  it('seats nobody while Oxy cannot be asked', async () => {
    const pool = await createReviewerPool(axes('outage').family, 6, [axes('outage').language]);
    for (const juror of pool) oxyJurorIdentities.set(juror.oxyUserId, 'down');

    const caseId = await report('outage', 'post_outage');
    for (let pass = 0; pass < 5; pass += 1) await drainOutbox();

    expect(await assignments.find({ caseId })).toHaveLength(0);
    expect(await sortitionDraws.findOne({ caseId })).toBeNull();
  }, 60_000);
});

describe('a case no eligible jury can be drawn for', () => {
  const queued = async () => (await findEscalatedCasesAcrossTenants()).map((row) => row.caseId);

  it('stays undecided in the staff queue, and is drawn again once somebody can sit', async () => {
    const caseId = await report('unjuried', 'post_unjuried');
    const refused = await drawFor(caseId);
    await drainOutbox();

    expect(refused.status).toBe('refused');
    expect(await assignments.find({ caseId })).toHaveLength(0);
    expect(await decisions.find(tenant.tenant, { caseId })).toHaveLength(0);
    expect((await cases.findOne(tenant.tenant, { caseId }))?.status).toBe('triaged');
    expect(await queued()).toContain(caseId);

    // The same work is owed again, hours later and not before.
    const retries = (await outboxEvents.find({ type: 'case.ready_for_review' })).filter(
      (event) => event.payload.caseId === caseId && event.status === 'pending',
    );
    expect(retries).toHaveLength(1);
    expect(retries[0]?.availableAt.getTime()).toBeGreaterThan(Date.now() + 5 * 60 * 60 * 1000);

    await createReviewerPool(axes('unjuried').family, 3, [axes('unjuried').language]);
    const due = new Date((retries[0]?.availableAt.getTime() ?? 0) + 1000);
    while ((await runOnce(100, due)).claimed > 0) {
      /* drain */
    }

    expect(await assignments.find({ caseId })).toHaveLength(3);
    expect(await queued()).not.toContain(caseId);
  }, 60_000);
});
