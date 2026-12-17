import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';

import { reviewerAxesFor } from './support/reviewerAxes';
import { stubOxySession } from './support/reviewers';

/**
 * Known-answer control cases in the live queue (§9.7, `modules/controls/`).
 *
 * The properties pinned: a juror cannot tell a control from a real case, a
 * control vote resolves and publishes nothing, it moves only that juror's
 * reliability and only at the weekly settlement, the answer is served to nobody
 * but Trust & Safety, and a real case moves nobody's reliability at all.
 */
const actualOxyServer = await import('@oxy.so/core/server');
mock.module('@oxy.so/core/server', () => ({
  ...actualOxyServer,
  createOptionalOxyAuth: () => stubOxySession(),
}));

const { createApp } = await import('../app');
const { assignments } = await import('../modules/sortition/assignment.collection');
const { reviewerProfiles } = await import('../modules/reviewer/reviewer.collection');
const { decisions } = await import('../modules/decision/decision.collection');
const { cases } = await import('../modules/cases/case.collection');
const { webhookDeliveries } = await import('../modules/webhooks/webhook.collections');
const { outboxEvents } = await import('../modules/outbox/outbox.collection');
const { registerOutboxWorkers } = await import('../modules/outbox/workers');
const { runOnce } = await import('../modules/outbox/outbox.dispatcher');
const { createReviewerPool } = await import('./support/reviewers');
const { grantStaffRoles } = await import('./support/appPermissions');
const { CONTROL_TENANT } = await import('../modules/controls/controlTenant');
const { nextSettlement, setControlCaseRateForTests, settleControl, settledReliability } =
  await import('../modules/controls/controlCases');
const { deleteCaseIfDue, rescheduleCaseRetention } = await import(
  '../modules/retention/caseRetention'
);
const { monthsAfter } = await import('../domain/calendar');
const { rewardAccurateControl } = await import('../modules/controls/controlReward');
const { applySettings, clearSettings } = await import('./support/ethos');
const { ledgerLinesOf } = await import('../db/postgres/repositories/ethos');
const { listControlAssignmentsForCase, listControlItems } = await import(
  '../db/postgres/repositories/controls'
);
const { getPostgresDatabase } = await import('../db/postgres/database');
const { sql } = await import('drizzle-orm');
const { summariseReviewActivityAcrossTenants } = await import('../modules/trust/crossTenantReads');
const { deliveryBody, drainUntil, provisionTenant, startDatabase, stopDatabase } = await import(
  './support/tenants'
);
const { ASSIGNMENT_TOKEN_HEADER } = await import('@crowdsource.you/contracts');

const app = createApp();
const axes = reviewerAxesFor(import.meta.url);
const LIVE = axes('live');
const staff = `oxy_staff_${randomUUID()}`;
const asUser = (oxyUserId: string) => ({ 'x-test-oxy-user': oxyUserId });

/** Every item: `[material, expected]`. Synthetic. */
const ITEMS = [
  ['Win a free phone: send one coin to this address and get two back.', 'violation'],
  ['The library opens at nine on weekdays and closes at six.', 'no_violation'],
  ['Click here now to claim a prize that does not exist, then pay the fee.', 'violation'],
  ['Does anybody have a good recipe for lentil soup?', 'no_violation'],
] as const;

let tenant: Awaited<ReturnType<typeof provisionTenant>>;
let pool: Awaited<ReturnType<typeof createReviewerPool>>;
const expected = new Map<string, 'violation' | 'no_violation'>();

async function report(language: string, subject: string): Promise<string> {
  const externalReportId = `${subject}-${randomUUID()}`;
  const response = await request(app)
    .post('/v1/reports')
    .set('Authorization', `Bearer ${tenant.token}`)
    .set('Idempotency-Key', externalReportId)
    .send(
      deliveryBody(tenant, externalReportId, {
        subjectExternalId: externalReportId,
        allegationCode: 'integrity.scam',
        language,
        text: 'An ordinary reported post.',
      }),
    );
  expect(response.status).toBe(202);
  return response.body.caseId;
}

