# Engineering rules and the reasoning behind them

> Moved out of `AGENTS.md` unchanged. The one-line rules stay there; this is why
> each of them exists, and the incidents that produced them.

## Architecture, packages and the integration surface

Each package README says what it holds. **Do NOT record per-package build status in this file.** The sentence that used to sit here said the reviewer app was "the foundation without review surfaces" long after `packages/reviewer/app/(app)/review.tsx`, `recuse.tsx`, `history.tsx`, `training.tsx`, `reliability.tsx` and `wellbeing.tsx` had all shipped, so it read as an instruction not to go looking. Read the tree.

**Rebuild `contracts` before believing a red typecheck.** `@crowdsource.you/contracts` is consumed through its BUILT `dist` — the backend and every entry point of `@crowdsource.you/core` import the published shape, never `src`. After any rebase or checkout that pulls in a contracts change, every other package still compiles against the previous build and reports the newly-landed symbols as missing (`TS2305`) in files nobody touched. It reads exactly like someone else's broken commit. `cd packages/contracts && bun run build` first; only an error that survives that is real.

The four integration packages target **near-zero configuration**, which is a product requirement rather than a nicety: one environment variable and the object being reported. Two consequences bind every change to them.

- **`applicationId` is read off the credential, and there is no surface that can carry one.** The service key an integrator configures is `applicationId:credentialId:secret` — the three values `issueApplicationCredential` already returns, joined — so the client knows its own application without being told. Never add an `applicationId` option, field or parameter; the envelope's copy exists so a mismatch can be DETECTED, and the credential is its only source.
- **A default must be a pinned version, never "whatever is current".** `DEFAULT_POLICY` in `packages/core/src/defaults.ts` names an immutable published version and MUST equal `BASELINE_POLICY_SET_ID`/`BASELINE_POLICY_VERSION` in the backend's `policyBaseline.ts`; `core/src/__tests__/defaults.test.ts` reads that file and asserts it. A resolved-at-ingress "latest" would move the policy under an application that changed nothing and would split §7.3's dedup key, giving one post two cases.
- **Nothing the client composes may vary between two deliveries of the same report.** Ingress fingerprints the whole `{ externalReportId, envelope }` to detect §10.5's payload conflict, so an invented timestamp, a random id or an unsorted list turns a legitimate outbox retry into a permanent 409 — silently, days later, as moderation work stuck in a queue. This is why resource ids are positional, principal refs are derived from the identity, and `source.submittedAt` has no default.
- **`packages/core/src/outbox` (published as `@crowdsource.you/core/outbox`) owns the adopter's half, and an adopting application writes only four things**: its subject providers, its category→allegation mapping, its enforcement tables plus one `apply`, and its own report model. Anything an application would otherwise copy — the transactional outbox, delivery, the webhook receiver, cross-instance dedupe, decision application, the enforcement claim and the enforcement PLANNING ALGORITHM — belongs here, not in seven repos. The planner is shared even though its tables are per-app for one reason worth restating: a correction arrives as `no_violation` + `no_action`, meaning "take no NEW action" rather than "leave what you already did in place", and mapping it straight through leaves the removed object removed forever with no error, no log line and no failing test. Its PostgreSQL suite runs against a real server rather than a mocked driver; a fake cannot prove transactions, catalogue constraints or `SKIP LOCKED` concurrency.
- **Every guard in that suite is mutation-proven.** `packages/core/scripts/test-invariants.mjs` deletes each guard in turn, confirms the mutated tree still type-checks, and asserts the SPECIFIC named test goes red — a mutation nobody's test catches is not a guard. The active table contains **thirteen** mutations (6 shared, 7 PostgreSQL), with a per-bucket floor so the storage-specific guards cannot silently stop executing. A mutation whose failure mode is a timeout carries no information; PostgreSQL contention tests therefore use a bounded pool `statement_timeout` and fail fast by name.

### Backend

A **modular monolith**, deliberately — not microservices. Module boundaries are explicit so a module can be extracted later (evidence processing, webhook delivery and sortition first), but nothing is deployed separately.

