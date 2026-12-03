# @crowdsource/console

The CrowdSource developer and Trust & Safety console. Expo Router + React Native
Web + Bloom, **web only** — one static export, no native build.

## The two audiences are a security boundary, not a navigation choice

- **Developer** — manages ONE application at a time inside an organization they
  hold a seat in: service credentials, webhook endpoints and delivery health,
  quotas and usage, their own cases and decisions, organization members. They see
  their own tenant and nothing else.
- **Trust & Safety** — sees across tenants: application standing, promotion and
  restriction, the dead-letter queue, platform metrics. Reachable only with a
  `trust_safety.<role>` permission on CrowdSource's Oxy application. Those keys
  are declared in Oxy's first-party registry and held through a role in the
  organization that owns CrowdSource (today its owners and admins; oxy ADR
  0056). To make someone an operator, give them that role in the organization:
  there is no per-person grant, and no route in the service confers one.

Both are one app and one deployment. The Trust & Safety views are gated by a role,
not by a second build — but the API behind them is a separate router with its own
authorization, so hiding the navigation is a courtesy and the 403 is the boundary.

## What the console never shows

Whatever role is held and whichever tenant is being viewed:

- a reviewer's identity, in any form, or a count of who sat on a panel;
- an individual juror's vote or review record;
- a reporter's identity or their per-application reporter fingerprint;
- reported content — case detail carries resource metadata and digests, never a
  payload.

Aggregate jury figures (size, decisive votes, agreement) DO appear on a decision,
because the application API and §10.7's webhook envelope already publish them.
The backend enforces all of this in `packages/backend/src/modules/console/`; the
reasoning per field is in `caseExplorer.service.ts`.

## Session

ONE `OxyProvider` from `@oxy.so/services`, web included, `webAuthMode="popup"`. No
app-local auth routes, token providers or `Authorization` headers; the API client
is `oxyServices.createLinkedClient({ baseURL })`. The Oxy client id is a
constant in `config.ts` (public by construction); the console reads no environment
but `NODE_ENV`.

## Not built here yet

§4.2's custom resource schemas, policy-set builder and simulated-case sandbox, and
§4.3's specialist queues, appeals and cross-application incidents. The queues in
particular are blocked rather than skipped: `cases` and `decisions` are
tenant-scoped collections with no cross-tenant read, and §12.9 puts cross-tenant
correlation behind a privileged `Incident` module that does not exist.

## Commands

```bash
bun run dev:console        # from the repository root
bun run build:console      # static web export into dist/
bun run --cwd packages/console test
bun run --cwd packages/console typecheck
```

## Deployment

Cloudflare **Worker** `crowdsource-console` at `console.crowdsource.oxy.so`
(`wrangler.toml` here), via the `deploy-console` job in
`.github/workflows/deploy-frontends.yml`, which runs on every push to main that
changes the console. The console host also has to
be registered as an additional redirect URI on CrowdSource's Oxy application
before interactive sign-in works there.

Not a Pages project, and the reason is this surface specifically: a Pages project
always serves `<project>.pages.dev` with no way to switch it off, which would put
a second sign-in page for a STAFF console on a hostname that is not a registered
redirect URI. `workers_dev = false` leaves `console.crowdsource.oxy.so` as the
only name that reaches it.

Because Cloudflare writes the DNS record for a Worker custom domain itself, the
hostname must carry no pre-existing record when the job first runs: a custom
domain refuses a hostname that already has externally managed records
(`code: 100117`).
