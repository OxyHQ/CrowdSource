# Moving Oxy Trust's ledger here

Lossless, idempotent and reversible. See also [the reputation docs](../reputation/README.md). Run by an operator, once the migration that creates
the tables (`0023_reputation_ledger`, `0026_reputation_conduct`, `0027_reputation_civic`) is applied and **before** the ledger is enabled
(`reputation_settings`; no row means off). Nothing in the serving path reads these tables
while it is off.

The tool is `packages/backend/scripts/reputation-cutover.ts` (built to
`dist/scripts/reputation-cutover.js`); the logic is
`src/modules/reputation/cutover/cutover.ts`, tested against two real databases in
`reputationCutover.realdb.test.ts`.

## What moves

The ledger, the verified flags, and, in the same snapshot and batch, Oxy's identity bindings
and moderation effects with their conduct strikes ([conduct](../reputation/conduct.md)). Each
binding and effect is stored with Oxy's row verbatim beside the mapped columns.

The import is **blocked** when Oxy's stored conduct policy differs from `oxy.2026.1` as the
code has it, a strike belongs to no effect or disagrees with its effect, an effect's ledger
row is missing from the export, or the reporter/reviewer reputation profile tables hold rows.
`application_moderation_trust` is not moved: its count is reported, and Trust & Safety sets
each application's standing here.

The civic data moves too ([civic](../reputation/civic.md)): `personhood_vouches` into the
vouch graph, and validation requests with their seats, verdicts and co-vote counts verbatim
as history. **An open validation request blocks the move**: let it close or lapse in Oxy
first. Export format is `/3`; an older export is refused.

## What it needs

| Variable | Is | Notes |
| --- | --- | --- |
| `OXY_SOURCE_DATABASE_URL` | Oxy Trust's database | `export` only. Give it a **read-only** role; the export also opens a read-only transaction. |
| `DATABASE_URL` | This service's **application** role | Not the migrator. Moving rows is a data operation, and the role that can alter the schema should not be the one moving a ledger. |

Neither URL is ever printed. The output is counts, digests, ledger row ids and 12-character
hashes of account ids. **The export files are the exception: they hold Oxy account ids and
each row's metadata.** They are written `0600` in a `0700` directory, are never committed
and are deleted after the reconcile.

Every write command takes `--target-database=<name>` and refuses unless the connection is
actually on that database.

## The steps

1. **Freeze.** Pause what writes Oxy Trust's ledger (civic awards, `POST /reputation/award`).
   Or do not: import is idempotent, so a later run moves only the delta. The freeze matters
   at the last run before switching, not for rehearsals.
2. **Bind the applications.** Each Oxy application that wrote rows should have a CrowdSource
   application with `oxy_application_id` set to it, so a retried award from the same service
   lands on the same idempotency key. The dry run lists any that are not (shortened).
3. **Export.**
   `OXY_SOURCE_DATABASE_URL=… bun dist/scripts/reputation-cutover.js export --out=<dir>`.
   One consistent snapshot; writes the three files and `manifest.json` (counts, points sum,
   per-rule counts, the digest over every canonical row, a digest of each file).
4. **Dry run.**
   `… import --in=<dir> --batch=<id> --target-database=<db> --dry-run`.
   Reads the export (refusing it unless it matches its manifest exactly), checks each row and
   writes nothing. It reports:
   - **blocking**: rows the target cannot hold as they are (no reason, not whole points, a
     reversal naming a row not in the export). Any one stops the import.
   - `unmappedApplications`: Oxy applications with no binding here.
   - `legacyDeductions`: deductions written before the jury rule. Moved as they are.
   - `pointsDifferFromCatalog`, `unpricedRules`: facts, not failures. A moved row's own
     points always stand; they are never recomputed from the catalog.
