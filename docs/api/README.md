# API

Everything CrowdSource serves is under `/v1` on `https://api.crowdsource.oxy.so`
(`packages/backend/src/app.ts`). There is one deployment: no sandbox host, no
staging host. An application's own pre-production is a property of the *report*
(`source.environment`), not a different service to talk to.

| Document | Caller |
| --- | --- |
| [`application.md`](./application.md) | An application, with **verified workload identity or an external service credential**. |
| [`reviewer.md`](./reviewer.md) | A reviewer, holding an **Oxy session**. |
| [`console.md`](./console.md) | A developer with an **organization membership**, and Trust & Safety with a **staff role**. |
| [`person.md`](./person.md) | A person reading their own reputation, holding an **Oxy session** and nothing more. |
| [`aid.md`](./aid.md) | An Oxy service **acting for an applicant** (oxy ADR 0066): aid reviews. |
| [`webhooks.md`](./webhooks.md) | Not a caller — what CrowdSource sends *you*. |

The request and response *documents* are published as Zod schemas and generated
JSON Schema by `@crowdsource.you/contracts`, which is the same package the
server validates with. Where a shape below is not in that package — the HTTP
error body, the report receipt, the case view — it is a shape the backend
composes in the route file, and each section names the file.

## Six caller classes, and none of them substitutes for another

This is the part of the API easiest to get wrong when reading it quickly, so it
is stated first. Application service identities and user sessions are separate
lanes; user sessions have four distinct product authorizations, and one lane is
an Oxy service acting for a person.

| Class | Presents | Established by | Reaches |
| --- | --- | --- | --- |
| Application | Own Oxy workload bearer or bounded external service credential | `modules/tenancy/oxyApplicationAuth.ts` / `credential.service.ts` | `/v1/reports`, `/v1/cases`, `/v1/decisions`, `/v1/cases/{id}/appeals`, `/v1/webhook-endpoints`, `/v1/reputation/*` |
| Reviewer | An Oxy session | `modules/identity/oxySession.ts` + `modules/reviewer/reviewerAuth.ts` | `/v1/reviewer/*` |
| Developer | An Oxy session **and** an active organization membership | `modules/console/membership.service.ts` | `/v1/console/*` |
| Trust & Safety | An Oxy session **and** a staff role | `modules/console/consoleAuth.ts` | `/v1/trust-safety/*` |
| Person | An Oxy session, nothing else | `modules/identity/personSession.ts` | `/v1/me/*` |
| Applicant | An own Oxy service token **and** `X-Oxy-User-Id`, checked live by Oxy | `modules/aid/aidAuthority.ts` | `/v1/aid-reviews*` |

Three properties hold these apart, and each is structural rather than a rule
somebody remembers at each route:

- **A service credential cannot satisfy a session route.** Session verification
  is `createOptionalOxyAuth` from `@oxy.so/core/server`
  (`modules/identity/oxySession.ts`), which does not recognise a CrowdSource
  service token as an Oxy session, so the guard behind it answers `401`. A
  leaked integrator key therefore cannot read a console or an assignment.
- **An Oxy session cannot satisfy an application-API route.**
  `requireServiceCredential` (`modules/tenancy/serviceCredentialAuth.ts`) routes
  service JWTs through the shared Oxy service verifier and local credentials
  through the credential lookup. A user session is neither service authority
  nor an application credential; it cannot be promoted by its token shape.