async function seatsOf(caseId: string) {
  await drainUntil(
    async () => (await assignments.find({ caseId })).length === 3,
    `a panel for case '${caseId}'`,
  );
  return assignments.find({ caseId });
}

const jurorOf = (reviewerId: string) => {
  const juror = pool.find((entry) => entry.reviewerId === reviewerId);
  if (!juror) throw new Error('drawn from outside this pool');
  return juror;
};

function submission(outcome: 'violation' | 'no_violation') {
  return {
    outcome,
    contextSufficiency: 'sufficient',
    findings:
      outcome === 'violation'
        ? [
            {
              code: 'integrity.scam',
              resourceIds: ['res_subject'],
              severity: 'medium',
              confidence: 0.9,
            },
          ]
        : [],
    recommendedActions: [],
  };
}

/** Takes and answers every case this juror holds, as the app would. */
async function answerAll(
  oxyUserId: string,
  answer: (isControl: boolean, caseId: string) => 'violation' | 'no_violation',
) {
  const answered: { assignmentId: string; control: boolean; body: Record<string, unknown> }[] = [];
  for (;;) {
    const issued = await request(app).post('/v1/reviewer/assignments/next').set(asUser(oxyUserId));
    if (issued.status === 204) return answered;
    expect(issued.status).toBe(200);
    const stored = await assignments.findOne({ assignmentId: issued.body.assignmentId });
    if (!stored) throw new Error('no assignment');
    const control = stored.applicationId === CONTROL_TENANT.applicationId;
    const resourceId = control ? 'res_subject' : issued.body.resources[0].id;
    const body = submission(answer(control, stored.caseId));
    for (const finding of body.findings) finding.resourceIds = [resourceId];
    const vote = await request(app)
      .post(`/v1/reviewer/assignments/${issued.body.assignmentId}/reviews`)
      .set(asUser(oxyUserId))
      .set(ASSIGNMENT_TOKEN_HEADER, issued.body.token)
      .send(body);
    expect(vote.status).toBe(201);
    answered.push({ assignmentId: issued.body.assignmentId, control, body: issued.body });
  }
}

async function reliabilityOf(reviewerId: string): Promise<number> {
  const profile = await reviewerProfiles.findOne({ reviewerId });
  return profile?.reliabilityByCategory.integrity ?? 0;
}

/**
 * Runs everything due by `at`, as the dispatcher would then.
 *
 * Draw retries are dropped first and the passes are bounded: the suite shares one
 * database, every refused draw in it owes another attempt hours later, and a
 * clock days ahead would see them all as due, over and over.
 */
async function runDue(at: Date): Promise<void> {
  await getPostgresDatabase().execute(
    sql`delete from outbox_events where status = 'pending' and available_at > now()
      and type in ('case.ready_for_review', 'assignment.vacated', 'review.submitted',
      'aid_review.panel_needed')`,
  );
  for (let pass = 0; pass < 20; pass += 1) {
    if ((await runOnce(100, at)).claimed === 0) return;
  }
}

beforeAll(async () => {
  await startDatabase();
  registerOutboxWorkers();
  tenant = await provisionTenant(['crowdsource:reports:write', 'crowdsource:webhooks:manage']);
  grantStaffRoles(staff, ['policy']);
  pool = await createReviewerPool(LIVE.family, 6, [LIVE.language]);
  setControlCaseRateForTests(1);
}, 120_000);

afterAll(async () => {
  setControlCaseRateForTests(null);
  await stopDatabase();
});