5. **Import.** The same command without `--dry-run`. One transaction: rows (originals before
   reversals), the verified flags, the recomputed balances, and then a **re-read of what it
   wrote compared with the manifest before it commits**. A mismatch rolls the whole thing
   back and names the rows. A row already present that differs from the export is never
   overwritten: the import refuses and names it.
   If a bound application is missing and you accept that, `--allow-unmapped-applications`
   keeps Oxy's id in `legacy_application_id` with no application. Prefer to bind it.
6. **Reconcile.** `… reconcile --in=<dir> --target-database=<db>`. Exits `2` unless:
   - every exported row exists in the target and the digest of the lot equals the manifest's;
   - this service's balance derivation, applied to Oxy's rows, reproduces **Oxy's own stored
     balances** (total, positive, negative, per category). That is the proof that the number a
     person will see is the number they had;
   - the target's committed balances match, for everyone this service has not written to since.
     Oxy also stores balances for accounts with no ledger row; no balance is written for
     those, so a zero there is a match and any other figure is a mismatch;
   - the verified count matches.

   A **tier** that differs is reported (`tierDifferences`), not failed: Oxy's tier can include
   conduct strikes that live outside the ledger and are not part of this move.
7. **Verify in production**, then delete the export directory.

## The way back

`rollback --batch=<id> --target-database=<db>` is a **dry run** that says what it would
remove. With `--confirm` it removes exactly the rows, verification flags and balances that
import added, in one transaction, and recomputes the balance of anyone who still has rows it
did not add. The export can be imported again afterwards.

It refuses when a row this service wrote itself reverses a moved row, because removing the
original would destroy it. **Once the ledger has live writes, the way back is not a
rollback** but a delta in the other direction: stop the flag, export the rows with
`origin = 'crowdsource'`, and apply them to Oxy. That reverse export is not built; this
refusal is what keeps it from being forgotten.

Oxy's tables are **not touched** by any of this and are not dropped by this change. They go in
a separate change, after the move is verified in production and every consumer has moved.

## The region gate

The import writes about people, so the [region gate](../reputation/activation.md#the-region-gate)
applies to it. While the EU/EEA is closed it moves **only what is about people Oxy has
reported as living outside it**, and stores nothing naming anybody else. A person's ledger
moves whole or not at all, so the balance derived here is the one Oxy stored:

- somebody who may not be processed moves nothing;
- somebody who may, but has a ledger row naming somebody who may not (creator, reviewer, or
  anywhere in its target, source id, reason or metadata), is **held back** too;
- a reversal and the row it reverses move together;
- a vouch or a civic history record moves only if everybody it names moves, its payload
  included (an account id counts bare or inside a DID).

Every report carries `region`, counts only: `peopleMoved`, `notRegionEligible`,
`heldForRegion`, `rowsMoved`, `rowsLeft` and `ledgerDigest`, the canonical digest of the
moved rows. Import and reconcile compare by count and SHA-256 over exactly that part. If it
would move nobody, the run ends `refused` and writes nothing.

Running it again is how the rest moves, as signals arrive or once the EU/EEA is enabled:
rows already here are compared and left, and only new ones are inserted. Residency is asked
again on every run, and held with a lock while the import writes.

Two limits to decide on before a run:

- **Oxy Trust remains the only holder of what is left.** Consumers moved to this ledger see
  nothing for those people until they move, so Oxy's tables cannot be dropped while
  `rowsLeft` is above 0.
- **Only account ids are recognised.** Oxy's `endorsement:<sha256>` source id is a pseudonym
  of the (endorser, member) pair; a member who moves takes it with them whatever the
  endorser's region.

## Turning it on

The full steps are in [activation](../reputation/activation.md). After a clean reconcile, as
its own act, by a named person:

    bun dist/scripts/reputation-settings.js set --ledger=on --by=<oxy user id> --target-database=<db>

It writes the one row of `reputation_settings` (there is no environment variable), and every
task reads it on its next request. `set --ledger=off` turns it off again; `show` prints the
current answer. While it is off every `/v1/reputation/*` data route and every
`/v1/me/reputation*` route answers `503`.
