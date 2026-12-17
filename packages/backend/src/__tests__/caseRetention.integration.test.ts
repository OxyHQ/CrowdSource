import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';

import { reviewerAxesFor } from './support/reviewerAxes';
import { stubOxySession } from './support/reviewers';

/**
 * Case content, review packages, evidence and votes are deleted seven months
 * after the person is notified of the decision, or 30 days after an appeal is
 * finally resolved when that is later (`modules/retention/`). What was decided
 * stays; what it was decided about does not.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

const { eq } = await import('drizzle-orm');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { insertCaseEvidenceFiles } = await import('../db/postgres/repositories/evidenceFiles');
const { caseEvidenceFiles } = await import('../db/postgres/schema/evidence');
const { createApp } = await import('../app');
const { assignments } = await import('../modules/sortition/assignment.collection');
const { sortitionDraws } = await import('../modules/sortition/draw.collection');
const { reviews } = await import('../modules/review/review.collection');
const { cases } = await import('../modules/cases/case.collection');
const { appeals } = await import('../modules/appeals/appeal.collection');
const { reports } = await import('../modules/ingestion/report.collection');
const { decisions } = await import('../modules/decision/decision.collection');
const { outboxEvents } = await import('../modules/outbox/outbox.collection');
const { registerOutboxWorkers } = await import('../modules/outbox/workers');
const { deleteCaseIfDue, rescheduleCaseRetention } = await import(
  '../modules/retention/caseRetention'
);
const { monthsAfter } = await import('../domain/calendar');
const { noticeDateOf } = await import('../domain/appealWindow');
const { markDecisionNotified } = await import('../modules/decision/decision.service');
const { recordDecisionNotified } = await import('../modules/webhooks/delivery.service');
const { handleCaseRetention } = await import('../modules/retention/retention.worker');
const { setControlCaseRateForTests } = await import('../modules/controls/controlCases');
const { countRetentionAcrossTenants } = await import('../modules/trust/crossTenantReads');
const { createReviewerPool } = await import('./support/reviewers');
const { deliveryBody, drainUntil, provisionTenant, startDatabase, stopDatabase } = await import(
  './support/tenants'
);
const { ASSIGNMENT_TOKEN_HEADER } = await import('@crowdsource.you/contracts');

const app = createApp();
const axis = reviewerAxesFor(import.meta.url)('retained');
const MATERIAL = 'Words that must be gone seven months after they were decided.';
const DAY = 24 * 60 * 60 * 1000;

let tenant: Awaited<ReturnType<typeof provisionTenant>>;
let pool: Awaited<ReturnType<typeof createReviewerPool>>;
let caseId: string;
let delivery: ReturnType<typeof deliveryBody>;

const asUser = (oxyUserId: string) => ({ 'x-test-oxy-user': oxyUserId });
const asApplication = () => ({ Authorization: `Bearer ${tenant.token}` });

function deliver(body: typeof delivery) {
  return request(app)
    .post('/v1/reports')
    .set(asApplication())
    .set('Idempotency-Key', body.externalReportId)
    .send(body);
}

beforeAll(async () => {
  await startDatabase();
  registerOutboxWorkers();
  setControlCaseRateForTests(0);
  tenant = await provisionTenant([
    'crowdsource:reports:write',
    'crowdsource:reports:read',
    'crowdsource:cases:read',
    'crowdsource:appeals:write',
  ]);
  pool = await createReviewerPool(axis.family, 3, [axis.language]);

  delivery = deliveryBody(tenant, `retained-${randomUUID()}`, {
    allegationCode: 'integrity.scam',
    language: axis.language,
    text: MATERIAL,
  });
  const accepted = await deliver(delivery);
  expect(accepted.status).toBe(202);
  caseId = accepted.body.caseId;
  await drainUntil(async () => (await assignments.find({ caseId })).length === 3, 'a panel');

  for (const juror of pool) {
    const issued = await request(app)
      .post('/v1/reviewer/assignments/next')
      .set(asUser(juror.oxyUserId));
    expect(issued.status).toBe(200);
    const vote = await request(app)
      .post(`/v1/reviewer/assignments/${issued.body.assignmentId}/reviews`)
      .set(asUser(juror.oxyUserId))
      .set(ASSIGNMENT_TOKEN_HEADER, issued.body.token)
      .send({
        // An outcome that carries a consequence, so the author may appeal it.
        outcome: 'insufficient_context',
        contextSufficiency: 'insufficient',
        findings: [],
        recommendedActions: [],
        notes: 'A juror note.',
      });
    expect(vote.status).toBe(201);
  }
  await drainUntil(
    async () => (await decisions.find(tenant.tenant, { caseId })).length > 0,
    'a decision',
  );
}, 120_000);

afterAll(async () => {
  setControlCaseRateForTests(null);
  await stopDatabase();
});

describe('a decided case', () => {
  it('owes its deletion seven months after the decision, and not a moment sooner', async () => {
    const [decision] = await decisions.find(tenant.tenant, { caseId });
    const noticedAt = decision?.publishedAt as Date;
    const due = (await outboxEvents.find({ type: 'case.retention_due' })).filter(
      (event) => event.payload.caseId === caseId,
    );

    expect(due).toHaveLength(1);
    expect(due[0]?.availableAt.getTime()).toBe(monthsAfter(noticedAt, 7).getTime());
    expect(due[0]?.status).toBe('pending');
    // The row's own handler, before its time, leaves everything.
    await handleCaseRetention(due[0] as NonNullable<(typeof due)[0]>);
    expect((await cases.findOne(tenant.tenant, { caseId }))?.contentDeletedAt ?? null).toBeNull();
    // Not after 30 days, not after six months (the appeal window), not a moment before seven.
    for (const early of [
      new Date(noticedAt.getTime() + 31 * DAY),
      monthsAfter(noticedAt, 6),
      new Date(monthsAfter(noticedAt, 7).getTime() - 1),
    ]) {
      expect(await deleteCaseIfDue(tenant.tenant, caseId, early)).toBe('not_yet');
    }
  });

  it('owes its deletion again, at the true date, when a row written with the old period fires early', async () => {
    const [decision] = await decisions.find(tenant.tenant, { caseId });
    const due = monthsAfter(decision?.publishedAt as Date, 7);
    const before = (await outboxEvents.find({ type: 'case.retention_due' })).filter(
      (event) => event.payload.caseId === caseId,
    ).length;

    expect(await rescheduleCaseRetention(tenant.tenant, caseId, new Date())).toEqual(due);

    const after = (await outboxEvents.find({ type: 'case.retention_due' })).filter(
      (event) => event.payload.caseId === caseId,
    );
    expect(after).toHaveLength(before + 1);
    expect(after.some((event) => event.availableAt.getTime() === due.getTime())).toBe(true);
    // Once it is due, nothing more is owed.
    expect(await rescheduleCaseRetention(tenant.tenant, caseId, due)).toBeNull();
  });

  it('counts from when the application was told once that is recorded, and owes the later date', async () => {
    // The person is notified by the application after `case.decided` reaches it, which a
    // retried delivery can delay: the row written at publication then fires too early.
    const [decision] = await decisions.find(tenant.tenant, { caseId });
    const toldAt = new Date((decision?.publishedAt.getTime() ?? 0) + 20 * 60 * 60 * 1000);

    expect(await markDecisionNotified(tenant.tenant, decision?.decisionId as string, toldAt)).toBe(
      1,
    );
    // Set once: a second acknowledgement moves nothing.
    expect(
      await markDecisionNotified(
        tenant.tenant,
        decision?.decisionId as string,
        new Date(toldAt.getTime() + DAY),
      ),
    ).toBe(0);
    const [after] = await decisions.find(tenant.tenant, { caseId });
    expect(after?.notifiedAt?.getTime()).toBe(toldAt.getTime());

    const publishedDue = monthsAfter(decision?.publishedAt as Date, 7);
    expect(await deleteCaseIfDue(tenant.tenant, caseId, publishedDue)).toBe('not_yet');
    expect(await rescheduleCaseRetention(tenant.tenant, caseId, publishedDue)).toEqual(
      monthsAfter(toldAt, 7),
    );
  });

  it('records when the application was told from the delivery that said so, and ignores a body it cannot read', async () => {
    // What `recordAttempt` calls for an acknowledged `case.decided`: the body names the decision.
    const [decision] = await decisions.find(tenant.tenant, { caseId });
    const delivery = (body: string) =>
      ({ deliveryId: 'wd_test', eventId: 'evt_test', body }) as never;
    const told = new Date((decision?.publishedAt.getTime() ?? 0) + 3 * 60 * 60 * 1000);
    // Already set by the previous test, so this acknowledgement moves nothing.
    await recordDecisionNotified(
      tenant.tenant,
      delivery(JSON.stringify({ data: { decision: { id: decision?.decisionId } } })),
      new Date(told.getTime() + DAY),
    );
    const [kept] = await decisions.find(tenant.tenant, { caseId });
    expect(kept?.notifiedAt?.getTime()).toBeGreaterThan(told.getTime() - 1);
    expect(kept?.notifiedAt?.getTime()).not.toBe(told.getTime() + DAY);
    // A body that is not JSON, or names no decision, records nothing and does not throw.
    await recordDecisionNotified(tenant.tenant, delivery('not json'), told);
    await recordDecisionNotified(tenant.tenant, delivery(JSON.stringify({ data: {} })), told);
    const [after] = await decisions.find(tenant.tenant, { caseId });
    expect(after?.notifiedAt?.getTime()).toBe(kept?.notifiedAt?.getTime());
  });

  it('loses its content and its votes, and keeps what was decided', async () => {
    const [before] = await decisions.find(tenant.tenant, { caseId });
    const at = monthsAfter(noticeDateOf(before as NonNullable<typeof before>), 7);
    const fileId = `file_${randomUUID()}`;
    await getPostgresDatabase().transaction((tx) =>
      insertCaseEvidenceFiles(tx, { ...tenant.tenant, caseId, fileIds: [fileId], now: new Date() }),
    );

    expect(await deleteCaseIfDue(tenant.tenant, caseId, at)).toBe('deleted');

    // The hold on the evidence file is released at Oxy by the reference worker.
    const held = await getPostgresDatabase()
      .select({ state: caseEvidenceFiles.referenceState })
      .from(caseEvidenceFiles)
      .where(eq(caseEvidenceFiles.fileId, fileId));
    expect(held).toEqual([{ state: 'removal_pending' }]);

    expect(await reviews.find({ caseId })).toEqual([]);
    expect(await assignments.find({ caseId })).toEqual([]);
    expect(await sortitionDraws.find({ caseId })).toEqual([]);
    const stored = await cases.findOne(tenant.tenant, { caseId });
    const received = await reports.find(tenant.tenant, { caseId });
    expect(JSON.stringify({ stored, received })).not.toContain(MATERIAL);
    expect(stored?.reporterFingerprints).toEqual([]);

    const [after] = await decisions.find(tenant.tenant, { caseId });
    expect(after?.agreeingReviewerIds).toEqual([]);
    expect(after?.outcome).toBe(before?.outcome as 'insufficient_context');
    expect(after?.findings).toEqual(before?.findings as []);

    const read = await request(app).get(`/v1/cases/${caseId}`).set(asApplication());
    expect(read.status).toBe(200);
    const published = await request(app)
      .get(`/v1/decisions/${after?.decisionId}`)
      .set(asApplication());
    expect(published.status).toBe(200);
  });

  it('is deleted once, however often the work is redelivered', async () => {
    expect(await deleteCaseIfDue(tenant.tenant, caseId, new Date(Date.now() + 60 * DAY))).toBe(
      'nothing_to_delete',
    );
  });

  it('is still appealed within six months of notice, and resolved for the author, once its content is gone', async () => {
    // The content was deleted early (here, past the seven months it is normally kept, but
    // the same holds for a case purged under the old 30-day rule or by an erasure). The
    // appeal is accepted, not refused with a 409, and since no jury can read what is gone
    // it is resolved in the author's favour through the ordinary appeal path.
    const [first] = await decisions.find(tenant.tenant, { caseId });
    const filed = await request(app)
      .post(`/v1/cases/${caseId}/appeals`)
      .set(asApplication())
      .set('Idempotency-Key', `purged-${randomUUID()}`)
      .send({ appellantExternalPrincipalId: 'user_author', reason: 'context_missing' });
    expect(filed.status).toBe(201);

    await drainUntil(
      async () => (await decisions.find(tenant.tenant, { caseId })).length === 2,
      'the appeal resolved without a jury',
    );
    const history = await decisions.find(tenant.tenant, { caseId });
    const resolved = history.find((entry) => entry.revision === 2);
    expect(resolved).toMatchObject({
      outcome: 'no_violation',
      supersedesDecisionId: first?.decisionId,
      confidence: 0,
      findings: [],
      jury: { size: 0, decisiveVotes: 0, winningVotes: 0, agreement: 0 },
    });
    expect(history.find((entry) => entry.revision === 1)?.status).toBe('superseded');

    // The application is told as for any successful appeal, and the appellant is not kept.
    const events = (await outboxEvents.find({})).filter((event) => event.payload.caseId === caseId);
    expect(events.some((event) => event.type === 'appeal.decided')).toBe(true);
    expect(events.some((event) => event.type === 'decision.corrected')).toBe(true);
    const [stored] = await appeals.find(tenant.tenant, { caseId });
    expect(stored?.authorContext).toBeNull();
    expect(stored?.appellantExternalPrincipalId).toBe('deleted');
    expect((await cases.findOne(tenant.tenant, { caseId }))?.currentRevision).toBe(2);
  });

  it('still answers a redelivered report, and a new one opens a new case', async () => {
    const replay = await deliver(delivery);
    expect(replay.status).toBeLessThan(300);
    expect(replay.body.caseId).toBe(caseId);

    const fresh = await deliver(
      deliveryBody(tenant, `retained-again-${randomUUID()}`, {
        allegationCode: 'integrity.scam',
        language: axis.language,
        text: MATERIAL,
      }),
    );
    expect(fresh.status).toBe(202);
    expect(fresh.body.caseId).not.toBe(caseId);
  });

  it('is counted for Trust & Safety as scalars', async () => {
    const counts = await countRetentionAcrossTenants(monthsAfter(new Date(), 9));
    expect(counts.deleted).toBeGreaterThanOrEqual(1);
    expect(counts.overdue).toBeGreaterThanOrEqual(1);
    expect((await countRetentionAcrossTenants()).overdue).toBe(0);
  });
});