- `src/app.ts` builds the HTTP application and opens no connections, starts no timers and registers no process handlers. `server.ts` owns all of that. Keep that split: it is what lets the application be tested without a runtime around it.
- Modules mount in `src/app.ts` as they are built: tenancy, ingestion, evidence, cases, policy registry, triage, sortition, review, consensus, decision, webhook delivery, reputation bridge, operations.
- Cross-module communication goes through the **outbox** (see the invariant below). Never call another module's service directly across that boundary.
- Every consumer is at-least-once. Record the processed event id or rely on an equivalent unique index; the domain must tolerate replay.

### BullMQ is dispatch. It is NEVER the durable record.

The plan specified SQS: replicated, durable, with DLQs. What CrowdSource actually runs is a single-node `cache.t4g.micro` Valkey — **no replica, no failover, no snapshots** — shared with six live backends and running `maxmemory-policy=noeviction`. A node replacement (routine AWS maintenance counts) or an out-of-memory condition loses or refuses queued jobs: case ingestion, webhook delivery, consensus recalculation, retention, reputation effects.

That is survivable ONLY because of the outbox, so with this queue the outbox is load-bearing rather than good practice:

- A domain write and its outbox row commit in **ONE PostgreSQL transaction**. The dispatcher then reads the durable row and may enqueue a wake-up hint.
- **Never enqueue work that is not already recorded in the outbox.** A job is a hint that work is pending, never the only evidence that it exists. If the queue is wiped, every pending job must be re-derivable by re-reading the outbox.
- A dropped job is therefore a delay. Work enqueued without its outbox row is lost moderation work with no trace — and it fails silently until the day a node is replaced.
- **Nothing in infrastructure enforces this.** It holds only by review, exactly like the tenant-isolation rule above.
- Boot reaches PostgreSQL before listening. Tenant-owned transactions enter through `withTenantTransaction`, so their RLS parameters and domain/outbox writes share one connection and one commit.

BullMQ mechanics on the shared Valkey: queue names and custom job ids cannot contain `:`; connections need `maxRetriesPerRequest: null`; `REDIS_URL` must carry an explicit non-zero database index, or two Oxy backends elect one leader between them and consume each other's jobs — restore that guard in `deploy-aws.yml` with the first queue. Any module-level `setInterval` singleton calls `.unref?.()`.

## Where the plan and the ecosystem disagree, the ecosystem wins

`.plan/PLAN.md` is binding on **product**: the invariants above, the Case Envelope contract, the case lifecycle, sortition and consensus, the privacy model. Its **plumbing** choices were made without context on Oxy and defer to `~/AGENTS.md` and `~/Oxy/AGENTS.md`. Divergences decided so far — each owed an ADR:

| Plan § | Plan says | CrowdSource does |
| --- | --- | --- |
| 12.3 | RDS PostgreSQL | PostgreSQL + Drizzle, separately named database and two roles |
| 12.3 | SQS + DLQ | BullMQ over the existing Valkey |
| 12.3 | S3 + KMS evidence bucket | `cloud.oxy.so` via `oxyServices.getFileDownloadUrl` |
| 12.4 | sandbox + staging + production | production only, like every other Oxy app |
| 12.7 | Row Level Security | enabled and forced on every tenant-owned table |
| 12.7 | relational constraints | PostgreSQL primary, unique and check constraints |

Apply the same rule beyond this table. Anything the ecosystem already solves once — session handling, device-first cold boot, media resolution — is consumed from the shared SDK, never reimplemented here, and a bug in `@oxy.so/*` or Bloom is fixed upstream, never patched locally.

### Persistence

`@crowdsource.you/core/outbox` (`packages/core/src/outbox`) and `@crowdsource/backend` persist to PostgreSQL. Files go through the Oxy media chokepoint, and Valkey holds nothing that must survive.

Production requires the two-role/RLS provisioning: the migrator role owns the schema, and the application role owns nothing and stays subject to forced RLS.

Database identity comes from the PostgreSQL URL and every migration also requires an explicit `--target-database=<name>`. The runtime receives only the non-owner application credential; the serving task must never carry the migrator credential.

### Multi-tenancy — the invariant most likely to be broken

PostgreSQL makes isolation a database property here: tenant-owned tables have RLS enabled and forced, and the non-owner application role cannot bypass it. `packages/backend/src/db/tenantScope.ts` creates authenticated contexts; `withTenant` / `withTenantTransaction` install them with `SET LOCAL`:

