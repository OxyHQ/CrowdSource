import {
  ETHOS_INFLUENCE_CONTEXTS,
  ETHOS_PAGE_LIMITS,
  EthosAwardSchema,
  EthosAwardResultSchema,
  EthosConsentGrantSchema,
  EthosConsentSchema,
  EthosRestorationSchema,
  EthosSubjectReadSchema,
  EthosBalanceSchema,
  IdentifierSchema,
  EthosIdentitySignalsSchema,
  EthosConductSchema,
  EthosVouchSchema,
  EthosInfluenceResultSchema,
  EthosRulesResponseSchema,
  EthosStatusSchema,
  EthosTransactionPageSchema,
  EthosTransactionSchema,
  type EthosInfluenceContext,
  type EthosTransaction,
} from '@crowdsource.you/contracts';
import { Router, type Request, type RequestHandler } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

import { getPostgresDatabase } from '../../db/postgres/database';
import {
  readEthosSettings,
  readEthosSettingsStamped,
} from '../../db/postgres/repositories/ethosSettings';
import type { EthosTransactionRow } from '../../db/postgres/schema/ethos';
import { ApiError } from '../../http/apiError';
import { parseOrThrow } from '../../http/parseBody';
import { requirePersonSession, requestPerson } from '../identity/personSession';
import {
  requestCredentialId,
  requireAnyServiceCredential,
  requireServiceCredential,
  serviceCredentialCaller,
} from '../tenancy/serviceCredentialAuth';
import { readPurpose, requireSummaryReadAuthority } from './access';
import { toWireRule } from './catalog';
import { effectiveSwitches } from './gates';
import { consentsOf, grantConsent, withdrawConsent } from './consent.service';
import { ingestIdentitySignals } from './identitySignals.service';
import {
  awardEthos,
  catalogInForce,
  getBalance,
  getInfluence,
  listTransactions,
  restoreDeduction,
  toFullBalance,
  toSummary,
} from './ethos.service';
import { conductOf, registerSessionBinding } from './conduct/effects.service';
import { recordVouch } from './civic/vouches.service';

/**
 * The Ethos API.
 *
 * Two caller classes, and neither satisfies the other's routes: a SERVICE
 * CREDENTIAL (an application reporting what happened, or a first-party service
 * reading a summary) and a PERSON, over an Oxy session, reading their own
 * standing. There is no anonymous route: the catalog needs a credential too, which
 * costs an integrator nothing and keeps every `/v1` route declaring who may call
 * it. The published copy of the rules is `docs/ethos/`.
 *
 * Writes answer `503` while the ledger is not enabled; anything that SHOWS a score
 * (a person's own pages, a service read, consents) answers `503` until scoring is
 * active. Both are the database settings row, OFF when there is none. Behind them is
 * the region gate (`region.ts`, applied in the services): a `403` with reason
 * `region_not_eligible`, which no retry changes. Authentication comes FIRST, so a
 * caller who cannot authenticate learns nothing about whether the ledger is on.
 *
 * Nothing here accepts points, a category, a tier or a weight. The award body says
 * which rule applied and shows the evidence; the figure is the catalog's.
 */
export const ethosRouter: Router = Router();

/**
 * A coarse limit per ADDRESS in front of everything here, before any credential is
 * looked at, so a caller who cannot authenticate still cannot hammer the guards.
 * It is deliberately far above any legitimate caller (the per-application award
 * limit below is the real one, and a tenant behind shared egress stays under this
 * with room to spare); `oxyTrustProxy` makes `req.ip` the real client.
 */
