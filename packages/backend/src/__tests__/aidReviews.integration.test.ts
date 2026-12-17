import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { noticeDateOf } from '../domain/appealWindow';
import { monthsAfter } from '../domain/calendar';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';

import { reviewerAxesFor } from './support/reviewerAxes';
import { stubOxySession } from './support/reviewers';

/**
 * Aid reviews end to end (`modules/aid/`): opened for the applicant after their
 * consent, judged by five who see only the material, decided by three, appealed
 * to five others, and never touching Ethos.
 *
 * Oxy's check that a service may act for somebody is stubbed here from headers;
 * `oxyApplicationAuth.integration.test.ts` runs the real middleware.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));
const actualAuth = await import('../modules/tenancy/oxyApplicationAuth');
const fakeServiceToken: RequestHandler = (req, _res, next) => {
  const actingFor = req.get('x-test-acting-for');
  Object.assign(req, {
    serviceApp: {
      appId: req.get('x-test-app'),
      credentialId: 'wl_test',
      authority: req.get('x-test-authority') ?? 'first_party',
      scopes: [],
    },
    ...(actingFor ? { serviceActingAs: { userId: actingFor, authority: 'first_party' } } : {}),
  });
  next();
};
mock.module('../modules/tenancy/oxyApplicationAuth', () => ({
  ...actualAuth,
  verifyOxyApplication: fakeServiceToken,
}));

const { createApp } = await import('../app');
const { applications } = await import('../modules/tenancy/tenancy.collections');
const { registerOutboxWorkers } = await import('../modules/outbox/workers');
const { drainOutbox } = await import('../modules/outbox/outbox.dispatcher');
const { getPostgresDatabase } = await import('../db/postgres/database');
const { listAidAssignments } = await import('../db/postgres/repositories/aidJury');
const { createReviewerPool, createReviewer } = await import('./support/reviewers');
const { applySettings, clearSettings } = await import('./support/ethos');
const { webhookDeliveries } = await import('../modules/webhooks/webhook.collections');
const { countAidBallots } = await import('../modules/aid/aidDecision.service');
const { expireDueAidAssignments } = await import('../modules/aid/aidJury.service');
const { oxyJurorIdentities } = await import('./support/jurorIdentity');
const { deleteAidReviewIfDue, rescheduleAidRetention } = await import(
  '../modules/aid/aidRetention'
);
const { outboxEvents } = await import('../modules/outbox/outbox.collection');
const { findAidReview, listAidDecisions, markAidDecisionNotified } = await import(
  '../db/postgres/repositories/scoped/aid'
);
const { withTenant } = await import('../db/postgres/withTenant');
const { handleAidRetention } = await import('../modules/aid/aid.worker');
const { provisionTenant, startDatabase, stopDatabase } = await import('./support/tenants');
const {
  AidAssignmentPackageSchema,
  AidReviewSchema,
  ASSIGNMENT_TOKEN_HEADER,
  IssuedAidAssignmentPackageSchema,
} = await import('@crowdsource.you/contracts');

const app = createApp();
const axis = reviewerAxesFor(import.meta.url)('aid');
const applicant = `oxy_applicant_${randomUUID()}`;
const appId = `oxy-aid-${randomUUID()}`;

let tenant: Awaited<ReturnType<typeof provisionTenant>>;
let pool: Awaited<ReturnType<typeof createReviewerPool>>;

const asService = (actingFor: string | null = applicant, authority = 'first_party') => ({
  Authorization: 'Bearer header.claims.signature',
  'x-test-app': appId,
  'x-test-authority': authority,
  ...(actingFor ? { 'x-test-acting-for': actingFor } : {}),
});
const asReviewer = (oxyUserId: string) => ({ 'x-test-oxy-user': oxyUserId });

async function consent(person = applicant): Promise<string> {
  const response = await request(app)
    .post('/v1/aid-reviews/consents')
    .set(asService(person))
    .send({ consentVersion: '1', accepted: true });
  expect(response.status).toBe(201);
  return response.body.consentId;
}

function body(consentId: string, externalReviewId = `aid_${randomUUID()}`) {
  return {
    externalReviewId,
    consentId,
    language: axis.language,
    denial: { reason: 'The income was above the limit.' },
    criteria: [
      { ruleId: 'income', text: 'Income under the monthly limit.' },
      { ruleId: 'residence', text: 'Living in the area served.' },
    ],
    activity: [{ activityId: 'job', description: 'Lost the job in March.' }],
  };
}

async function ethosRows(): Promise<number> {
  let total = 0;
  for (const table of [
    'ethos_transactions',
    'ethos_balances',
    'ethos_subjects',
    'ethos_conduct_effects',
  ]) {
    const rows = (await getPostgresDatabase().execute(
      sql.raw(`select count(*)::integer as count from ${table}`),
    )) as unknown as { count: number }[];
    total += rows[0]?.count ?? 0;
  }
  return total;
}

async function drain(times = 5): Promise<void> {
  for (let pass = 0; pass < times; pass += 1) await drainOutbox();
}

async function panelOf(aidReviewId: string, revision: number) {
  await drain();
  return (await listAidAssignments(getPostgresDatabase(), aidReviewId)).filter(
    (seat) => seat.revision === revision,
  );
}

const jurorOf = (reviewerId: string) => {
  const juror = pool.find((entry) => entry.reviewerId === reviewerId);
  if (!juror) throw new Error('drawn from outside this pool');
  return juror;
};

type Position = 'uphold_denial' | 'overturn_denial' | 'insufficient_information';

async function vote(reviewerId: string, position: Position) {
  const juror = jurorOf(reviewerId);
  const issued = await request(app)
    .post('/v1/reviewer/aid-assignments/next')
    .set(asReviewer(juror.oxyUserId));
  expect(issued.status).toBe(200);
  const response = await request(app)
    .post(`/v1/reviewer/aid-assignments/${issued.body.assignmentId}/votes`)
    .set(asReviewer(juror.oxyUserId))
    .set(ASSIGNMENT_TOKEN_HEADER, issued.body.token)
    .send({
      position,
      criteria: [
        { ruleId: 'income', finding: position === 'overturn_denial' ? 'met' : 'not_met' },
        { ruleId: 'residence', finding: 'met' },
      ],
    });
  expect(response.status).toBe(204);
  return issued.body;
}

let rowsBefore = 0;

beforeAll(async () => {
  await startDatabase();
  registerOutboxWorkers();
  tenant = await provisionTenant(['crowdsource:webhooks:manage', 'crowdsource:reports:write']);
  await applications.updateOne(
    { applicationId: tenant.applicationId },
    { oxyApplicationId: appId },
  );
  pool = await createReviewerPool(axis.family, 14, [axis.language]);
  // Scoring on: if anything connected aid to the ledger, it would write.
  await applySettings({ nextCatalogEffectiveFrom: new Date('2026-01-01T00:00:00.000Z') });
  rowsBefore = await ethosRows();
}, 120_000);

afterAll(async () => {
  await clearSettings();
  await stopDatabase();
});

describe('who may open an aid review', () => {
  it('is only an Oxy service acting for the applicant', async () => {
    const refusals = [
      asService(null),
      asService(applicant, 'external'),
      { Authorization: `Bearer ${tenant.token}` },
    ];
    for (const headers of refusals) {
      const response = await request(app)
        .post('/v1/aid-reviews/consents')
        .set(headers)
        .send({ consentVersion: '1', accepted: true });
      expect(response.status).toBe(403);
    }
    expect((await request(app).post('/v1/aid-reviews/consents').send({})).status).toBe(401);
  });

  it('needs the applicant’s own consent first, spent once', async () => {
    const none = await request(app)
      .post('/v1/aid-reviews')
      .set(asService())
      .send(body('adc_00000000000000000000000000000000'));
    expect(none.status).toBe(422);

    const someoneElse = await consent(`oxy_other_${randomUUID()}`);
    const borrowed = await request(app)
      .post('/v1/aid-reviews')
      .set(asService())
      .send(body(someoneElse));
    expect(borrowed.status).toBe(422);

    // A retried consent is the same one.
    expect(await consent()).toBe(await consent());
  });

  it('refuses a name or a figure anywhere in the material', async () => {
    const consentId = await consent();
    for (const extra of [{ name: 'A' }, { trustTier: 'trusted' }, { ethos: 4 }]) {
      const response = await request(app)
        .post('/v1/aid-reviews')
        .set(asService())
        .send({ ...body(consentId), ...extra });
      expect(response.status).toBe(400);
    }
  });
});

describe('an aid review', () => {
  let aidReviewId = '';
  let firstJury: string[] = [];

  it('is judged by five who see the material and nothing about the person', async () => {
    // The applicant is also a reviewer, and must never sit on their own review.
    const self = await createReviewer({ family: axis.family, languages: [axis.language] });
    const { reviewerProfiles } = await import('../modules/reviewer/reviewer.collection');
    await reviewerProfiles.updateOne({ reviewerId: self.reviewerId }, { oxyUserId: applicant });

    const endpoint = await request(app)
      .post('/v1/webhook-endpoints')
      .set('Authorization', `Bearer ${tenant.token}`)
      .send({ url: 'https://example.com/aid', eventTypes: ['aid_review.decided'] });
    expect(endpoint.status).toBe(201);

    const consentId = await consent();
    const request_ = body(consentId, 'aid_first');
    const opened = await request(app).post('/v1/aid-reviews').set(asService()).send(request_);
    expect(opened.status).toBe(201);
    expect(AidReviewSchema.parse(opened.body).status).toBe('in_review');
    aidReviewId = opened.body.aidReviewId;

    const replayed = await request(app).post('/v1/aid-reviews').set(asService()).send(request_);
    expect(replayed.status).toBe(200);
    expect(replayed.body.aidReviewId).toBe(aidReviewId);
    const changed = await request(app)
      .post('/v1/aid-reviews')
      .set(asService())
      .send({ ...request_, denial: { reason: 'Something else.' } });
    expect(changed.status).toBe(409);

    const seats = await panelOf(aidReviewId, 1);
    expect(seats).toHaveLength(5);
    firstJury = seats.map((seat) => seat.reviewerId);
    expect(firstJury).not.toContain(self.reviewerId);

    const positions: Position[] = [
      'overturn_denial',
      'overturn_denial',
      'overturn_denial',
      'uphold_denial',
    ];
    for (const [index, position] of positions.entries()) {
      const issued = await vote(firstJury[index] as string, position);
      const parsed = IssuedAidAssignmentPackageSchema.parse(issued);
      expect(parsed.denial.reason).toBe(request_.denial.reason);
      expect(JSON.stringify(issued)).not.toContain(applicant);
      expect(JSON.stringify(issued)).not.toContain(aidReviewId);
      expect(Object.keys(AidAssignmentPackageSchema.shape)).not.toContain('applicantUserId');
    }

    // Three agree already, and nothing is decided until all five have voted.
    await drain();
    const waiting = await request(app).get(`/v1/aid-reviews/${aidReviewId}`).set(asService());
    expect(waiting.body.status).toBe('in_review');
    expect(waiting.body.decision).toBeUndefined();

    await vote(firstJury[4] as string, 'uphold_denial');
    await drain();
    const decided = await request(app).get(`/v1/aid-reviews/${aidReviewId}`).set(asService());
    expect(decided.body.decision).toMatchObject({
      revision: 1,
      outcome: 'denial_overturned',
      statement: {
        panelSize: 5,
        agreeingVotes: 3,
        criteria: [
          { ruleId: 'income', finding: 'met' },
          { ruleId: 'residence', finding: 'met' },
        ],
      },
    });
    expect(decided.body.decision.statement.summary).toContain('3 of 5');
    // Six calendar months from the decision (Oxy Terms §9.1), not thirty days.
    const appealableUntil = Date.parse(decided.body.appealableUntil);
    expect(appealableUntil).toBeGreaterThan(Date.now() + 180 * 24 * 60 * 60 * 1000);
    expect(appealableUntil).toBeLessThanOrEqual(monthsAfter(new Date(), 6).getTime());
    expect(
      await webhookDeliveries.countDocuments({
        applicationId: tenant.applicationId,
        eventType: 'aid_review.decided',
      }),
    ).toBe(1);

    const stranger = await request(app)
      .get(`/v1/aid-reviews/${aidReviewId}`)
      .set(asService(`oxy_other_${randomUUID()}`));
    expect(stranger.status).toBe(404);
  }, 120_000);

  it('is appealed to a new five, and says so when they cannot agree', async () => {
    const appealed = await request(app)
      .post(`/v1/aid-reviews/${aidReviewId}/appeal`)
      .set(asService())
      .send({ statement: 'The income was from before I lost the job.' });
    expect(appealed.status).toBe(200);
    expect(appealed.body).toMatchObject({ revision: 2, status: 'in_review' });
    expect(appealed.body.decision).toBeUndefined();

    const seats = await panelOf(aidReviewId, 2);
    expect(seats).toHaveLength(5);
    const secondJury = seats.map((seat) => seat.reviewerId);
    for (const reviewerId of secondJury) expect(firstJury).not.toContain(reviewerId);

    const positions: Position[] = [
      'overturn_denial',
      'overturn_denial',
      'uphold_denial',
      'uphold_denial',
      'insufficient_information',
    ];
    for (const [index, position] of positions.entries()) {
      const issued = await vote(secondJury[index] as string, position);
      expect(issued.applicantStatement).toContain('before I lost the job');
    }
    await drain();

    const final = await request(app).get(`/v1/aid-reviews/${aidReviewId}`).set(asService());
    // Never read as the denial having been upheld.
    expect(final.body.decision).toMatchObject({ revision: 2, outcome: 'inconclusive' });
    expect(final.body.decision.statement.summary).toContain('neither upheld nor overturned');
    expect(final.body.appealableUntil).toBeUndefined();

    // One appeal: a second one changes nothing.
    const again = await request(app)
      .post(`/v1/aid-reviews/${aidReviewId}/appeal`)
      .set(asService())
      .send({});
    expect(again.body.revision).toBe(2);
  }, 120_000);

  it('deletes the material and the votes seven months on, keeping the outcome', async () => {
    const context = tenant.tenant;
    // Both revisions scheduled it, in the transaction that published them.
    const scheduled = await outboxEvents.find({ type: 'aid_review.retention_due' });
    expect(scheduled.filter((event) => event.payload.aidReviewId === aidReviewId)).toHaveLength(2);

    // A refused applicant can appeal for six months, so nothing goes before seven.
    const [first] = await withTenant(getPostgresDatabase(), context, (tx) =>
      listAidDecisions(tx, aidReviewId),
    );
    const sevenMonths = monthsAfter(noticeDateOf(first as NonNullable<typeof first>), 7);
    expect(
      scheduled.filter((event) => event.payload.aidReviewId === aidReviewId)[0]?.availableAt,
    ).toEqual(sevenMonths);

    // The row's own handler, before its time, leaves everything.
    const [row] = scheduled.filter((event) => event.payload.aidReviewId === aidReviewId);
    await handleAidRetention(row as NonNullable<typeof row>);
    expect(await deleteAidReviewIfDue(context, aidReviewId)).toBe('not_yet');
    for (const early of [
      new Date(Date.now() + 31 * 24 * 60 * 60 * 1000),
      monthsAfter(noticeDateOf(first as NonNullable<typeof first>), 6),
      new Date(sevenMonths.getTime() - 1),
    ]) {
      expect(await deleteAidReviewIfDue(context, aidReviewId, early)).toBe('not_yet');
    }
    const later = sevenMonths;
    expect(await deleteAidReviewIfDue(context, aidReviewId, later)).toBe('deleted');
    expect(await deleteAidReviewIfDue(context, aidReviewId, later)).toBe('nothing_to_delete');

    expect(await listAidAssignments(getPostgresDatabase(), aidReviewId)).toEqual([]);
    const stored = (await withTenant(getPostgresDatabase(), context, (tx) =>
      findAidReview(tx, aidReviewId),
    )) as NonNullable<Awaited<ReturnType<typeof findAidReview>>>;
    expect(JSON.stringify(stored)).not.toContain('lost the job');
    expect(stored.appealStatement).toBeNull();

    const kept = await request(app).get(`/v1/aid-reviews/${aidReviewId}`).set(asService());
    expect(kept.status).toBe(200);
    expect(kept.body.decision).toMatchObject({ revision: 2, outcome: 'inconclusive' });
  });

  it('never touched Ethos, with scoring on', async () => {
    await drain();
    expect(await ethosRows()).toBe(rowsBefore);
  });
});

describe('an aid appeal after the content is gone', () => {
  const person = `oxy_applicant_${randomUUID()}`;
  let aidReviewId = '';

  async function voteAs(reviewerId: string, position: Position) {
    // The seat may be a reviewer outside this file's pool (the earlier applicant).
    const { reviewerProfiles } = await import('../modules/reviewer/reviewer.collection');
    const profile = await reviewerProfiles.findOne({ reviewerId });
    if (!profile) throw new Error(`no profile for ${reviewerId}`);
    const issued = await request(app)
      .post('/v1/reviewer/aid-assignments/next')
      .set(asReviewer(profile.oxyUserId));
    expect(issued.status).toBe(200);
    const response = await request(app)
      .post(`/v1/reviewer/aid-assignments/${issued.body.assignmentId}/votes`)
      .set(asReviewer(profile.oxyUserId))
      .set(ASSIGNMENT_TOKEN_HEADER, issued.body.token)
      .send({
        position,
        criteria: [
          { ruleId: 'income', finding: 'not_met' },
          { ruleId: 'residence', finding: 'met' },
        ],
      });
    expect(response.status).toBe(204);
  }

  it('is accepted within six months and resolved for the applicant, keeping no statement', async () => {
    const opened = await request(app)
      .post('/v1/aid-reviews')
      .set(asService(person))
      .send(body(await consent(person)));
    expect(opened.status).toBe(201);
    aidReviewId = opened.body.aidReviewId;
    for (const seat of await panelOf(aidReviewId, 1))
      await voteAs(seat.reviewerId, 'uphold_denial');
    await drain();
    const decided = await request(app).get(`/v1/aid-reviews/${aidReviewId}`).set(asService(person));
    expect(decided.body.decision).toMatchObject({ revision: 1, outcome: 'denial_upheld' });

    // Purged early (the old 30-day period, or an erasure): there is nothing left to read.
    const [first] = await withTenant(getPostgresDatabase(), tenant.tenant, (tx) =>
      listAidDecisions(tx, aidReviewId),
    );
    expect(
      await deleteAidReviewIfDue(
        tenant.tenant,
        aidReviewId,
        monthsAfter(noticeDateOf(first as NonNullable<typeof first>), 8),
      ),
    ).toBe('deleted');

    // Within the six months it is NOT refused for that: a refusal would deny the right.
    const appealed = await request(app)
      .post(`/v1/aid-reviews/${aidReviewId}/appeal`)
      .set(asService(person))
      .send({ statement: 'The income was from before I lost the job.' });
    expect(appealed.status).toBe(200);
    expect(appealed.body).toMatchObject({ revision: 2 });
    await drain();

    // No jury could read it, so it is resolved in the applicant's favour, and says so.
    const final = await request(app).get(`/v1/aid-reviews/${aidReviewId}`).set(asService(person));
    expect(final.body.status).toBe('decided');
    expect(final.body.decision).toMatchObject({
      revision: 2,
      outcome: 'denial_overturned',
      statement: { panelSize: 0, agreeingVotes: 0, criteria: [] },
    });
    expect(AidReviewSchema.parse(final.body).decision?.statement.panelSize).toBe(0);
    const stored = (await withTenant(getPostgresDatabase(), tenant.tenant, (tx) =>
      findAidReview(tx, aidReviewId),
    )) as NonNullable<Awaited<ReturnType<typeof findAidReview>>>;
    expect(stored.appealStatement).toBeNull();
    // The application is told, as for any decision.
    const decisions = (await outboxEvents.find({ type: 'aid_review.decided' })).filter(
      (event) => event.payload.aidReviewId === aidReviewId,
    );
    expect(decisions).toHaveLength(2);
  }, 120_000);

  it('is refused only more than six months after notice', async () => {
    const other = `oxy_applicant_${randomUUID()}`;
    const opened = await request(app)
      .post('/v1/aid-reviews')
      .set(asService(other))
      .send(body(await consent(other)));
    const id: string = opened.body.aidReviewId;
    for (const seat of await panelOf(id, 1)) await voteAs(seat.reviewerId, 'uphold_denial');
    await drain();
    const [first] = await withTenant(getPostgresDatabase(), tenant.tenant, (tx) =>
      listAidDecisions(tx, id),
    );
    const { appealAidReview } = await import('../modules/aid/aidReview.service');
    const published = (first as NonNullable<typeof first>).publishedAt;

    // The applicant counts as notified when the application acknowledged being told, which
    // can be after publication: the appeal window and the retention both count from then.
    const told = new Date(published.getTime() + 20 * 60 * 60 * 1000);
    expect(
      await withTenant(getPostgresDatabase(), tenant.tenant, (tx) =>
        markAidDecisionNotified(tx, id, 1, told),
      ),
    ).toBe(true);
    expect(
      await withTenant(getPostgresDatabase(), tenant.tenant, (tx) =>
        markAidDecisionNotified(tx, id, 1, new Date(told.getTime() + 1000)),
      ),
    ).toBe(false);
    // The delivery hook reads the review and revision from the body, ignores one it cannot read,
    // and moves nothing once it is set.
    const { recordAidDecisionNotified } = await import('../modules/webhooks/delivery.service');
    const delivery = (text: string) =>
      ({ deliveryId: 'wd_test', eventId: 'evt_test', body: text }) as never;
    await recordAidDecisionNotified(
      tenant.tenant,
      delivery(JSON.stringify({ data: { aidReviewId: id, decision: { revision: 1 } } })),
      new Date(told.getTime() + 86_400_000),
    );
    await recordAidDecisionNotified(tenant.tenant, delivery('not json'), told);
    await recordAidDecisionNotified(tenant.tenant, delivery(JSON.stringify({ data: {} })), told);
    const [stillTold] = await withTenant(getPostgresDatabase(), tenant.tenant, (tx) =>
      listAidDecisions(tx, id),
    );
    expect(stillTold?.notifiedAt?.getTime()).toBe(told.getTime());
    const publishedDue = monthsAfter(published, 7);
    expect(await deleteAidReviewIfDue(tenant.tenant, id, publishedDue)).toBe('not_yet');
    expect(await rescheduleAidRetention(tenant.tenant, id, publishedDue)).toEqual(
      monthsAfter(told, 7),
    );

    const late = new Date(monthsAfter(told, 6).getTime() + 1);
    await expect(
      appealAidReview({ context: tenant.tenant, applicantUserId: other }, id, {}, late),
    ).rejects.toMatchObject({ status: 409 });
  }, 120_000);

  it('moves a deletion owed to the new date and never to an earlier one (migration 0043)', async () => {
    const owed = (await outboxEvents.find({ type: 'aid_review.retention_due' })).filter(
      (event) => event.payload.aidReviewId === aidReviewId,
    );
    expect(owed.length).toBeGreaterThanOrEqual(2);
    const [first] = await withTenant(getPostgresDatabase(), tenant.tenant, (tx) =>
      listAidDecisions(tx, aidReviewId),
    );
    const published = (first as NonNullable<typeof first>).publishedAt;
    const old = new Date(published.getTime() + 30 * 24 * 60 * 60 * 1000);
    const far = monthsAfter(published, 36);
    const set = (eventId: string, at: Date) =>
      getPostgresDatabase().execute(
        sql`update outbox_events set available_at = ${at.toISOString()}::timestamptz, status = 'pending' where event_id = ${eventId}`,
      );
    await set(owed[0]?.eventId as string, old);
    await set(owed[1]?.eventId as string, far);

    const migration = readFileSync(
      path.join(
        __dirname,
        '..',
        'db',
        'postgres',
        'migrations',
        '0043_aid_retention_user_affecting.sql',
      ),
      'utf8',
    );
    const update = migration
      .split('--> statement-breakpoint')
      .find((part) => part.includes('UPDATE "outbox_events"')) as string;
    // The migration runs as the owner in production; the test role is bound by row-level
    // security, so it runs in this tenant, whose rows are the ones set up above.
    await withTenant(getPostgresDatabase(), tenant.tenant, (tx) => tx.execute(sql.raw(update)));

    const after = (await outboxEvents.find({ type: 'aid_review.retention_due' })).filter(
      (event) => event.payload.aidReviewId === aidReviewId,
    );
    const at = (eventId: string) =>
      after.find((event) => event.eventId === eventId)?.availableAt as Date;
    // The row dated by the old period is moved to the new one: later, never earlier.
    expect(at(owed[0]?.eventId as string).getTime()).toBe(monthsAfter(published, 7).getTime());
    expect(at(owed[0]?.eventId as string).getTime()).toBeGreaterThan(old.getTime());
    // A row already due later is left alone.
    expect(at(owed[1]?.eventId as string).getTime()).toBe(far.getTime());
    // Idempotent: a second run moves nothing.
    // The migration runs as the owner in production; the test role is bound by row-level
    // security, so it runs in this tenant, whose rows are the ones set up above.
    await withTenant(getPostgresDatabase(), tenant.tenant, (tx) => tx.execute(sql.raw(update)));
    const again = (await outboxEvents.find({ type: 'aid_review.retention_due' })).filter(
      (event) => event.payload.aidReviewId === aidReviewId,
    );
    expect(again.map((event) => event.availableAt.getTime()).sort()).toEqual(
      after.map((event) => event.availableAt.getTime()).sort(),
    );
  });

  it('owes the deletion again at the true date when a row fires early', async () => {
    const stored = (await withTenant(getPostgresDatabase(), tenant.tenant, (tx) =>
      findAidReview(tx, aidReviewId),
    )) as NonNullable<Awaited<ReturnType<typeof findAidReview>>>;
    // Already deleted: nothing is owed.
    expect(stored.contentDeletedAt).not.toBeNull();
    expect(await rescheduleAidRetention(tenant.tenant, aidReviewId)).toBeNull();
  });
});

describe('a seat on an aid jury that is left', () => {
  const serving = async (aidReviewId: string) =>
    (await panelOf(aidReviewId, 1)).filter((seat) =>
      ['offered', 'accepted', 'submitted'].includes(seat.status),
    );

  it('is drawn again, and a jury that cannot be filled waits', async () => {
    const person = `oxy_applicant_${randomUUID()}`;
    const opened = await request(app)
      .post('/v1/aid-reviews')
      .set(asService(person))
      .send(body(await consent(person)));
    expect(opened.status).toBe(201);
    const aidReviewId: string = opened.body.aidReviewId;
    // Only the seats this file can sign in as: the reviewer an earlier test made
    // to be the applicant is not in the pool, and may sit on another's review.
    const [first, second] = (await serving(aidReviewId)).filter((seat) =>
      pool.some((entry) => entry.reviewerId === seat.reviewerId),
    );
    const recusing = jurorOf(first?.reviewerId ?? '');

    const issued = await request(app)
      .post('/v1/reviewer/aid-assignments/next')
      .set(asReviewer(recusing.oxyUserId));
    expect(issued.status).toBe(200);
    const path = `/v1/reviewer/aid-assignments/${issued.body.assignmentId}`;
    const held = {
      ...asReviewer(recusing.oxyUserId),
      [ASSIGNMENT_TOKEN_HEADER]: issued.body.token,
    };
    expect((await request(app).get(path).set(held)).status).toBe(200);
    const recused = await request(app)
      .post(`${path}/recuse`)
      .set(held)
      .send({ reason: 'conflict_of_interest' });
    expect(recused.status).toBe(204);
    expect(await serving(aidReviewId)).toHaveLength(5);

    // Somebody who stops being eligible hands their seat back.
    const leaving = jurorOf(second?.reviewerId ?? '');
    oxyJurorIdentities.set(leaving.oxyUserId, { realPerson: true, ageBand: 'teen' });
    const refused = await request(app)
      .post('/v1/reviewer/aid-assignments/next')
      .set(asReviewer(leaving.oxyUserId));
    expect(refused.status).toBe(403);
    const afterRelease = await serving(aidReviewId);
    expect(afterRelease.map((seat) => seat.reviewerId)).not.toContain(second?.reviewerId);

    // Nobody answers in time. The first expiry still finds five new people; the
    // next does not, since nobody sits on one review twice.
    const inTime = () => new Date(Date.now() + 49 * 60 * 60 * 1000);
    expect(await expireDueAidAssignments(inTime())).toBeGreaterThanOrEqual(1);
    expect(await serving(aidReviewId)).toHaveLength(5);
    expect(await expireDueAidAssignments(inTime())).toBeGreaterThanOrEqual(1);
    expect((await serving(aidReviewId)).length).toBeLessThan(5);
    const waiting = (await outboxEvents.find({ type: 'aid_review.panel_needed' })).filter(
      (event) => event.payload.aidReviewId === aidReviewId && event.status === 'pending',
    );
    expect(waiting.length).toBeGreaterThanOrEqual(1);
    const read = await request(app).get(`/v1/aid-reviews/${aidReviewId}`).set(asService(person));
    expect(read.body.decision).toBeUndefined();
  }, 120_000);
});

describe('counting an aid jury', () => {
  const ballot = (position: Position) => ({ position, criteria: [] });

  it.each([
    [['uphold_denial', 'uphold_denial', 'uphold_denial'], 'denial_upheld'],
    [['overturn_denial', 'overturn_denial', 'overturn_denial'], 'denial_overturned'],
    [
      ['insufficient_information', 'insufficient_information', 'insufficient_information'],
      'insufficient_information',
    ],
    [['uphold_denial', 'uphold_denial', 'overturn_denial'], 'inconclusive'],
  ] as const)('decides %j with two others as %s', (three, outcome) => {
    const rest: Position[] =
      outcome === 'inconclusive'
        ? ['overturn_denial', 'insufficient_information']
        : ['uphold_denial', 'overturn_denial'];
    const filler = outcome === 'denial_upheld' ? ['overturn_denial', 'overturn_denial'] : rest;
    expect(countAidBallots([...three, ...(filler as Position[])].map(ballot), []).outcome).toBe(
      outcome,
    );
  });
});