- A `TenantContext` is built ONLY by `createTenantContext`, from the authenticated service credential — never from a request body, path parameter, query string or header. A tenant id the caller can choose is not isolation, it is an IDOR.
- Every read and write on a tenant-owned table goes through an explicitly scoped repository under `withTenant` / `withTenantTransaction`. Routes and services never install RLS variables themselves.
- Supplying a tenant key yourself is rejected with a throw, not silently corrected — the belief that a caller picks the tenant is the bug, and it has to surface in tests.
- Cross-tenant correlation happens ONLY through `Incident`, in a privileged module that never returns another tenant's data to an application-API caller.
- Public ids are ULID or UUID, never sequential.

### Idempotency lives in unique compound indexes

These PostgreSQL unique indexes/constraints are **required** — every one of them is what makes a retry safe rather than duplicating a case, a review or a penalty. Create each with the table that owns it:

- `applicationId + externalReportId` — a report is delivered once.
- `applicationId + idempotencyKey` — a retry returns the same `reportId`.
- `applicationId + externalSubjectId + contentHash + policyVersion` — the case dedup key.
- `caseId + reviewerId + decisionRevision` — one review per juror per revision.
- `applicationId + idempotencyKey` on `community_notes` and `community_note_ratings` — a retried note or rating returns the stored one.
- `applicationId + externalSubjectId + authorPrincipalId` — one community note per writer per subject.
- `applicationId + noteId + raterPrincipalId` on ratings and assignments — one rating, and one live assignment, per rater per note.
- `applicationId + noteId + revision` — one community note status revision per number.
- `webhookEndpointId + eventId` — one logical delivery, many attempts.
- `incidentId + principalId + effectType + decisionRevision` — one reputation effect per incident and revision.
- Plus operational indexes: case `status + priority + createdAt`, and the reviewer eligibility dimensions (category, language, state, sensitivity).

### Reviewer test isolation is a registry, not a convention

A case belongs to a tenant; a reviewer belongs to none — `candidatePool.ts` deliberately draws across tenants. `fileParallelism: false` runs integration files sequentially against one disposable PostgreSQL database, so a reviewer profile an earlier file created is still there when a later file draws a panel. The only thing that keeps two files apart is §8.2's eligibility rule: a reviewer must hold BOTH a case's taxonomy family and its language. That used to be a convention stated in a comment. `reviewerAppContract.integration.test.ts` and `appeals.integration.test.ts` each privately claimed `(harassment, ast)`, and the collision surfaced as an order-dependent flake.

It is now `packages/backend/src/__tests__/support/reviewerAxes.ts`: a registry mapping test-file basename → named `(family, language)` cells, gated by `reviewerAxes.test.ts`, which asserts both distinctness AND completeness (every file that seeds reviewer profiles has an entry, behind a minimum-file-count floor). Distinctness alone is nearly worthless — it's trivially satisfied by a registry that forgot a file; completeness is what makes distinctness mean anything. **Take a cell from the registry; never declare a family/language pair inline.**

Two things worth stating plainly, because a reader will otherwise assume the opposite: `hate` is not unclaimed — `sortitionPanel.integration.test.ts` serves it in its own mutation control at the end of the file, and the reservation is against every OTHER file, not that one. And the eligibility match is exact array-contains on the string, so `ast` and `ast-ES` do NOT collide — region variants are not equivalent here.

**If you're checking whether this class of bug is present, assert on the FILE count, not the test count.** A collision manifests as a hook throwing (a `beforeAll` that draws the wrong panel), which Vitest reports as `Test Files 1 failed` while the line most people skim reads `Tests 40 passed | 3 skipped` — zero tests marked `failed`, because a thrown hook skips the tests under it rather than failing them individually. A detection script that greps for `Tests .*failed` reads a run with the bug present as a clean baseline. Verified against this repo's actual Vitest 4 output, not assumed. The backend now runs on `bun test`, which reports the same collision differently: one failed test named `(unnamed)` under the describe block, and the tests the hook guarded vanish from the total rather than counting as skipped (measured on Bun 1.4.3). A run with the bug therefore shows `1 fail` and a SMALLER test count, which is what the CI floor and the fail count catch.

