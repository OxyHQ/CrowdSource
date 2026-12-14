<p align="center">
  <b>CrowdSource is participatory moderation infrastructure.</b><br>
  Reports become cases, a jury drawn at random reviews them blind, and a versioned decision goes back by webhook.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@crowdsource.you/core"><img alt="npm" src="https://img.shields.io/npm/v/@crowdsource.you/core?style=flat-square&color=440151&label=%40crowdsource.you%2Fcore"></a>
  <a href="./LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/license-MIT-informational?style=flat-square"></a>
  <img alt="Expo SDK 56" src="https://img.shields.io/badge/Expo-SDK%2056-000020?style=flat-square&logo=expo&logoColor=white">
  <img alt="React Native 0.85" src="https://img.shields.io/badge/React%20Native-0.85-61DAFB?style=flat-square&logo=react&logoColor=black">
  <img alt="TypeScript 5.9" src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Bun 1.4.5" src="https://img.shields.io/badge/Bun-1.4.5-000000?style=flat-square&logo=bun&logoColor=white">
</p>

---

<table>
<tr>
<td valign="top" width="50%">

### Why it exists

Applications collect reports and then resolve them with internal panels, individual judgement, or processes that do not scale. The person who was reported usually gets no explanation and no appeal.

CrowdSource replaces that with one auditable process. Duplicate reports merge into a single case. Evidence is preserved as it was when reported. Independent reviewers evaluate it blind. A consensus engine decides. An appeal creates a new jury rather than editing the original decision.

The infrastructure is centralised. The decisions are not.

</td>
<td valign="top" width="50%">

### What it is not

Not a public feed of accusations, and not open voting. Access to a case is granted by the server, temporary and blind.

Not a way for an application to subtract points from someone. Only a finished moderation decision can produce an Ethos effect, and only Oxy Trust decides what that effect is.

Not a permanent archive of everything anyone reported, and not a universal blocklist without context, appeal or expiry.

Not an AI judge. Automation may prioritise, translate and detect duplicates. It does not decide.

</td>
</tr>
</table>

## Invariants

These come from the approved product specification. They are not preferences. A change that violates one is wrong even if it passes review.

- **Nobody chooses the case they review.** The server issues an assignment. There is no case search, no shareable case link, no public queue.
- **A reviewer never sees partial votes**, other jurors' identities, the reporter's identity, or anyone's Ethos.
- **One qualified person, one ballot.** Ethos affects eligibility and selection probability, and weighs a vote only by a bounded, log-scaled multiplier (1.0 at Ethos 0, capped at 1.5, exactly 1.0 while scoring is off) in the tally; the minimum number of agreeing people always holds. See [weighted juries](docs/ethos/weighted-juries.md).
- **A published decision is never edited, only superseded.** An appeal creates a new revision.
- **One penalty per incident.** A hundred reports about the same material produce one case and one consequence.
- **Every effect is idempotent, explainable and reversible**, and carries the policy version it was decided under.
- **Sensitive content never reaches logs, metrics or attestations.**
- **Absence of consensus is neither guilt nor innocence.** `inconclusive` is its own outcome and never collapses into `no_violation`.
- **`applicationId` comes from the credential, never from the request body.**
- **No binding proof, no Ethos effect.** An application emits a report; CrowdSource emits a decision.

## Workspaces