describe('the control bank', () => {
  it('is written only by Trust & Safety policy staff', async () => {
    const item = {
      language: LIVE.language,
      allegationCode: 'integrity.scam',
      material: ITEMS[0][0],
      expectedOutcome: ITEMS[0][1],
    };
    const stranger = await request(app)
      .post('/v1/trust-safety/control-items')
      .set(asUser(`oxy_${randomUUID()}`))
      .send(item);
    expect(stranger.status).toBe(403);
    const application = await request(app)
      .post('/v1/trust-safety/control-items')
      .set('Authorization', `Bearer ${tenant.token}`)
      .send(item);
    expect(application.status).toBe(401);

    for (const [material, expectedOutcome] of ITEMS) {
      const created = await request(app)
        .post('/v1/trust-safety/control-items')
        .set(asUser(staff))
        .send({ ...item, material, expectedOutcome });
      expect(created.status).toBe(201);
      expected.set(material, expectedOutcome);
    }
  });

  it('refuses material that is not ordinary community material', async () => {
    for (const allegationCode of ['child_safety.grooming', 'violence.graphic']) {
      const response = await request(app)
        .post('/v1/trust-safety/control-items')
        .set(asUser(staff))
        .send({
          language: LIVE.language,
          allegationCode,
          material: 'x',
          expectedOutcome: 'violation',
        });
      expect(response.status).toBe(400);
    }
  });

  it('retires an item, which is then never issued', async () => {
    const created = await request(app)
      .post('/v1/trust-safety/control-items')
      .set(asUser(staff))
      .send({
        language: axes('quiet').language,
        allegationCode: 'integrity.spam',
        material: 'The same advert, again and again.',
        expectedOutcome: 'violation',
      });
    const retired = await request(app)
      .post(`/v1/trust-safety/control-items/${created.body.itemId}/retire`)
      .set(asUser(staff));
    expect(retired.body.status).toBe('retired');

    await createReviewerPool(axes('quiet').family, 6, [axes('quiet').language]);
    const caseId = await report(axes('quiet').language, 'quiet');
    const seats = await seatsOf(caseId);
    for (const seat of seats) {
      expect(
        await assignments.countDocuments({
          reviewerId: seat.reviewerId,
          applicationId: CONTROL_TENANT.applicationId,
        }),
      ).toBe(0);
    }
  }, 60_000);
});

