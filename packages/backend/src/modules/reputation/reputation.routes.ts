import {
  REPUTATION_INFLUENCE_CONTEXTS,
  REPUTATION_PAGE_LIMITS,
  ReputationAwardSchema,
  ReputationAwardResultSchema,
  ReputationBalanceSchema,
  ReputationBalanceSummarySchema,
  ReputationInfluenceResultSchema,
  ReputationRulesResponseSchema,
  ReputationTransactionPageSchema,
  ReputationTransactionSchema,
  type ReputationInfluenceContext,
  type ReputationTransaction,
} from '@crowdsource.you/contracts';
import { Router, type Request, type RequestHandler } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

import { getPostgresDatabase } from '../../db/postgres/database';
import { readReputationSettings } from '../../db/postgres/repositories/reputationSettings';
import type { ReputationTransactionRow } from '../../db/postgres/schema/reputation';
import { ApiError } from '../../http/apiError';
import { parseOrThrow } from '../../http/parseBody';
import { requirePersonSession, requestPerson } from '../identity/personSession';
import {
  requestCredentialId,
  requireAnyServiceCredential,
  requireServiceCredential,
  serviceCredentialCaller,
} from '../tenancy/serviceCredentialAuth';
import { requireSummaryReadAuthority } from './access';
import { ACTIVE_CATALOG, toWireRule } from './catalog';
import {
  awardReputation,
  getBalance,
  getInfluence,
  listTransactions,
  toFullBalance,
  toSummary,
} from './reputation.service';

/**
 * The reputation API.
 *
 * Two caller classes, and neither satisfies the other's routes: a SERVICE
 * CREDENTIAL (an application reporting what happened, or a first-party service
 * reading a summary) and a PERSON, over an Oxy session, reading their own
 * standing. There is no anonymous route: the catalog needs a credential too, which
 * costs an integrator nothing and keeps every `/v1` route declaring who may call
 * it. The published copy of the rules is `docs/reputation/`.
 *
 * Every data route answers `503` while the ledger is not enabled (a database setting,
 * `reputation_settings`, OFF when there is no row). The
 * guard comes FIRST, so a caller who cannot authenticate learns nothing about
 * whether the ledger is on.
 *
 * Nothing here accepts points, a category, a tier or a weight. The award body says
 * which rule applied and shows the evidence; the figure is the catalog's.
 */
export const reputationRouter: Router = Router();

/**
 * A coarse limit per ADDRESS in front of everything here, before any credential is
 * looked at, so a caller who cannot authenticate still cannot hammer the guards.
 * It is deliberately far above any legitimate caller (the per-application award
 * limit below is the real one, and a tenant behind shared egress stays under this
 * with room to spare); `oxyTrustProxy` makes `req.ip` the real client.
 */
reputationRouter.use(
  ['/reputation', '/me'],
  rateLimit({
    windowMs: 60_000,
    limit: 3_000,
    keyGenerator: (request) => ipKeyGenerator(request.ip ?? ''),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_request, _response, next) =>
      next(new ApiError('rate_limited', 'Too many requests. Retry shortly.')),
  }),
);

/**
 * Off unless the settings row says otherwise, read on every request so a change
 * reaches every task at once.
 */
const ledgerEnabled: RequestHandler = async (_request, _response, next) => {
  const settings = await readReputationSettings(getPostgresDatabase());
  if (!settings.ledgerEnabled) {
    next(new ApiError('service_unavailable', 'The reputation ledger is not enabled.'));
    return;
  }
  next();
};

/**
 * A rate limit per APPLICATION on writes, and per person on session reads. The
 * tenant is read off the authenticated credential, so the key cannot be chosen by a
 * caller; and because an anomaly alert watches velocity too, this is the hard stop
 * and the alert is the early warning.
 */
const AWARDS_PER_MINUTE = 600;
const awardLimiter = rateLimit({
  windowMs: 60_000,
  limit: AWARDS_PER_MINUTE,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // `requireServiceCredential` runs first, so a caller always exists here.
  keyGenerator: (request) => serviceCredentialCaller(request).tenant.applicationId,
  handler: (_request, _response, next) =>
    next(new ApiError('rate_limited', 'This application is reporting too fast. Retry shortly.')),
});

