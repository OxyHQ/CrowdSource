# Application API

The surface an application talks to, authenticated by **verified service identity**:
own Oxy workload authority or a bounded external credential.
An Oxy session never satisfies any route here — see
[the four caller classes](./README.md#four-caller-classes-and-none-of-them-substitutes-for-another).

Most integrators should not write these calls by hand. `@crowdsource.you/core`
composes the envelope, the digests, the principal refs and the idempotency key,
and getting any of those wrong has consequences that surface days later. This
document is the contract underneath it, for people debugging it or writing a
client in another language.

## Authentication

Own Oxy applications use `crowdSourceForOxyService({ oxy })` from the public
SDK. Its shared transport presents a workload token for CrowdSource's exact
receiving audience. The receiver verifies it through Oxy's live service
middleware, then resolves the active stored application and organization
binding (`modules/tenancy/oxyApplicationAuth.ts`). Own authority carries no app
scopes or consent grant; tenant isolation, operation policy and privileged
reviewer/staff boundaries still apply.

Oxy-issued external service tokens also pass through the shared verifier. They
remain external and retain their live scope ceilings; an official application
name does not promote a customer credential to own workload authority.

External CrowdSource-issued application credentials retain the following format:

```
Authorization: Bearer <credentialId>.<secret>
```

That is the token `POST /v1/console/applications/{id}/credentials` returns as
`token`. It is **not** the same string as `CROWDSOURCE_SERVICE_KEY`, which is
`applicationId:credentialId:secret` — see
[the integration guide](../integration.md#the-service-key-has-three-parts-and-the-console-shows-two).

`applicationId` is derived from the verified Oxy service identity's stored tenant binding
or the external credential (`modules/tenancy/credential.service.ts`), never
from a caller-supplied account or application header. The Case
Envelope carries a copy so a mismatch can be **detected**: ingress compares it
to the verified application id and refuses with `403` plus an
`application_mismatch` audit row (`modules/ingestion/envelopeValidation.ts`).

Every authentication failure is the same `401` with the same message, whether
the credential id was unknown, the secret wrong, the credential revoked or
expired, or the application suspended. The distinction is in the operator's
audit trail, not in the response.

## Scopes

Route operation names remain visible at each mount point. For external
credentials they are scope ceilings; own verified workload authority does not
require or fabricate a scope list. Privileged operations remain outside the
application lane in both cases. Grantable to an external application credential
(`modules/tenancy/scopes.ts`, `APPLICATION_SCOPES`):

`crowdsource:reports:write` · `crowdsource:reports:read` ·
`crowdsource:cases:read` · `crowdsource:appeals:write` ·
`crowdsource:enforcement:write` · `crowdsource:webhooks:manage` ·
`crowdsource:policies:manage` · `crowdsource:schemas:manage` ·
`crowdsource:community-notes:write` · `crowdsource:community-notes:read` ·
`crowdsource:reputation:write` · `crowdsource:reputation:read`

Not grantable at any seat (`PRIVILEGED_SCOPES`): `crowdsource:decisions:emit`,
`reputation:moderation:apply`, `crowdsource:trust-safety:operate`. Asking for
one is refused rather than filtered out, at both the console's request schema
and in `issueApplicationCredential` — a caller that believed it was getting the
ability to move a reputation figure must not be handed a lesser credential
quietly.

The last three grantable scopes have **no route behind them yet**. A credential
holding `crowdsource:enforcement:write` can do nothing with it today.

## Routes

| Method | Path | Scope |
| --- | --- | --- |
| GET | `/v1/applications/me` | — |
| POST | `/v1/reports` | `crowdsource:reports:write` |
| GET | `/v1/reports/{reportId}` | `crowdsource:reports:read` |
| GET | `/v1/cases/{caseId}` | `crowdsource:cases:read` |
| POST | `/v1/cases/{caseId}/appeals` | `crowdsource:appeals:write` |
| GET | `/v1/decisions/{decisionId}` | `crowdsource:cases:read` |
| POST | `/v1/webhook-endpoints` | `crowdsource:webhooks:manage` |
| POST | `/v1/webhook-endpoints/{webhookEndpointId}/rotate-secret` | `crowdsource:webhooks:manage` |
| POST | `/v1/community-notes` | `crowdsource:community-notes:write` |
| POST | `/v1/community-notes/assignments` | `crowdsource:community-notes:write` |
| POST | `/v1/community-notes/{noteId}/withdraw` | `crowdsource:community-notes:write` |
| POST | `/v1/community-notes/{noteId}/ratings` | `crowdsource:community-notes:write` |
| GET | `/v1/community-notes/shown` | `crowdsource:community-notes:read` |
| GET | `/v1/community-notes/principals/{principalId}/notes` | `crowdsource:community-notes:read` |
| GET | `/v1/community-notes/principals/{principalId}/ratings` | `crowdsource:community-notes:read` |
| GET | `/v1/reputation/rules` | — |
| POST | `/v1/reputation/awards` | `crowdsource:reputation:write` |
| GET | `/v1/reputation/subjects/{userId}/balance` | `crowdsource:reputation:read` |

The reputation routes are described under [Reputation](#reputation).

`GET /v1/applications/me` answers with the application and organization the
caller authenticated as. It is the only route with no scope: it returns the
caller's own identity, which it has already proven, and reads nothing else.

It exists for first-party Oxy services, which authenticate with an Oxy service
token and therefore hold no credential to read an application id out of — a
report envelope names its application (§5.1) and the server refuses one that
disagrees, so a client that cannot name itself cannot file a report. A client
holding a CrowdSource service key never needs this route: the id is inside the
key.

That is the whole application API. There is no search route and no delete route
anywhere on it, and no list of cases or reports. The only lists are a principal's
OWN community notes and ratings, each bounded to the newest 50.

---

## `POST /v1/reports`

`Idempotency-Key` is **required** (`modules/ingestion/reports.routes.ts`), 1–255
characters of `[A-Za-z0-9._:-]`. A missing or malformed one is `400`. The SDK
sends `report.<externalReportId>`.

Body: `{ externalReportId, envelope }` — the envelope is
`CaseEnvelopeSchema` from `@crowdsource.you/contracts`, and the outer
`externalReportId` must equal the one inside it.

Answers **`202`** and only `202`:

```json
{ "reportId": "…", "caseId": "…", "status": "received", "merged": false }
```

`status` is one of `received`, `merged`, `invalid`, `withdrawn`, `closed`
(`REPORT_STATUSES`). `merged` is true when this report joined a case another
report had already opened.

**`202` means the report is stored and durable rows exist for everything that
happens next.** It does not mean a jury exists, a panel was drawn, or anything
downstream ran. The decision arrives later, over a webhook.

Call it **from your own delivery worker, not from the request handler that
answered the user.** A `2xx` from *your* application means the report is stored
locally with a retry path; this call is what eventually makes it CrowdSource's
problem, and it is allowed to fail.

### The failures worth handling separately

| Status | When |
| --- | --- |
| `409` | The same `externalReportId` arrived with a **different** body. Ingress fingerprints the whole `{ externalReportId, envelope }`. Not retryable — the payload has to change. |
| `422` | The envelope did not satisfy the contract. |
| `403` | The envelope names a different `applicationId` than the credential, or the application's standing is `restricted`. |
| `429` | Over the standing's `reportsPerDay`. |

The `409` is the one that bites. **Nothing your client composes may vary between
two deliveries of the same report** — an invented timestamp, a random resource
id, an unsorted list. The symptom is not an error anybody sees at integration
time; it is a legitimate outbox retry becoming a permanent `409` days later,
surfacing as moderation work stuck in a queue. This is why the SDK derives
resource ids positionally, derives principal refs from the identity, and gives
`source.submittedAt` no default.

Ingress refusals are audited before they are thrown, with a closed reason code:
`schema_invalid`, `application_mismatch`, `unsafe_resource_url`,
`policy_unknown`, `payload_conflict` (`modules/audit/audit.collection.ts`).

## `GET /v1/reports/{reportId}`

```json
{ "reportId": "…", "externalReportId": "…", "caseId": "…",
  "status": "received", "receivedAt": "2026-07-30T00:00:00.000Z" }
```

A read that hits writes a `report.receipt.read` audit row. A miss writes
nothing: a `404` is indistinguishable from "belongs to another tenant" by
design, so auditing misses would fill one tenant's trail with another tenant's
probing.

## `GET /v1/cases/{caseId}`

An application may look up a case it was given the id of. There is **no case
search and there will not be one**.

```json
{ "caseId": "…", "status": "…", "subject": { "externalId": "…", "type": "social.post" },
  "policy": { "policySetId": "crowdsource.baseline", "version": "2026.07" },
  "taxonomyVersion": "2026.1", "allegationCodes": ["…"], "reportCount": 1,
  "sensitivityClass": "standard", "currentRevision": 1,
  "decision": null, "createdAt": "…", "updatedAt": "…" }
```

`decision` is the revision currently in force, or `null` before one is
published. A superseded revision stays readable by id, and
`supersedesDecisionId` chains backwards through every revision.

Withheld deliberately (`modules/cases/case.service.ts`, `findCaseView`):
`priorityScore` and `reviewPool` (internal queue position and specialist
routing — an application could game them), `reporterFingerprints`,
`contentSnapshot`, and `incidentId`.

## `GET /v1/decisions/{decisionId}`

Returns `DecisionSchema` from the contracts package:

- `id`, `caseId`, `revision`, `status` (`provisional` | `final` | `superseded` |
  `corrected`), `publishedAt`
- `outcome` — one of `violation`, `no_violation`, `insufficient_context`,
  `inconclusive`, `content_unavailable`, `duplicate`, `escalated`
- `contextSufficiency`, `confidence`
- `findings[]` — `{ code, resourceIds, severity, scope, context?, attribution?,
  policyRuleIds? }`
- `recommendedActions[]` — `{ action, targetResourceIds? }`. Objects, not bare
  strings: a decision recommending removal without saying what to remove is not
  actionable. `targetResourceIds` is absent for the actions that are about the
  case rather than a resource (`escalate`, `no_global_effect`, `no_action`).
- `jury` — `{ size, decisiveVotes, winningVotes, agreement, specialistPresent }`.
  **Aggregates only.** No reviewer id, no individual vote, ever.
- `policyVersions` — `{ taxonomy, application, oxyConduct }`, all three, always
- `supersedesDecisionId` — absent on revision 1, required after it

**A published decision is never edited, only superseded.** An appeal opens a new
revision that supersedes the old one; the old one keeps its id and its content.

`inconclusive` is its own outcome and must never be presented as, or grouped
with, `no_violation`. Absence of consensus is neither guilt nor innocence.

## `POST /v1/cases/{caseId}/appeals`

Also requires `Idempotency-Key`, for the same reason: two appeals of two
different revisions can carry byte-identical content, so content cannot tell a
retry from a new filing.

```json
{ "appellantExternalPrincipalId": "…",
  "reason": "policy_misapplied",
  "authorContext": { "statement": "…", "resourceIds": ["res_subject"], "fields": {} } }
```

`reason` is one of `context_missing`, `policy_misapplied`, `finding_incorrect`,
`exception_applies`, `not_responsible`, `procedural_error`.

`201` on a filing, `200` on a retry of one already stored. The appeal and the
revision it opened both exist by the time this answers; what is asynchronous is
the jury.

Three independent facts must hold, and none substitutes for another
(`modules/appeals/appeals.routes.ts`):

1. the credential holds `crowdsource:appeals:write`;
2. the case belongs to that tenant, is decided at its current revision, and the
   decision carries an appealable consequence — `violation`, `inconclusive` or
   `insufficient_context` (`modules/appeals/appeal.service.ts`,
   `APPEALABLE_OUTCOMES`);
3. `appellantExternalPrincipalId` appears in the case's
   `contentSnapshot.principals` — the principals the reported **material**
   points at. A reporter is referenced by an allegation and never by the
   material, so a reporter cannot appeal a decision that went against somebody
   else.

The application files on the author's behalf because CrowdSource never sees an
application's users. `authorContext.statement` is redacted once, at ingress, and
the raw bytes are never stored: URLs removed, bidi overrides and zero-width
characters stripped, contact details and identifier-shaped numbers masked. The
hostile text itself survives — an author defending a post that quoted a threat
has to be able to quote it back. See
[the appeals ADR](../architecture/appeals.md) for every choice and its reason.

## Community notes

Reader-written context under an application's subjects, shown once raters of
different viewpoints agree it is helpful. A separate mechanism from moderation:
it never opens a case, feeds a decision or produces a reputation effect. See
[the community notes ADR](../architecture/community-notes.md) for every choice
and its reason. Every `POST` requires `Idempotency-Key`.

- `POST /v1/community-notes` writes a note for `authorPrincipalId` about
  `externalSubjectId`, naming the subject's author in `subjectAuthorPrincipalId`.
  `201`, or `200` on a retry. `409` for a second note by the same writer on the
  same subject (a note is never rewritten); `429` past five notes per writer per
  rolling day.
- `POST /v1/community-notes/{noteId}/withdraw` — only the writer; anyone else's
  note answers `404`, so authorship is not disclosed.
- `POST /v1/community-notes/assignments` draws up to ten notes for one rater:
  still `needs_ratings`, in the rater's languages (primary subtag), not written
  by them and not on a subject they authored. A retry with the same key returns
  the same batch. Assignments expire after 24 hours.
- `POST /v1/community-notes/{noteId}/ratings` — `403` unless the note was
  assigned to that rater; `409` if already rated, expired or withdrawn. Reasons
  must belong to the rating given. Every rating queues a rescore of the tenant's
  notes, which may emit `community_note.status_changed`.
- `GET /v1/community-notes/shown?subjects=a,b` — at most one shown note per
  subject, 1–50 subjects. Unaudited: it is a feed page's read.
- `GET /v1/community-notes/principals/{principalId}/notes|ratings` — that
  principal's own notes, or ratings with the notes they rated.

A note returned by any of these carries no principal, no rating count and no
score.

## Reputation

One reputation system serves every person and every application: a public
catalog of rules, an append-only ledger of every change to anyone's points, and
a balance derived from it ([ADR 0004](../architecture/0004-one-reputation-system.md)).
Every route below except the rules answers `503` until the ledger is enabled (a
database setting, off when there is no row).

### `GET /v1/reputation/rules`

The active catalog: `{ version, rules[] }`. Each rule carries `ruleId`, `points`,
`category`, a plain-words `description`, `cooldownInMinutes`, `oncePerUser`,
`reportableBy`, `requiresDecision` and any `limits`. The catalog is data
(`modules/reputation/catalog/`), versioned, and never re-prices a row already
written: a ledger row keeps the `rulesVersion` that priced it.

### `POST /v1/reputation/awards`

Report that an action the catalog prices occurred.

```json
{
  "userId": "…",
  "ruleId": "lease_signed",
  "sourceEventId": "lease_8841_signed",
  "evidence": { "kind": "signed_event", "reference": "lease_8841", "digest": "sha256:…" },
  "actorId": "…",
  "decisionId": "dec_…"
}
```

- **There is no `points` field, and no `reason` or `metadata`.** The figure and the
  words the person reads both come from the rule, so an application cannot say
  "give this person N points" and has no field to carry case material in. The body
  is strict: an unknown field is a `400`.
- **`sourceEventId` is required** and `(application, sourceEventId)` is unique, so a
  retry answers `200` with the first row (`created: false`) and never pays twice.
  The same key with a different person or rule is a `409`.
- **`evidence` is required** and is a reference, never the material.
- **`actorId`** names the person who caused it (an endorser). When it is the person
  the action is about, the report is a self-claim: it is recorded at **0 points**.
- **`decisionId`** is required for every deduction and for any gain that is not
  objectively verifiable (`requiresDecision`), and refused for one that is. It must
  name a FINAL decision of the caller's own application, from a panel of at least
  five jurors with at least three of every five agreeing (the outcome must be
  `violation` for a deduction). A deduction is appealable for 30 days.
- **Limits are the ledger's.** A rule's `limits` (per person lifetime and per day,
  per actor per day, once per actor and person) are enforced here under advisory
  locks, not by each application counting; an award past one is recorded at 0
  points with the reason, so a retry stays idempotent.
- Only a trusted application can move points (`403` while in the sandbox), and
  every current rule is reportable only by an Oxy service (`reportableBy:
  first_party`): an external application holding the scope is refused with `403`.
- One event moves at most 50 points, and the ledger refuses a deduction with no
  decision whatever the code path.

### `GET /v1/reputation/subjects/{userId}/balance`

`{ userId, total, trustTier }`: the summary and nothing else. The positive and
negative split, the per-category breakdown, the influence weights and the
reliability scores are the platform's judgements about a person and are served
only to that person (see [`person.md`](./person.md)).

A first-party Oxy service reads it. **A third party is refused (`403`, `reason:
consent_required`) until the person's consent for that application exists**, and
there is no consent grant yet. There is no anonymous read.

## `POST /v1/webhook-endpoints`

```json
{ "url": "https://example.com/webhooks/crowdsource", "eventTypes": ["case.decided"] }
```

`201` when the endpoint was created, `200` when an existing URL was updated.
**An update mints no secret**, which is what makes this safe to run on every
boot — re-registering will never invalidate the secret your running process is
verifying with. The corollary: re-registering cannot *recover* a secret you
failed to store.

```json
{ "webhookEndpointId": "…", "url": "…", "eventTypes": ["case.decided"],
  "status": "active", "disabledReason": null, "createdAt": "…", "updatedAt": "…",
  "secret": { "version": 1, "value": "…", "signingStartsAt": "…" } }
```

`secret` is present **only when this call minted one**, and appears in that one
response and nowhere else ever.

`503` when the deployment has no usable `WEBHOOK_SECRET_ENCRYPTION_KEY`: an
endpoint that existed without a secret could never be delivered to, and the
failure would surface days later as silence.

## `POST /v1/webhook-endpoints/{id}/rotate-secret`

```json
{ "overlapSeconds": 28800 }
```

`0` is an immediate cutover, which is what a leak needs. Omitted, the default is
a working day.

```json
{ "webhookEndpointId": "…",
  "secret": { "version": 2, "value": "…", "signingStartsAt": "…" },
  "previousSecret": { "version": 1, "expiresAt": "…" } }
```

`signingStartsAt` is what makes the overlap a procedure rather than a guess:
deliveries begin carrying the new signature at that instant, and the old secret
stays valid until `previousSecret.expiresAt`. Serve both in between and no
delivery is dropped — `@crowdsource.you/core/express` reads the retiring one from
`CROWDSOURCE_WEBHOOK_SECRET_PREVIOUS`.

## Evidence

**There is no upload route, and it was superseded rather than left unbuilt.** A
presigned-upload design existed; the Oxy media chokepoint replaced it before it
was implemented, the client's `src/uploads.ts` was deleted, and `AssetRefSchema`
now **requires** a bare Oxy `fileId`. That distinction matters: an unbuilt
endpoint sends somebody off to build it, and this one must not be built. The
bytes live behind the one chokepoint the ecosystem already uses, so there is no
second place for bytes to be, no presigned URL to leak and no bucket to
configure.

```ts
attachments: [{
  type: 'image',
  asset: {
    fileId: file.id,                 // YOUR Oxy file — never a URL
    mimeType: 'image/jpeg',
    sha256: `sha256:${file.sha256}`, // the bytes that file holds
    url: post.remoteImageUrl,        // optional provenance. Never fetched.
  },
}]
```

**Every evidence file is checked at ingress** (`modules/evidence/evidenceFiles.ts`):
Oxy must say it is active, owned by the tenant application's bound Oxy
application or the tenant organization's Oxy account, and holding exactly the
declared `sha256`. Anything else is `422 unprocessable_envelope`, audited as
`evidence_unverified`; Oxy unreachable is `503`. A retry of a report already
stored is answered as the replay it is even if its file has since gone. How to
obtain such a file is in
[the integration guide](../integration.md#attaching-media--upload-the-evidence-as-yours-then-name-its-file-id).

`asset.url` is a **provenance record and never a fetch target**. Nothing
resolves it. Fetching it would tell that host exactly when its content is under
review, and would deliver live bytes instead of the version the case pins.

**The bytes are pinned by ownership and reference, not by a copy.** A file id
names immutable, content-addressed bytes, and the check above proves they are
the ones declared. While a case uses the file, CrowdSource holds an Oxy reference
to it (entity type `case`), so the owning application cannot delete it and Oxy
never garbage-collects it; the reported content's author never owned it. What
can still take it away is Oxy itself (a rights or privacy takedown), the owning
ORGANIZATION account deleting its own file, or the file being trashed or made
private — and each arrives as a signed file event that withholds the file from
the jury (`retrievable: false`, no `fileId`) and audits why, rather than leaving
a reviewer to find a broken image. The design, the reference worker, the
nightly reconciliation and the events are in
[`docs/architecture/evidence-files.md`](../architecture/evidence-files.md).

## Machine-checked claims

Compared against the code by
`packages/backend/src/__tests__/docsClaims.test.ts`. The route table above is
checked too — every documented row must exist, every served route must be
documented, and every one of them must be behind a service credential.

```docs-claims
application-scopes: crowdsource:reports:write, crowdsource:reports:read, crowdsource:cases:read, crowdsource:appeals:write, crowdsource:enforcement:write, crowdsource:webhooks:manage, crowdsource:policies:manage, crowdsource:schemas:manage, crowdsource:community-notes:write, crowdsource:community-notes:read, crowdsource:reputation:write, crowdsource:reputation:read
privileged-scopes: crowdsource:decisions:emit, reputation:moderation:apply, crowdsource:trust-safety:operate
decision-outcomes: violation, no_violation, insufficient_context, inconclusive, content_unavailable, duplicate, escalated
report-statuses: received, merged, invalid, withdrawn, closed
appealable-outcomes: violation, inconclusive, insufficient_context
appeal-reasons: context_missing, policy_misapplied, finding_incorrect, exception_applies, not_responsible, procedural_error
decision-finding-fields: code, resourceIds, severity, context, scope, attribution, policyRuleIds
error-codes: invalid_request, unauthorized, forbidden, not_found, conflict, payload_too_large, unprocessable_envelope, rate_limited, internal_error, service_unavailable
ingress-refusal-reasons: schema_invalid, application_mismatch, unsafe_resource_url, policy_unknown, payload_conflict, evidence_unverified
evidence-module-files: contentSnapshot.ts, evidenceFiles.ts, evidenceReferences.ts, fileEvents.routes.ts, fileEvents.service.ts, oxyFiles.ts
```