- **A verified session by itself grants nothing.** Every Oxy account in
  existence authenticates. A reviewer profile is created on first sight in the
  `applicant` state and can decide nothing; a membership is granted by an
  organization `admin`; a staff role is a `trust_safety.<role>` application
  permission that Oxy answers from the person's role in the organization that
  owns CrowdSource (declared in Oxy's first-party registry, oxy ADR 0056), and
  CrowdSource has no route that confers one (`modules/console/consoleAuth.ts`).

The tenant follows from the class and is never named by the caller. An
application's `applicationId` comes from the external credential or the active
stored tenant binding of its verified Oxy service identity. Own workload access
uses no internal scope grant; external credentials retain their scope ceilings.
A console caller names an *application id in the
path*, and `organizationId` is read from the stored row before a membership is
checked (`console/membership.service.ts`, `resolveApplicationForMember`). A
reviewer carries no tenant at all — a juror is drawn across every application by
design.

## Errors

One shape, from `http/errorHandler.ts`, for every failure the service produces:

```json
{ "error": { "code": "conflict", "message": "…", "details": {} } }
```

`details` is present only when the failure has machine-readable context, and
carries scalars only — never reported material (`http/apiError.ts`,
`ApiErrorDetails`).

| Code | Status | Means |
| --- | --- | --- |
| `invalid_request` | 400 | The request is malformed — a missing `Idempotency-Key`, a body that is not JSON. |
| `unauthorized` | 401 | No usable credential or session. Answered with `WWW-Authenticate: Bearer realm="crowdsource"`. |
| `forbidden` | 403 | Authenticated, and the capability is not granted — a missing scope, too small a seat, a missing staff role. |
| `not_found` | 404 | No such object **or** not yours. Deliberately indistinguishable. |
| `conflict` | 409 | The same `externalReportId` arrived with a different body. |
| `payload_too_large` | 413 | Over the 1 MB body limit. |
| `unprocessable_envelope` | 422 | The document did not satisfy the contract. |
| `rate_limited` | 429 | Over the application's daily report quota. |
| `internal_error` | 500 | A defect on our side. The message is never the underlying error. |
| `service_unavailable` | 503 | A dependency this surface needs is not configured or not reachable. |

**Retry `408`, `425`, `429`, `500`, `502`, `503`, `504`. Do not retry anything
else** — that split is `RETRYABLE_STATUSES` in `packages/core/src/errors.ts`, and
`@crowdsource.you/core` exposes it as a `retryable` boolean on every error it
throws, so a delivery worker never has to re-derive it.

`401` and `403` are not interchangeable. A credential that authenticates but
lacks a scope is `403`, so an integrator adds the scope rather than rotating a
working key (`serviceCredentialAuth.ts`).

## What is not served

Naming these is the point of this section — but **a removed capability and an
unbuilt one look identical in a list, and only one of them should send somebody
off to build it**, so each says which it is.

**Superseded — do not build:**

- **The upload route.** A presigned-upload design existed and was replaced by the
  Oxy media chokepoint before it was implemented; the client's `src/uploads.ts`
  was deleted and `AssetRefSchema` now requires a bare `fileId`. See
  [`application.md`](./application.md#evidence).

**Deliberately absent, and must stay absent:**

- **Any reviewer route that takes a case id, and any case search.** Every
  reviewer route is addressed by assignment
  (`modules/sortition/assignments.routes.ts`), which is what makes "nobody
  chooses the case they review" a property of the routing table rather than a
  rule somebody enforces.
- **Any route that grants a Trust & Safety role.** Privileged authority must not
  be self-grantable: roles are Oxy application permissions held through a role
  in the organization that owns CrowdSource, declared in code in Oxy's
  first-party registry. Nobody, here or in the Oxy Console, grants one to a
  person.

**Not built yet:**

- **Enforcement acknowledgements, the policy registry and the schema registry.**
  `crowdsource:enforcement:write`, `crowdsource:policies:manage` and
  `crowdsource:schemas:manage` are grantable scopes
  (`modules/tenancy/scopes.ts`) with no route behind them.
- **The reputation consequence engine** (conduct strikes, standing, identity
  bindings and the decision-to-effect bridge). The ledger, the catalog and the
  jury-gated deduction path are served (`modules/reputation/`); the engine that
  turns a final decision into effects on its own is not built, and until it is,
  a deduction reaches the ledger only when the reporting application names the
  jury decision behind it.
- **Any anonymous read of anyone's reputation, and any third-party read without
  the person's consent.** Oxy served a balance to anyone without a token; that is
  the behaviour this replaces. A third party is refused until the consent grant
  exists (`modules/reputation/access.ts`).
- **A leaderboard.** Oxy served a public ranking of people; ranking people
  against each other publicly is not something the ledger offers.

**Elsewhere, not missing:**

- **The webhook endpoint list.** The application API defines exactly two
  webhook-management routes and serves two; the list is on the console surface
  (`GET /v1/console/applications/{id}/webhook-endpoints`), which closes the gap
  without widening the application API.

Every bullet above is asserted by `docsClaims.test.ts` against the routing table
— a route that appears for any of them fails the build rather than quietly
making this section wrong.