| Package | Path | What it holds |
|---|---|---|
| [`@crowdsource.you/contracts`](https://www.npmjs.com/package/@crowdsource.you/contracts) | [`packages/contracts`](./packages/contracts) | The versioned contracts every surface agrees on, as Zod schemas and JSON Schema: case envelope, resources, taxonomy, policies, reviews, decisions, webhooks, Ethos events |
| `@crowdsource/backend` | [`packages/backend`](./packages/backend) | PostgreSQL/Drizzle Express 5 modular monolith: RLS-scoped tenancy, ingestion, evidence, cases, sortition, review, consensus, decisions and webhook delivery |
| `@crowdsource/reviewer` | [`packages/reviewer`](./packages/reviewer) | The reviewer app, Expo Router and React Native Web from one codebase |
| `@crowdsource/console` | [`packages/console`](./packages/console) | Developer and Trust and Safety console, Expo Router on the web only |
| [`@crowdsource.you/core`](https://www.npmjs.com/package/@crowdsource.you/core) | [`packages/core`](./packages/core) | TypeScript client for integrators: reports, cases, decisions. Three further entry points ship inside it — see below |

Each package README says what that package holds.

### `@crowdsource.you/core`'s entry points

| Import | Source | What it holds |
|---|---|---|
| `@crowdsource.you/core` | [`src`](./packages/core/src) | The API client: reports, cases, decisions, webhook endpoints |
| `@crowdsource.you/core/express` | [`src/express`](./packages/core/src/express) | Express webhook receiver: raw body capture, HMAC verification, replay protection, typed events |
| `@crowdsource.you/core/outbox` | [`src/outbox`](./packages/core/src/outbox) | PostgreSQL-only application integration: transactional outbox, delivery, receiver, decision application and idempotent enforcement |
| `@crowdsource.you/core/testing` | [`src/testing`](./packages/core/src/testing) | Fixtures, a webhook simulator and an in process sandbox, so you can integrate before a jury has ever sat |

**Two published packages, not five.** `contracts` stays separate because it must
exist exactly once in a consumer's tree — two copies type check clean and fail
every delivery at runtime — and because a React Native UI needs its types without
a server only client in the phone bundle. The rest is one package, so a client and
a receiver installed together cannot be different versions of the same agreement.
Importing the root pulls in no `express`, `drizzle-orm`, `postgres` or
`@oxy.so/db`: they are optional peers reached only through the subpaths.

Coming from the old names: `@oxy.so/crowdsource-contracts` is now
`@crowdsource.you/contracts`, `@oxy.so/crowdsource` is `@crowdsource.you/core`,
and `-express`, `-app` and `-testing` are its `/express`, `/outbox` and
`/testing` entry points. The full table is in
[`packages/core/README.md`](./packages/core/README.md#what-used-to-be-called-what).

## Integrating

An adopting application writes four things and nothing else: its subject providers, its category to allegation mapping, its enforcement tables plus one `apply`, and its own PostgreSQL report table. Everything it would otherwise copy, the outbox, delivery, the webhook receiver, cross instance dedupe, decision application, the enforcement claim and the enforcement planning algorithm, lives in `@crowdsource.you/core/outbox`.

```bash
bun add @crowdsource.you/core @crowdsource.you/contracts express
```

Two rules follow from that design and bind every change to those packages.

- **The service key carries the tenant.** An integrator configures `applicationId:credentialId:secret`, so the client already knows which application it is. There is no `applicationId` option, field or parameter to pass, and the copy inside the envelope exists only so a mismatch can be detected.
- **Nothing the client composes may vary between two deliveries of the same report.** Ingress fingerprints the whole payload to detect conflicts, so an invented timestamp, a random id or an unsorted list turns a legitimate outbox retry into a permanent conflict, silently, days later.

Start with the [integration guide](./docs/integration.md).

## Quick start

Requires [Bun](https://bun.sh) 1.4.5 and Node.js 22.17.0 for the Expo and Jest toolchains.

```bash
bun install
bun run dev:backend     # http://localhost:3000/health/ready
bun run dev:reviewer    # reviewer app, Expo
bun run dev:console     # console, Expo web
```

Copy `packages/backend/.env.example` to `.env` for local configuration; the apps read no environment at run time.

<details>
<summary><b>Checks, builds and tests</b></summary>

<br>

```bash
bun run check           # the same gate CI runs: check:quality, check:lockfile, test
bun run lint            # Biome over the whole tree (read only), Expo env-var ESLint
bun run format          # apply Biome formatting
bun run typecheck       # bun check / tsc in every package, after building contracts
bun run test            # bun test for contracts and the backend, vitest for core, jest for the two Expo apps
bun run build           # contracts, backend, SDKs
bun run build:reviewer  # reviewer static web export
bun run build:console   # console static web export
```

`check` is the whole gate: image input review, Oxy doctor, translation keys, lint, secret scan, workspace doctor, workflow validation, security audit, injection sink scan, peer contract check, build, published shape checks, type check, release safeguards, lockfile sync and the test suites (which need the Postgres of `docker-compose.postgres.yml`). Formatting and linting are [Biome](https://biomejs.dev) (`biome.jsonc` at the root, covering source, tests and scripts alike); the two Expo apps keep a minimal ESLint config for `eslint-plugin-expo`'s env-var rules only.

Rebuild `contracts` before you believe a red type check. Every other package imports the built shape, never `src`, so after a rebase that lands a contracts change the rest of the repo still compiles against the previous build and reports the new symbols as missing in files nobody touched.

</details>

## Ethos

CrowdSource also holds Ethos by Oxy, one system for every Oxy app and service (called
Reputation until 2026-12-14): a public, versioned catalog of
actions with fixed point tiers, an append-only ledger that explains every change, no
deduction without a jury of five (three of every five agreeing), a fixed formula with no
machine learning, source weights that money cannot move, collusion checks, and reads only
for stated purposes with the person's consent. It ships off until the switches and legal
gates are recorded. Start at [`docs/ethos/`](./docs/ethos/README.md).

## How it fits the Oxy platform

CrowdSource is a product of its own, not a feature of any application that uses it. It began as a fork of [Mention](https://github.com/OxyHQ/Mention), taken for the Expo and Bloom monorepo foundation only, and shares no data, identity, service or deployment with it.

Reviewers, developers and Trust and Safety staff sign in with their [Oxy](https://github.com/OxyHQ/oxy) account. The apps mount one `OxyProvider` from `@oxy.so/services` and the backend verifies sessions with `@oxy.so/core/server`, in one place, never an app local bearer parser. Applications calling the ingestion API use CrowdSource's own service credentials instead, and the two authentication surfaces never satisfy each other's routes.

Ethos only ever moves in one direction. CrowdSource emits an authenticated event and Oxy Trust's own consequence engine decides the effect.

## Documentation

| Area | Contents |
|---|---|
| [Integration](./docs/integration.md) | Connecting an application end to end |
| [Architecture](./docs/architecture) | The universal case envelope, appeals, Ethos axes, the threat model, and where the implementation diverges from the plan |
| [API](./docs/api) | The application, reviewer, console and webhook surfaces |
| [Policies](./docs/policies) | The policy sets cases are decided under |
| [Runbooks](./docs/runbooks) | Webhook dead letters, outbox backlog, a case that cannot empanel, audit trails |

### Legal and Ethos

The unified Ethos system is **approved and not activated**: the code is deployed dark. It can be [activated outside the EU/EEA](./docs/ethos/activation.md); the EU/EEA stays gated off until the EU representative under GDPR Article 27 is appointed and the DPIA is closed, neither of which has happened. [`docs/ethos.md`](./docs/ethos.md) describes the approved design and where the code still differs; [`docs/ethos/`](./docs/ethos/README.md) describes the implementation.

The v1.0 legal texts are published verbatim in [`docs/legal/`](./docs/legal/README.md) and on oxy.so:

| Document | Repository | oxy.so |
|---|---|---|
| Terms of Use | [`crowdsource-terms.md`](./docs/legal/crowdsource-terms.md) | [oxy.so/transparency/legal/crowdsource-terms/](https://oxy.so/transparency/legal/crowdsource-terms/) |
| Privacy Notice | [`crowdsource-privacy.md`](./docs/legal/crowdsource-privacy.md) | [oxy.so/transparency/legal/crowdsource-privacy/](https://oxy.so/transparency/legal/crowdsource-privacy/) |
| API Terms and DPA (template) | [`third-party-api-terms-and-dpa.md`](./docs/legal/third-party-api-terms-and-dpa.md) | [oxy.so/transparency/legal/crowdsource-api/](https://oxy.so/transparency/legal/crowdsource-api/) |
| Points Catalog legal rules | [`catalog-legal-rules.md`](./docs/legal/catalog-legal-rules.md) | [oxy.so/transparency/legal/crowdsource-catalog/](https://oxy.so/transparency/legal/crowdsource-catalog/) |
| Legal rules for integrators | [`docs-ethos-legal.md`](./docs/legal/docs-ethos-legal.md) | [oxy.so/transparency/legal/crowdsource-integrators/](https://oxy.so/transparency/legal/crowdsource-integrators/) |
| Council collaboration agreement (template) | [`council-agreement.md`](./docs/legal/council-agreement.md) | [oxy.so/transparency/legal/crowdsource-council/](https://oxy.so/transparency/legal/crowdsource-council/) |

Technical pages: [oxy.so/developers/docs/crowdsource/](https://oxy.so/developers/docs/crowdsource/) and [its Ethos page](https://oxy.so/developers/docs/crowdsource/ethos/).

Instructions for AI coding agents live in [`AGENTS.md`](./AGENTS.md).

## Contributing

Issues and pull requests are welcome, and criticism of the design is the most useful kind. Please run `bun run check` and `bun run test` first. Org wide [contributing notes](https://github.com/OxyHQ/.github/blob/main/CONTRIBUTING.md), the [security policy](https://github.com/OxyHQ/.github/blob/main/SECURITY.md) and the [code of conduct](https://github.com/OxyHQ/.github/blob/main/CODE_OF_CONDUCT.md) live in the organisation profile.

## License

MIT. See [LICENSE](./LICENSE).
