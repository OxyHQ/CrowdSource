import {
  createOxyCors,
  createOxySecurityHeaders,
  type EcosystemTraffic,
  oxyTrustProxy,
} from '@oxy.so/core/server';
import compression from 'compression';
import express, { type Express, Router } from 'express';

import { errorHandler, notFoundHandler } from './http/errorHandler';
import { renamedPaths } from './http/renamedPaths';
import { aidRouter } from './modules/aid/aid.routes';
import { aidJuryRouter } from './modules/aid/aidJury.routes';
import { createAccountEventsRouter } from './modules/accountErasure/accountEvents.routes';
import { createOxyFileEventsRouter } from './modules/evidence/fileEvents.routes';
import { appealsRouter } from './modules/appeals/appeals.routes';
import { communityNotesRouter } from './modules/communityNotes/communityNotes.routes';
import { casesRouter } from './modules/cases/cases.routes';
import { consoleRouter } from './modules/console/console.routes';
import { trustSafetyRouter } from './modules/console/trustSafety.routes';
import { decisionsRouter } from './modules/decision/decisions.routes';
import { identityRouter } from './modules/tenancy/identity.routes';
import { reportsRouter } from './modules/ingestion/reports.routes';
import { reviewsRouter } from './modules/review/reviews.routes';
import { ethosRouter } from './modules/ethos/ethos.routes';
import { ethosStaffRouter } from './modules/ethos/ethosStaff.routes';
import { reviewerRouter } from './modules/reviewer/reviewer.routes';
import { assignmentsRouter } from './modules/sortition/assignments.routes';
import { webhookEndpointsRouter } from './modules/webhooks/webhookEndpoints.routes';
import { limitOxySessions, verifyOxySession } from './modules/identity/oxySession';
import { healthRouter } from './routes/health.routes';

/**
 * Builds the HTTP application.
 *
 * This function opens no connections, starts no timers and registers no
 * process-level handlers — `server.ts` owns all of that — so tests can exercise
 * the application without a runtime around it.
 *
 * The moderation modules of the plan mount here as they are built. Two caller
 * classes now have a surface, and neither may satisfy the other's routes:
 * SERVICE CREDENTIALS reach ingestion, case and decision read-back and webhook
 * endpoint management; an OXY SESSION reaches the reviewer and assignment routes
 * and the console. Evidence, the policy registry, triage, sortition's draw,
 * CONSENSUS and webhook DELIVERY have no HTTP surface of their own — the first is
 * reached through ingestion and the rest through the outbox and their workers,
 * which is what keeps "nobody chooses the case they review" and "no reviewer sees
 * a partial result" true by there being nothing to ask. The Ethos bridge is
 * not written.
 */
/**
 * The developer + Trust & Safety console (`packages/console/wrangler.toml`).
 * A fixed hostname, not configuration: there is one environment, and the same
 * origin is registered as a redirect URI on the Oxy application.
 */
const CONSOLE_ORIGIN = 'https://console.crowdsource.oxy.so';