### Reviewer app

Expo Router + React Native Web from one codebase. `app/_layout.tsx` is the SOLE authority for the `(auth)` ↔ `(app)` group swap — a child screen must never navigate across that boundary on the same signal.

Case material must never reach device storage, logs or analytics. `utils/storage.ts` is for preferences only; anything the server issues belongs to the SDK's secure session storage.

## The environment holds secrets only

A variable that is the same in every deployment is not configuration. It is a second place for the value to live, one that no test reads and no review sees, and it fails differently in each place that forgets it: a build without the client id shipped a sign-in screen with no button, and a task definition edit could move a jury threshold with nothing recording why. So ports, limits, thresholds, sample sizes, endpoints and public identifiers are constants in code, changed by a reviewed commit. What stays in the environment is what must not be in the repository (`DATABASE_URL`, `MIGRATOR_DATABASE_URL`, `WEBHOOK_SECRET_ENCRYPTION_KEY`, `OXY_FILES_WEBHOOK_SECRET`) and `NODE_ENV`. `OXY_API_URL` is read only so a test or a local process can point at a stub; production never sets it. `AWS_REGION` and `OXY_ECOSYSTEM_ACTIVITY_ENABLED` are read by `@oxy.so/core` and injected by oxy-infra, not defined here.

## AWS deployment

- **Port**: `3000` | **Domain**: `api.crowdsource.oxy.so` | **Reviewer**: Cloudflare **Worker** `crowdsource-frontend` at `crowdsource.oxy.so` (`packages/reviewer/wrangler.toml`) | **Console**: Worker `crowdsource-console` at `console.crowdsource.oxy.so` (`packages/console/wrangler.toml`), deployed by the same release as the reviewer whenever the console changed. Neither is a Pages project: a Pages project always serves `<project>.pages.dev` with no way to switch it off, and `workers_dev = false` is what leaves the real hostname as the only way in. Cloudflare writes the DNS record for a custom domain itself, and refuses a hostname that already has externally managed records (`code: 100117`) — so the release writes no DNS, and a hand-made record for either hostname blocks the deploy.
- **ECR**: `237343248947.dkr.ecr.us-west-2.amazonaws.com/oxy/crowdsource`
- **Deploy**: `git push origin main` → `.github/workflows/deploy-aws.yml` (backend) + `deploy-frontends.yml` (reviewer), both gated on CI.
- **Secrets**: SSM `/oxy/crowdsource/*` (SecureString) is the ONLY copy; the task definition names each by path, and the deploy writes none. Set or rotate one with `aws ssm put-parameter --overwrite` (oxy-infra runbook 46), writing a new one BEFORE the task definition names it. GitHub holds no runtime secret (`deployWiring.test.ts`). Only what `src/config` actually reads belongs there; a parameter nothing consumes never rotates and nothing fails when it goes stale.
- **The migration runner now EXISTS** (`packages/backend/scripts/migrate.ts` → `dist/scripts/migrate.js`, the path `deploy-ecs-image.sh` names), so the old rule "flip `RUN_MIGRATIONS` in the same change that adds the runner" has been overtaken. `RUN_MIGRATIONS` is still `false`, and what gates it now is INFRASTRUCTURE, not code: the `crowdsource` database has to exist with runbook 30 §2A's two roles, and the one-shot needs the MIGRATOR's credential — which the serving task definition must never carry, because that role owns every table and an owner can `DROP POLICY` on its own. ECS container overrides cannot inject a secret, so the migration task needs its own task definition. Flip `RUN_MIGRATIONS` in the change that lands that, and not before: turned on earlier, every deploy fails at the migration step.
- **`DATABASE_URL` is required to boot** (`src/config/index.ts`), which makes it unlike every other secret here: absent, the task exits at start rather than degrading a route. It must be live in the task definition before an image requiring it rolls out. `MIGRATOR_DATABASE_URL` is read only by the migration entrypoint, which deliberately imports no application config — `deployWiring.test.ts` walks the import graph and fails the build if it ever reaches `src/config` again.
- One environment. There is no sandbox or staging deployment; the plan's §12.4 three-environment model is not what Oxy runs. Tenant-facing sandboxing is an application-trust state inside production, not a separate stack.
