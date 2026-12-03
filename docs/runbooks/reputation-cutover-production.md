# Running the reputation cutover in production

What moves, what blocks and how to read a report are in
[the cutover runbook](./reputation-cutover.md). This is how it is run against
production: the **`Reputation cutover (production)`** workflow
(`.github/workflows/reputation-cutover.yml`), and nothing else. Nobody exports from a
laptop and nobody holds a database URL.

## What a run does

The workflow assumes the deploy role and launches one Fargate task on its own family,
`oxy-crowdsource-reputation-cutover`, from the image the `crowdsource` service is
running, in that service's network. The task runs
`reputation-cutover.js run --mode=…`, which does the whole mode in one process,
because two tasks share no disk: the export is written `0600` in a `0700` temporary
directory and removed before the process exits, and the Fargate disk dies with the
task. The task definition is deregistered when the run ends.

| Mode | Does | Writes |
| --- | --- | --- |
| `rehearse` (default) | export, dry run | nothing |
| `import` | export, dry run, import, reconcile; stops after the dry run if anything blocks or is unbound | the ledger |
| `reconcile` | export, reconcile | nothing |
| `rollback-preview` | counts what undoing a batch would remove | nothing |
| `rollback` | removes a batch | the ledger |

`import` and `rollback` need `confirm` set to `crowdsource`. Both rollbacks need
`batch`, the one the import ran under (its summary names it; by default
`gh-<run id>-<attempt>`). Nothing here turns the ledger on.

    gh workflow run reputation-cutover.yml -R OxyHQ/CrowdSource -f mode=rehearse
    gh workflow run reputation-cutover.yml -R OxyHQ/CrowdSource -f mode=import -f confirm=crowdsource
    gh workflow run reputation-cutover.yml -R OxyHQ/CrowdSource -f mode=rollback-preview -f batch=<batch>

Dispatch is from `main` only, by somebody with write access. There is no approval
step: a GitHub environment would change the identity the deploy role trusts.

## What is published, and what is not

**This repository is public**, so the job summary holds counts, digests, rule ids and
outcomes. It never holds a row id, a hash of a person or the text of an error.

The full reports (ledger row ids, 12-character hashes of account ids) are in
CloudWatch, log group `/oxy/ecs`, stream
`crowdsource-reputation-cutover/crowdsource/<task id>`. A refusal names the stream.

A run ends `ok`, `refused` (exit 2: something blocks, an application is unbound, the
[region gate](./reputation-cutover.md#the-region-gate) would move nobody, the source ledger is
empty, or the reconcile does not match; an import that committed and
then failed to reconcile is undone with `rollback`) or `failed` (exit 1: the summary
gives the stage and, if there is one, the database or network error code).

## Before the first run

1. **The source login.** Two things this repository cannot create, made by
   `scripts/operations/ps-crowdsource-cutover-source.sh` in `OxyHQ/oxy-infra`
   (run by whoever holds the AWS operator profile):
   - the PlanetScale role `crowdsource_cutover_reader` on database `oxy_api`:
     `SELECT` on the tables in `SOURCE_TABLES`
     (`src/modules/reputation/cutover/run.ts`; `users` only `id` and `verified`) and
     nothing else. The task refuses a login that can write any of them.
   - the SSM SecureString `/oxy/crowdsource/OXY_SOURCE_DATABASE_URL`. It is named only
     on the cutover task, never on the serving one.

   Without it a `rehearse` fails with "the container never started" and ECS's reason.
   Drop both (`… drop`) once the move is verified.
2. **Migrations** reach production with every deploy; nothing extra.
3. **Applications.** `rehearse` reports how many Oxy applications have no application
   bound here. Bind them (`bootstrapFirstParty`, [integration](../integration.md)) or
   decide on `allow_unmapped_applications`.
4. **The workflow must be on `main`** and the service must be running an image that has
   the `run` command (any deploy after it merged).

## Order

1. `rehearse`, until it ends `ok`.
2. Freeze Oxy Trust's writers ([step 1](./reputation-cutover.md#the-steps)).
3. `import`, then `reconcile`.
4. Verify in production. Turning the ledger on is
   [its own act](./reputation-cutover.md#turning-it-on).

While the EU/EEA is closed, `import` moves only the part the
[region gate](./reputation-cutover.md#the-region-gate) allows: read `region` in the
rehearsal's summary (`rowsMoved`, `rowsLeft`, `heldForRegion`) before importing. If it
would move nobody, both end `refused` after the dry run with nothing written.