export function createApp({ traffic }: { traffic?: EcosystemTraffic } = {}): Express {
  const app = express();
  /**
   * Before every middleware, so nothing reads `req.ip` under another rule. The
   * socket peer is the shared ALB, which appends the address it saw; when the
   * hostname is behind the Cloudflare proxy that address is Cloudflare's edge,
   * and `oxyTrustProxy` trusts it only when it is a published Cloudflare
   * address. `req.ip` is therefore the real client whether or not the hostname
   * is proxied — `1` answered Cloudflare's edge, putting every caller of the
   * webhook limiters on a few counters — and a forged header is never believed.
   */
  app.set('trust proxy', oxyTrustProxy);
  if (traffic) app.use(traffic.observeHttp);

  app.disable('x-powered-by');

  app.use(createOxySecurityHeaders());
  /**
   * Deny-by-default CORS from `@oxy.so/core/server`, never a hand-rolled
   * allowlist: the shared helper echoes the exact matched origin, refuses to
   * reflect an arbitrary one, and never pairs a wildcard with credentials.
   *
   * The reviewer app at `crowdsource.oxy.so` needs no entry — the helper
   * already allows `oxy.so` and its ONE-label subdomains. The console at
   * `console.crowdsource.oxy.so` is two labels deep, outside that family, so
   * it is named here; without it every console call is discarded by the
   * browser after the backend has already answered it.
   */
  app.use(createOxyCors({ appOrigins: [CONSOLE_ORIGIN] }));
  app.use(compression());

  /**
   * Oxy's signed account events (`docs/architecture/account-erasure.md`). BEFORE
   * the JSON parser, because the body is a raw token rather than JSON, and
   * outside `/v1`, because the token itself is the authentication: neither a
   * service credential nor an Oxy session is a caller class this route has.
   */
  app.use('/webhooks', createAccountEventsRouter());

  /**
   * Oxy's signed file events (`docs/architecture/evidence-files.md`). BEFORE the
   * JSON parser, because the signature is over the RAW body, and outside `/v1`
   * for the same reason as the account events: the signature is the caller.
   */
  app.use('/webhooks', createOxyFileEventsRouter());

  app.use(express.json({ limit: '1mb' }));

  app.use('/health', healthRouter);

  /**
   * The application API (§10.2). Every route below authenticates a SERVICE
   * CREDENTIAL and derives its tenant from it. Reviewer and Trust & Safety
   * routes are a different caller class — an Oxy session — and will mount on
   * their own paths; neither may ever satisfy the other's middleware.
   */
  const v1: Router = Router();
  // Before anything routes: an old spelling becomes the current one.
  v1.use(renamedPaths);
  // Identity first: it is the one route that answers before a caller knows
  // which application it is.
  v1.use(identityRouter);
  v1.use(reportsRouter);
  v1.use(aidRouter);
  v1.use(casesRouter);
  v1.use(appealsRouter);
  v1.use(communityNotesRouter);
  v1.use(decisionsRouter);
  v1.use(webhookEndpointsRouter);

  /**
   * Every Oxy-session surface — reviewer, console, Trust & Safety — is limited
   * per PERSON, so the session is verified first and the shared limiter keys on
   * it; an anonymous caller is limited by address. The application API above is
   * not under it: its callers are tenants behind shared egress, already held to
   * their per-tenant quota (`modules/trust/quota.ts`).
   */
  v1.use(['/reviewer', '/console', '/trust-safety', '/me'], verifyOxySession(), limitOxySessions());

  /**
   * The Ethos ledger, after the session limiter so `/me` is limited per
   * person. Its `/ethos/*` routes are service-credential routes and are not
   * under that limiter (an application is held to its own limit). Each `/me` route also carries `requirePersonSession()`, so a person's
   * own standing needs a session and never a tenant.
   */
  v1.use(ethosRouter);

  /**
   * The reviewer API (§10.3). A different caller class entirely: an Oxy session,
   * verified through `@oxy.so/core/server`, carrying no tenant — a reviewer is
   * drawn across every application. A service credential never satisfies these
   * routes and an Oxy session never satisfies the ones above.
   *
   * Note there is no case id anywhere below. Every reviewer route is addressed
   * by ASSIGNMENT — or, for the history, by the authenticated reviewer alone —
   * which is what makes "nobody chooses the case they review" a property of the
   * routing table rather than a rule somebody enforces.
   */
  v1.use(reviewerRouter);
  v1.use(assignmentsRouter);
  v1.use(aidJuryRouter);
  v1.use(reviewsRouter);

  /**
   * The console (§4.2, §4.3). A THIRD authorization on the second caller class: the
   * same Oxy session as the reviewer surface, and then either an organization
   * membership or a Trust & Safety role.
   *
   * The two routers are separate because the audiences are a security boundary, not a
   * navigation choice. `consoleRouter` is scoped to one tenant on every route, derived
   * from the stored application row after a membership check; `trustSafetyRouter` sees
   * across tenants and every route on it requires a staff role. A developer cannot
   * reach the second, and neither can a service credential reach either — the shared
   * SDK does not recognise a service token as a session, so it never reaches a
   * handler.
   */
  v1.use(consoleRouter);
  v1.use(trustSafetyRouter);
  // Trust & Safety's Ethos controls: the same session and staff roles.
  v1.use(ethosStaffRouter);

  app.use('/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
