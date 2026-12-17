# CrowdSource

Multi-tenant participatory moderation infrastructure: applications send universal
reports, randomly drawn juries review them blind, a consensus engine publishes
versioned decisions, and webhooks return them. A product of its own; no code reaches back for Mention.

## Commands

| Command | Does |
|---|---|
| `bun run lint` | Read-only style and lint checks. |
| `bun run format` | Writes formatting. |
| `bun run typecheck` | Type checks. |
| `bun run test` | Tests. |
| `bun run check` | What CI runs: lint, typecheck and test together, never modifying files. |

```bash
bun install
bun run dev                # or dev:backend / dev:reviewer / dev:console
bun run build              # contracts, backend, core
bun run check:quality      # check without the plain install and the Postgres suites
bun run validate:agents-md # size budget for AGENTS.md
```

`bun run test` (and so `check`) needs the Postgres of `docker-compose.postgres.yml`; its header names the URLs.

Rebuild `contracts` (`bun run build:contracts`) before believing a red typecheck:
other packages import its built `dist` (why: [agent-rules](docs/agent-rules.md)).

## Map

- `packages/contracts` and `packages/core` are the two published packages
  (`@crowdsource.you/*`); `backend`, `reviewer` (Expo) and `console` are apps.
- `docs/README.md` indexes everything; `docs/architecture/engineering-rules.md`
  holds the reasoning behind each rule; `docs/runbooks/` covers operations.

## Invariants (a change that breaks one is wrong even if it passes review)

- Nobody chooses the case they review: the server issues assignments; no case
  search, shareable case link or public queue.
- A reviewer never sees partial votes, other jurors, the reporter or anyone's Ethos.
- One qualified person, one ballot: Ethos affects eligibility and selection, and weighs a vote only by the bounded
  multiplier of [weighted juries](docs/ethos/weighted-juries.md) (1.0 at Ethos 0, cap 1.5, and exactly 1.0 while scoring
  is off); headcount floors always hold and a weight is never stored on a vote.
- A juror is a verified real adult as Oxy says (`jurorIdentity.ts`), re-read at the draw and at every case action;
  nothing about age or personhood is self-attested.
- A published decision is never edited, only superseded by a new revision.
- One penalty per incident, however many reports.
- Every effect is idempotent, explainable, reversible and carries its policy version.
- Sensitive content never reaches logs, metrics or attestations.
- Case content and votes are deleted seven months after the person is notified of the decision, or 30 days after an appeal is
  resolved if later ([retention](docs/architecture/retention.md)); every published decision owes its deletion in the same transaction.
  An aid review is kept the same way (every outcome affects the refused applicant); a control case is kept 7 months from the settlement that moved a juror's figures, and 30 days if it moved none.
- The right to appeal lasts at least six calendar months from the decision (Oxy Terms §9.1), counted in months, never as days;
  retention keeps the content seven months so the window can be used ([retention](docs/architecture/retention.md#the-appeal-window-and-retention)).
- `inconclusive` is its own outcome and never collapses into `no_violation`.
- `applicationId` comes from the credential, never from a request body, option or parameter.
- While `euEeaEnabled` is off, nobody not known to live outside the EEA is processed: every Ethos path asks
  `modules/ethos/region.ts`, and nothing caches the answer ([activation](docs/ethos/activation.md)).
- Ethos lives only in this service's ledger ([ADR 0004](docs/architecture/0004-one-reputation-system.md)):
  an application says what happened, never what it is worth; no deduction without a final 5-juror, 3-of-5
  decision; no binding proof, no Ethos effect.

## Conventions that differ from defaults

- Work is durable only via the PostgreSQL outbox row, written in the same Drizzle
  transaction as the domain write; there is no queue (otherwise work is not re-derivable).
- `TenantContext` is built only by `createTenantContext` from the service
  credential; tenant repositories take `TenantScopedHandle` (RLS isolation).
- Every retry-safe operation has a required unique compound index (otherwise a retry duplicates a case).
- Defaults are pinned versions, never "latest"; `DEFAULT_POLICY` equals the backend baseline constants.
- Nothing the client composes may vary between deliveries of one report
  (no invented timestamps, random ids or unsorted lists), or retries become permanent 409s.
- `core` root imports no optional peer (express, drizzle, postgres, `@oxy.so/db`); those live behind `/express` and `/outbox`.
- Take reviewer `(family, language)` cells from `packages/backend/src/__tests__/support/reviewerAxes.ts`, never inline pairs.
- Session callers use `@oxy.so/core/server` via `packages/backend/src/modules/identity/oxySession.ts`;
  service credentials never reach session routes, nor sessions application routes.
- Trust & Safety access is the Oxy application permission `trust_safety.<role>` held by an org role (oxy ADR 0056).
- First-party never asks people for permissions: this service acts for a person with `actingFor` on what oxy's
  first-party registry declares (oxy ADR 0066); permissions, scopes and consent are only for third parties.
- A console caller names a resource, never a tenant; `organizationId` is read off the stored row.
- `packages/reviewer/app/_layout.tsx` alone swaps `(auth)` and `(app)`; one `OxyProvider`; no app-local auth routes or tokens.
- Case material never reaches device storage, logs or analytics.
- The environment holds only real secrets and `NODE_ENV`; every other value that is the same in each deployment
  (ports, limits, thresholds, endpoints, the public Oxy client id) is a constant in code. Adding a variable needs a
  reason a constant cannot serve (why: [engineering rules](docs/architecture/engineering-rules.md)).
- Reviewer and console deploy as Cloudflare Workers, never Pages; frontend hostnames get
  no hand-written DNS records and keep `workers_dev = false`.
- Data cutovers are freeze, export, import, reconcile with count and SHA-256 comparison.

## Boundaries

Never:
- bypass RLS or scoped repositories with the pool (tenant isolation);
- add a queue dependency (the outbox is the work record);
- set `RUN_MIGRATIONS=true` before the migrator task definition exists (every deploy fails);
- delete or commit `.plan/` (local-only specification);
- record per-package build status here (it goes stale).

Ask first: new `account.deleted` erasure sites (add to the seed of
`accountErasure.integration.test.ts`), new deployment environments (there is only one).

## Testing

`bun run test` for logic; `bun run check` before a PR. Every guard is
mutation-proven by `packages/core/scripts/test-invariants.mjs`; bound mutations
so they fail fast and named. Done means `check` and the affected package tests pass.

## PR and commits

Branch from `main`; one concern per PR. Merging a version bump publishes npm
packages through `release-packages.yml`; never publish from a laptop
([npm releases](https://github.com/OxyHQ/oxy/blob/main/docs/npm-releases.md)).

## Secrets

`DATABASE_URL` is required to boot and comes from the ECS task definition; the
migrator credential never reaches the serving task. Never print `*_DATABASE_URL` values.

A secret lives only in the environment, SSM or GitHub secrets: never in a file, script, doc, test or example (a test that needs a key-shaped value builds it at runtime). `scripts/check-secret-scan.mjs` refuses one on push and in CI, and GitHub push protection on the server; never bypass either. If one leaks, rotate it first, then clean up.

## Links

[docs index](docs/README.md) | [agent-rules](docs/agent-rules.md) |
[engineering rules](docs/architecture/engineering-rules.md) |
[Oxy lint and format](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/lint-and-format.md) |
[Oxy engineering standards](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/standards.md) |
[Bloom app conventions](https://github.com/OxyHQ/Bloom/blob/main/docs/app-conventions.mdx) |
[Oxy build and runtime traps](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/build-and-runtime-traps.md)

Owner: Nate Isern (@NateIsern). Last reviewed: 2026-11-11.