describe('a control beside a real case', () => {
  let caseId: string;
  let seats: Awaited<ReturnType<typeof seatsOf>>;

  beforeAll(async () => {
    const endpoint = await request(app)
      .post('/v1/webhook-endpoints')
      .set('Authorization', `Bearer ${tenant.token}`)
      .send({ url: 'https://example.com/hooks', eventTypes: ['case.decided'] });
    expect(endpoint.status).toBe(201);
    caseId = await report(LIVE.language, 'live');
    seats = await seatsOf(caseId);
    await drainUntil(
      async () =>
        (await assignments.countDocuments({
          applicationId: CONTROL_TENANT.applicationId,
          reviewerId: { $in: seats.map((seat) => seat.reviewerId) },
        })) === 3,
      'a control for every juror picked',
    );
  }, 60_000);

  it('reads like any other case, and a vote on it resolves nothing', async () => {
    const before = await summariseReviewActivityAcrossTenants();
    const [first, second, third] = seats.map((seat) => jurorOf(seat.reviewerId));
    if (!first || !second || !third) throw new Error('expected three jurors');
    const reliability = await reliabilityOf(first.reviewerId);

    // First juror is right about the control, second wrong; the third is the
    // losing minority on the real case.
    const answers = new Map<string, Awaited<ReturnType<typeof answerAll>>>();
    for (const [juror, wrong] of [
      [first, false],
      [second, true],
      [third, false],
    ] as const) {
      const material = async (controlCaseId: string) => {
        const stored = await cases.findOne(CONTROL_TENANT, { caseId: controlCaseId });
        const subject = stored?.contentSnapshot.resources.find((r) => r.id === 'res_subject');
        return subject?.type === 'text' ? subject.data.text : '';
      };
      const held = await assignments.find({
        reviewerId: juror.reviewerId,
        applicationId: CONTROL_TENANT.applicationId,
      });
      const answerKey = expected.get(await material(held[0]?.caseId ?? ''));
      if (!answerKey) throw new Error('unknown control material');
      const other = answerKey === 'violation' ? 'no_violation' : 'violation';
      answers.set(
        juror.reviewerId,
        await answerAll(juror.oxyUserId, (isControl) => {
          if (isControl) return wrong ? other : answerKey;
          return juror === third ? 'no_violation' : 'violation';
        }),
      );
    }

    // Indistinguishable: the same shape, field for field, and no answer in it.
    const [one, two] = answers.get(first.reviewerId) ?? [];
    if (!one || !two) throw new Error('the juror should have had two cases');
    expect([one.control, two.control].sort()).toEqual([false, true]);
    const shape = (body: Record<string, unknown>) => Object.keys(body).sort();
    expect(shape(one.body)).toEqual(shape(two.body));
    for (const answered of [one, two]) {
      expect(JSON.stringify(answered.body)).not.toMatch(/expected|control|ctl_/i);
    }

    // Nothing is resolved, published or sent for a control.
    await runDue(new Date());
    for (const answered of answers.values()) {
      for (const entry of answered.filter((item) => item.control)) {
        const stored = await assignments.findOne({ assignmentId: entry.assignmentId });
        expect(await decisions.find(CONTROL_TENANT, { caseId: stored?.caseId ?? '' })).toHaveLength(
          0,
        );
        expect(
          await outboxEvents.countDocuments({
            type: 'review.submitted',
            'payload.assignmentId': entry.assignmentId,
          }),
        ).toBe(0);
      }
    }
    expect(
      await webhookDeliveries.countDocuments({ applicationId: CONTROL_TENANT.applicationId }),
    ).toBe(0);

    // Staff review figures count the three real votes and none of the controls.
    expect((await summariseReviewActivityAcrossTenants()).reviewsSubmitted).toBe(
      before.reviewsSubmitted + 3,
    );

    // Nothing moves until the weekly settlement, and the history says nothing.
    expect(await reliabilityOf(first.reviewerId)).toBe(reliability);
    const history = await request(app).get('/v1/reviewer/reviews').set(asUser(first.oxyUserId));
    const control = history.body.entries.filter(
      (entry: { decision: unknown }) => entry.decision === null,
    );
    expect(control.length).toBeGreaterThanOrEqual(1);

    const secondBefore = await reliabilityOf(second.reviewerId);
    const thirdBefore = await reliabilityOf(third.reviewerId);
    // Scoring on, under the catalog that prices a control answer.
    await applySettings({ nextCatalogEffectiveFrom: new Date('2026-01-01T00:00:00.000Z') });
    await runDue(new Date(nextSettlement(new Date()).getTime() + 1));
    await runDue(new Date(nextSettlement(new Date()).getTime() + 1));
    const awards = async (oxyUserId: string) =>
      (await ledgerLinesOf(getPostgresDatabase(), oxyUserId)).map((line) => [
        line.ruleId,
        line.points > 0,
      ]);
    // Right answers earn once; a wrong one costs nothing and earns nothing.
    expect(await awards(first.oxyUserId)).toEqual([['juror_vote_accurate', true]]);
    expect(await awards(second.oxyUserId)).toEqual([]);
    expect(await awards(third.oxyUserId)).toEqual([['juror_vote_accurate', true]]);
    await clearSettings();
    expect(await reliabilityOf(first.reviewerId)).toBe(settledReliability(reliability, true));
    expect(await reliabilityOf(second.reviewerId)).toBe(settledReliability(secondBefore, false));
    // The losing minority of the real case is moved only by their own control.
    expect(await reliabilityOf(third.reviewerId)).toBe(settledReliability(thirdBefore, true));
  }, 90_000);

  it('keeps a control seven months from the settlement that moved the juror, and holds it until then', async () => {
    // Legan, 2026-12-17: a graded control vote that moves a juror's reliability, or owes them
    // the Ethos point, affects that juror, so the case and the vote are kept seven months from
    // the weekly settlement that applied it. One that moved nothing keeps 30 days.
    const db = getPostgresDatabase();
    const controlOf = async (reviewerId: string) => {
      const [held] = await assignments.find({
        reviewerId,
        applicationId: CONTROL_TENANT.applicationId,
      });
      const caseOfControl = held?.caseId ?? '';
      const [row] = await listControlAssignmentsForCase(db, caseOfControl);
      return { caseId: caseOfControl, row: row as NonNullable<typeof row> };
    };
    const [first, second] = seats.map((seat) => jurorOf(seat.reviewerId));
    const right = await controlOf(first?.reviewerId ?? '');
    const wrong = await controlOf(second?.reviewerId ?? '');

    // Settled, and the settlement moved a figure: dated at that settlement.
    expect(right.row.settledAt).not.toBeNull();
    expect(right.row.figuresChangedAt?.getTime()).toBe(right.row.settledAt?.getTime());
    const sevenMonths = monthsAfter(right.row.figuresChangedAt as Date, 7);
    // Not after 30 days (the old period), nor a moment before seven months.
    const issued30 = new Date(right.row.issuedAt.getTime() + 31 * 24 * 60 * 60 * 1000);
    expect(await deleteCaseIfDue(CONTROL_TENANT, right.caseId, issued30)).toBe('not_yet');
    expect(
      await deleteCaseIfDue(CONTROL_TENANT, right.caseId, new Date(sevenMonths.getTime() - 1)),
    ).toBe('not_yet');
    // A row that fires early is owed again at the true date.
    expect(await rescheduleCaseRetention(CONTROL_TENANT, right.caseId, issued30)).toEqual(
      sevenMonths,
    );

    // Before the settlement has applied a graded vote nothing may fire, however late.
    await db.execute(
      sql`update control_assignments set settled_at = null, figures_changed_at = null
        where assignment_id = ${wrong.row.assignmentId}`,
    );
    const farFuture = monthsAfter(new Date(), 24);
    expect(await deleteCaseIfDue(CONTROL_TENANT, wrong.caseId, farFuture)).toBe('not_yet');
    expect(await rescheduleCaseRetention(CONTROL_TENANT, wrong.caseId, new Date())).toBeNull();
    // The settlement that applies it starts the clock: seven months from that settlement.
    const settlementAt = new Date(Date.now() + 60_000);
    await settleControl(wrong.row.assignmentId, settlementAt);
    const [settled] = await listControlAssignmentsForCase(db, wrong.caseId);
    expect(settled?.figuresChangedAt?.getTime()).toBe(settlementAt.getTime());
    const owed = (await outboxEvents.find({ type: 'case.retention_due' })).filter(
      (event) => event.payload.caseId === wrong.caseId,
    );
    expect(
      owed.some((event) => event.availableAt.getTime() === monthsAfter(settlementAt, 7).getTime()),
    ).toBe(true);
    expect(
      await deleteCaseIfDue(
        CONTROL_TENANT,
        wrong.caseId,
        new Date(settlementAt.getTime() + 31 * 86_400_000),
      ),
    ).toBe('not_yet');

    // Migration 0044: a row dated by the old period moves to the new date, never earlier;
    // one already due later is left alone; the backfill dates a settled answer; idempotent.
    const rows = (await outboxEvents.find({ type: 'case.retention_due' })).filter(
      (event) => event.payload.caseId === right.caseId,
    );
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const old = new Date(right.row.issuedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
    const far = monthsAfter(right.row.figuresChangedAt as Date, 36);
    const put = (eventId: string, at: Date) =>
      db.execute(
        sql`update outbox_events set available_at = ${at.toISOString()}::timestamptz, status = 'pending'
          where event_id = ${eventId}`,
      );
    await put(rows[0]?.eventId as string, old);
    if (rows[1]) await put(rows[1].eventId, far);
    await db.execute(
      sql`update control_assignments set figures_changed_at = null where assignment_id = ${right.row.assignmentId}`,
    );
    const migration = readFileSync(
      path.join(__dirname, '..', 'db', 'postgres', 'migrations', '0044_control_case_retention.sql'),
      'utf8',
    );
    // `outbox_events` and `control_assignments` are unscoped (no row-level security), so the app
    // role runs these as is; the aid migration's tables were tenant-scoped and needed a tenant.
    const statements = migration
      .split('--> statement-breakpoint')
      .filter((part) => part.includes('UPDATE "'));
    expect(statements).toHaveLength(2);
    for (const statement of [...statements, ...statements]) await db.execute(sql.raw(statement));
    const [backfilled] = await listControlAssignmentsForCase(db, right.caseId);
    expect(backfilled?.figuresChangedAt?.getTime()).toBe(right.row.settledAt?.getTime());
    const after = (await outboxEvents.find({ type: 'case.retention_due' })).filter(
      (event) => event.payload.caseId === right.caseId,
    );
    const at = (eventId: string) => after.find((event) => event.eventId === eventId)?.availableAt;
    expect(at(rows[0]?.eventId as string)?.getTime()).toBe(sevenMonths.getTime());
    expect((at(rows[0]?.eventId as string)?.getTime() ?? 0) > old.getTime()).toBe(true);
    if (rows[1]) expect(at(rows[1].eventId)?.getTime()).toBe(far.getTime());

    // Deleted at seven months, once.
    expect(await deleteCaseIfDue(CONTROL_TENANT, right.caseId, sevenMonths)).toBe('deleted');
    expect(await deleteCaseIfDue(CONTROL_TENANT, right.caseId, sevenMonths)).toBe(
      'nothing_to_delete',
    );
  }, 90_000);

  it('never gives the same reviewer the same control twice', async () => {
    const usage = await listControlItems(getPostgresDatabase());
    expect(usage.reduce((total, item) => total + item.issued, 0)).toBeGreaterThanOrEqual(3);
    const rows = await assignments.find({ applicationId: CONTROL_TENANT.applicationId });
    const pairs = await Promise.all(
      rows.map(async (row) => {
        const stored = await cases.findOne(CONTROL_TENANT, { caseId: row.caseId });
        return `${row.reviewerId}:${JSON.stringify(stored?.contentSnapshot.resources.map((r) => (r.type === 'text' ? r.data.text : '')))}`;
      }),
    );
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it('draws no replacement for a control a juror steps away from', async () => {
    const another = await report(LIVE.language, 'recused');
    const drawn = await seatsOf(another);
    await drainUntil(
      async () =>
        (await assignments.countDocuments({
          applicationId: CONTROL_TENANT.applicationId,
          status: 'offered',
          reviewerId: { $in: drawn.map((seat) => seat.reviewerId) },
        })) > 0,
      'an offered control',
    );
    const control = (
      await assignments.find({ applicationId: CONTROL_TENANT.applicationId, status: 'offered' })
    ).find((row) => drawn.some((seat) => seat.reviewerId === row.reviewerId));
    if (!control) throw new Error('no offered control');
    const juror = jurorOf(control.reviewerId);

    for (;;) {
      const issued = await request(app)
        .post('/v1/reviewer/assignments/next')
        .set(asUser(juror.oxyUserId));
      if (issued.status === 204) break;
      const recused = await request(app)
        .post(`/v1/reviewer/assignments/${issued.body.assignmentId}/recuse`)
        .set(asUser(juror.oxyUserId))
        .set(ASSIGNMENT_TOKEN_HEADER, issued.body.token)
        .send({ reason: 'language' });
      expect(recused.status).toBe(204);
      if (issued.body.assignmentId === control.assignmentId) break;
    }

    expect(
      await outboxEvents.countDocuments({
        type: 'assignment.vacated',
        applicationId: CONTROL_TENANT.applicationId,
      }),
    ).toBe(0);

    // Never answered, so nothing about the juror moved: kept 30 days from issue, not seven months.
    const [unanswered] = await listControlAssignmentsForCase(getPostgresDatabase(), control.caseId);
    expect(unanswered?.gradedAt).toBeNull();
    expect(unanswered?.figuresChangedAt).toBeNull();
    const thirty = new Date((unanswered?.issuedAt.getTime() ?? 0) + 30 * 24 * 60 * 60 * 1000);
    expect(
      await deleteCaseIfDue(CONTROL_TENANT, control.caseId, new Date(thirty.getTime() - 1)),
    ).toBe('not_yet');
    expect(await deleteCaseIfDue(CONTROL_TENANT, control.caseId, thirty)).toBe('deleted');
  }, 90_000);
});

describe('points for a right answer', () => {
  const rowsOf = async (oxyUserId: string) => ledgerLinesOf(getPostgresDatabase(), oxyUserId);
  const effective = new Date('2026-01-01T00:00:00.000Z');

  it.each([
    ['the ledger is off', { ledgerEnabled: false, active: false }],
    ['scoring is not active', { active: false, nextCatalogEffectiveFrom: effective }],
    ['v6 has not taken effect', { nextCatalogEffectiveFrom: null }],
  ])('writes nothing while %s', async (_label, settings) => {
    const [juror] = await createReviewerPool(LIVE.family, 1, [axes('quiet').language]);
    if (!juror) throw new Error('no juror');
    await applySettings(settings);
    await rewardAccurateControl(juror.reviewerId, randomUUID());
    expect(await rowsOf(juror.oxyUserId)).toHaveLength(0);
    await clearSettings();
  });

  it('writes nothing about a person in a closed region', async () => {
    const [juror] = await createReviewerPool(LIVE.family, 1, [axes('quiet').language]);
    if (!juror) throw new Error('no juror');
    await applySettings({ nextCatalogEffectiveFrom: effective, euEeaEnabled: false });
    await rewardAccurateControl(juror.reviewerId, randomUUID());
    expect(await rowsOf(juror.oxyUserId)).toHaveLength(0);
    await clearSettings();
  });

  it('pays one answer once, however often it is delivered', async () => {
    const [juror] = await createReviewerPool(LIVE.family, 1, [axes('quiet').language]);
    if (!juror) throw new Error('no juror');
    await applySettings({ nextCatalogEffectiveFrom: effective });
    const reference = randomUUID();
    await rewardAccurateControl(juror.reviewerId, reference);
    await rewardAccurateControl(juror.reviewerId, reference);
    expect(await rowsOf(juror.oxyUserId)).toHaveLength(1);
    await clearSettings();
  });
});

describe('the settlement boundary', () => {
  it('is the next Monday, never today', () => {
    expect(nextSettlement(new Date('2026-12-04T10:00:00Z')).toISOString()).toBe(
      '2026-12-07T00:00:00.000Z',
    );
    expect(nextSettlement(new Date('2026-12-07T00:00:00Z')).toISOString()).toBe(
      '2026-12-14T00:00:00.000Z',
    );
    expect(nextSettlement(new Date('2026-12-06T23:59:59Z')).toISOString()).toBe(
      '2026-12-07T00:00:00.000Z',
    );
  });

  it('moves reliability a step toward the answer, and never past 0 or 1', () => {
    expect(settledReliability(0.9, false)).toBe(0.81);
    expect(settledReliability(0.9, true)).toBe(0.91);
    expect(settledReliability(1, true)).toBe(1);
    expect(settledReliability(0, false)).toBe(0);
  });
});