ethosRouter.use(
  ['/ethos', '/me'],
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

/** Off unless the settings row says otherwise, read on every request so a change reaches every task. */
const ledgerEnabled: RequestHandler = async (_request, _response, next) => {
  const settings = await readEthosSettings(getPostgresDatabase());
  if (!settings.ledgerEnabled) {
    next(new ApiError('service_unavailable', 'The Ethos ledger is not enabled.'));
    return;
  }
  next();
};

/** Refuses while nobody's score is shown: retryable, unlike the region gate. */
async function requireScoringActive(): Promise<void> {
  const settings = await readEthosSettings(getPostgresDatabase());
  if (!(settings.ledgerEnabled && settings.active)) {
    throw new ApiError('service_unavailable', 'Ethos is not active.');
  }
}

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

function toWire(row: EthosTransactionRow): EthosTransaction {
  return EthosTransactionSchema.parse({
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
    caseId: row.caseId ?? undefined,
    expiresAt: row.expiresAt?.toISOString(),
    reversalBasis: row.reversalBasis ?? undefined,
    factors: {
      sourceWeight: row.sourceWeight,
      sourceWeightVersion: row.sourceWeightVersion,
      dailyDecay: row.dailyDecay,
      perSourceDecay: row.perSourceDecay,
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/* ── Service credentials ───────────────────────────────────────────────────── */

/** The catalog is the same for every caller, so it takes no scope: a credential is enough. */
ethosRouter.get('/ethos/rules', requireAnyServiceCredential(), async (_request, response) => {
  const catalog = catalogInForce(await readEthosSettings(getPostgresDatabase()));
  response
    .status(200)
    .set('cache-control', 'public, max-age=300')
    .json(
      EthosRulesResponseSchema.parse({
        version: catalog.version,
        rules: catalog.rules.map(toWireRule),
      }),
    );
});

/**
 * The switches as they are in effect: one place for a service (Oxy's own gates) to ask
 * whether scoring is on. Read-only, no scope, nothing about a person, the same answer
 * for every caller, so it may be cached for a minute; it never writes the settings
 * row. A credential is still required, like every `/v1` route.
 */
ethosRouter.get('/ethos/status', requireAnyServiceCredential(), async (_request, response) => {
  const { settings, updatedAt } = await readEthosSettingsStamped(getPostgresDatabase());
  response
    .status(200)
    .set('cache-control', 'public, max-age=60')
    .json(
      EthosStatusSchema.parse({
        ...effectiveSwitches(settings),
        catalogVersionInForce: catalogInForce(settings).version,
        updatedAt: updatedAt?.toISOString() ?? null,
      }),
    );
});

ethosRouter.post(
  '/ethos/awards',
  requireServiceCredential('crowdsource:ethos:write'),
  ledgerEnabled,
  awardLimiter,
  async (request, response) => {
    const award = parseOrThrow(EthosAwardSchema, request.body, 'The award is not valid.');
    const caller = serviceCredentialCaller(request);
    const outcome = await awardEthos(
      {
        tenant: caller.tenant,
        credentialId: requestCredentialId(request),
        authority: caller.authority === 'first_party' ? 'first_party' : 'application',
      },
      award,
    );
    response.status(outcome.created ? 201 : 200).json(
      EthosAwardResultSchema.parse({
        transaction: toWire(outcome.transaction),
        created: outcome.created,
      }),
    );
  },
);

/**
 * Oxy's identity service reporting what only it knows about a person. Not gated by
 * the ledger switch: these facts only ever protect, and they have to be in place
 * before anything is switched on. Accepted from the designated application alone.
 */
ethosRouter.put(
  '/ethos/subjects/:userId/identity-signals',
  requireServiceCredential('crowdsource:ethos:write'),
  awardLimiter,
  async (request, response) => {
    const signals = parseOrThrow(
      EthosIdentitySignalsSchema,
      request.body,
      'The identity signals are not valid.',
    );
    const userId = IdentifierSchema.safeParse(request.params.userId);
    if (!userId.success) throw new ApiError('not_found', 'No such person.');
    await ingestIdentitySignals(serviceCredentialCaller(request), userId.data, signals);
    response.status(204).end();
  },
);

/**
 * Oxy's identity service reporting a signed, staked vouch it verified. The graph is
 * what a personhood audit's cascade walks. Accepted from the identity source alone,
 * and kept whether or not the ledger is on, so no vouch is missed.
 */
ethosRouter.put(
  '/ethos/vouches/:vouchId',
  requireServiceCredential('crowdsource:ethos:write'),
  awardLimiter,
  async (request, response) => {
    const vouch = parseOrThrow(EthosVouchSchema, request.body, 'The vouch is not valid.');
    const vouchId = IdentifierSchema.safeParse(request.params.vouchId);
    if (!vouchId.success) throw new ApiError('not_found', 'No such vouch.');
    await recordVouch(serviceCredentialCaller(request), vouchId.data, vouch);
    response.status(204).end();
  },
);

/**
 * Give back a deduction this application reported. Restores only: there is no route
 * that takes points away without a decision.
 */
ethosRouter.post(
  '/ethos/restorations',
  requireServiceCredential('crowdsource:ethos:write'),
  ledgerEnabled,
  awardLimiter,
  async (request, response) => {
    const restoration = parseOrThrow(
      EthosRestorationSchema,
      request.body,
      'The restoration is not valid.',
    );
    const caller = serviceCredentialCaller(request);
    const reversal = await restoreDeduction(
      {
        tenant: caller.tenant,
        credentialId: requestCredentialId(request),
        authority: caller.authority === 'first_party' ? 'first_party' : 'application',
      },
      restoration,
    );
    response.status(200).json(toWire(reversal));
  },
);

ethosRouter.get(
  '/ethos/subjects/:userId/balance',
  requireServiceCredential('crowdsource:ethos:read'),
  async (request, response) => {
    const userId = request.params.userId;
    if (typeof userId !== 'string' || userId.length === 0 || userId.length > 128) {
      throw new ApiError('not_found', 'No such person.');
    }
    const purpose = readPurpose(request.query.purpose);
    await requireScoringActive();
    // Authority first: a caller with no right to read learns nothing about the region.
    await requireSummaryReadAuthority(serviceCredentialCaller(request), userId, purpose);
    const settings = await readEthosSettings(getPostgresDatabase());
    const floor = catalogInForce(settings).generic?.floorTotal;
    response.status(200).json(
      EthosSubjectReadSchema.parse({
        ...toSummary(await getBalance(userId), floor),
        // Any adverse decision taken on this figure must offer a jury review.
        reviewableByJury: true,
      }),
    );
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
    limit: bound(request.query.limit, ETHOS_PAGE_LIMITS.DEFAULT, 1, ETHOS_PAGE_LIMITS.MAX),
    offset: bound(request.query.offset, 0, 0, 1_000_000),
  };
}

ethosRouter.get('/me/ethos', ...requirePersonSession(), async (request, response) => {
  const userId = requestPerson(request);
  await requireScoringActive();
  response.status(200).json(EthosBalanceSchema.parse(toFullBalance(await getBalance(userId))));
});

/**
 * The person's own ledger. A row's `reason` and `ruleId` are the explanation; the
 * evidence is a reference and the decision an id, so nothing here reproduces what
 * was reported.
 */
ethosRouter.get('/me/ethos/transactions', ...requirePersonSession(), async (request, response) => {
  await requireScoringActive();
  const { limit, offset } = pageOf(request);
  const { items, total } = await listTransactions(requestPerson(request), limit, offset);
  response
    .status(200)
    .json(EthosTransactionPageSchema.parse({ items: items.map(toWire), total, limit, offset }));
});

ethosRouter.get('/me/ethos/influence', ...requirePersonSession(), async (request, response) => {
  await requireScoringActive();
  const raw = request.query.context ?? 'default';
  if (typeof raw !== 'string' || !(ETHOS_INFLUENCE_CONTEXTS as readonly string[]).includes(raw)) {
    throw new ApiError('invalid_request', 'The context is not valid.');
  }
  response
    .status(200)
    .json(
      EthosInfluenceResultSchema.parse(
        await getInfluence(requestPerson(request), raw as EthosInfluenceContext),
      ),
    );
});

/**
 * The conduct axis, to its subject and to nobody else: the standing and the effects
 * that explain it, which is what a person needs in order to appeal.
 */
ethosRouter.get('/me/ethos/conduct', ...requirePersonSession(), async (request, response) => {
  await requireScoringActive();
  const { limit } = pageOf(request);
  response
    .status(200)
    .json(EthosConductSchema.parse(await conductOf(requestPerson(request), limit)));
});

/**
 * An identity binding: the person's own session, presented by the application they
 * are using, proves they use it. Recorded while the ledger runs, so it exists before
 * any action it may later cover.
 */
ethosRouter.put(
  '/me/ethos/bindings/:applicationId',
  ...requirePersonSession(),
  ledgerEnabled,
  async (request, response) => {
    await registerSessionBinding(requestPerson(request), String(request.params.applicationId));
    response.status(204).end();
  },
);

/* ── Consent: the person decides which third party may read their summary ──── */

ethosRouter.get('/me/ethos/consents', ...requirePersonSession(), async (request, response) => {
  await requireScoringActive();
  const consents = await consentsOf(requestPerson(request));
  response
    .status(200)
    .json({ items: consents.map((consent) => EthosConsentSchema.parse(consent)) });
});

ethosRouter.put(
  '/me/ethos/consents/:applicationId',
  ...requirePersonSession(),
  async (request, response) => {
    await requireScoringActive();
    const { purposes } = parseOrThrow(
      EthosConsentGrantSchema,
      request.body,
      'The consent is not valid.',
    );
    await grantConsent(requestPerson(request), String(request.params.applicationId), purposes);
    response.status(204).end();
  },
);

/** Withdrawing consent is always possible, whether or not scoring is active. */
ethosRouter.delete(
  '/me/ethos/consents/:applicationId',
  ...requirePersonSession(),
  async (request, response) => {
    await withdrawConsent(requestPerson(request), String(request.params.applicationId));
    response.status(204).end();
  },
);