function toWire(row: ReputationTransactionRow): ReputationTransaction {
  return ReputationTransactionSchema.parse({
    id: row.id,
    userId: row.userId,
    points: row.points,
    ruleId: row.ruleId,
    rulesVersion: row.rulesVersion,
    category: row.category,
    applicationId: row.applicationId ?? undefined,
    sourceEventId: row.sourceEventId ?? undefined,
    sourceActionType: row.sourceActionType ?? undefined,
    targetEntityId: row.targetEntityId ?? undefined,
    targetEntityType: row.targetEntityType ?? undefined,
    status: row.status,
    reversedTransactionId: row.reversedTransactionId ?? undefined,
    reason: row.reason,
    decisionId: row.decisionId ?? undefined,
    evidence:
      row.evidenceKind && row.evidenceReference
        ? {
            kind: row.evidenceKind,
            reference: row.evidenceReference,
            ...(row.evidenceDigest ? { digest: row.evidenceDigest } : {}),
          }
        : undefined,
    appealableUntil: row.appealableUntil?.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/* ── Service credentials ───────────────────────────────────────────────────── */

/** The catalog is the same for every caller, so it takes no scope: a credential is enough. */
reputationRouter.get('/reputation/rules', requireAnyServiceCredential(), (_request, response) => {
  response
    .status(200)
    .set('cache-control', 'public, max-age=300')
    .json(
      ReputationRulesResponseSchema.parse({
        version: ACTIVE_CATALOG.version,
        rules: ACTIVE_CATALOG.rules.map(toWireRule),
      }),
    );
});

reputationRouter.post(
  '/reputation/awards',
  requireServiceCredential('crowdsource:reputation:write'),
  ledgerEnabled,
  awardLimiter,
  async (request, response) => {
    const award = parseOrThrow(ReputationAwardSchema, request.body, 'The award is not valid.');
    const caller = serviceCredentialCaller(request);
    const outcome = await awardReputation(
      {
        tenant: caller.tenant,
        credentialId: requestCredentialId(request),
        authority: caller.authority === 'first_party' ? 'first_party' : 'application',
      },
      award,
    );
    response.status(outcome.created ? 201 : 200).json(
      ReputationAwardResultSchema.parse({
        transaction: toWire(outcome.transaction),
        created: outcome.created,
      }),
    );
  },
);

reputationRouter.get(
  '/reputation/subjects/:userId/balance',
  requireServiceCredential('crowdsource:reputation:read'),
  ledgerEnabled,
  async (request, response) => {
    const userId = request.params.userId;
    if (typeof userId !== 'string' || userId.length === 0 || userId.length > 128) {
      throw new ApiError('not_found', 'No such person.');
    }
    requireSummaryReadAuthority(serviceCredentialCaller(request), userId);
    response
      .status(200)
      .json(ReputationBalanceSummarySchema.parse(toSummary(await getBalance(userId))));
  },
);

/* ── The person, over an Oxy session ───────────────────────────────────────── */

function pageOf(request: Request): { limit: number; offset: number } {
  const bound = (value: unknown, fallback: number, min: number, max: number): number => {
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      throw new ApiError('invalid_request', 'The page bounds are not valid.');
    }
    return parsed;
  };
  return {
    limit: bound(
      request.query.limit,
      REPUTATION_PAGE_LIMITS.DEFAULT,
      1,
      REPUTATION_PAGE_LIMITS.MAX,
    ),
    offset: bound(request.query.offset, 0, 0, 1_000_000),
  };
}

reputationRouter.get(
  '/me/reputation',
  ...requirePersonSession(),
  ledgerEnabled,
  async (request, response) => {
    response
      .status(200)
      .json(ReputationBalanceSchema.parse(toFullBalance(await getBalance(requestPerson(request)))));
  },
);

/**
 * The person's own ledger. A row's `reason` and `ruleId` are the explanation; the
 * evidence is a reference and the decision an id, so nothing here reproduces what
 * was reported.
 */
reputationRouter.get(
  '/me/reputation/transactions',
  ...requirePersonSession(),
  ledgerEnabled,
  async (request, response) => {
    const { limit, offset } = pageOf(request);
    const { items, total } = await listTransactions(requestPerson(request), limit, offset);
    response
      .status(200)
      .json(
        ReputationTransactionPageSchema.parse({ items: items.map(toWire), total, limit, offset }),
      );
  },
);

reputationRouter.get(
  '/me/reputation/influence',
  ...requirePersonSession(),
  ledgerEnabled,
  async (request, response) => {
    const raw = request.query.context ?? 'default';
    if (
      typeof raw !== 'string' ||
      !(REPUTATION_INFLUENCE_CONTEXTS as readonly string[]).includes(raw)
    ) {
      throw new ApiError('invalid_request', 'The context is not valid.');
    }
    response
      .status(200)
      .json(
        ReputationInfluenceResultSchema.parse(
          await getInfluence(requestPerson(request), raw as ReputationInfluenceContext),
        ),
      );
  },
);
