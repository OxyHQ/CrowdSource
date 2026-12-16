# ADR 0004 — One reputation system, and it lives here

> Reputation was renamed **Ethos** on 2026-12-14. This record keeps its file name; the
> system it decides on is Ethos by Oxy. Names, routes and code paths below are those of the
> day it was decided.

- **Status**: accepted, phase 1 shipped dark behind a database setting (`reputation_settings`, off when there is no row)
- **Date**: 2026-12-03
- **Decided by**: Nate Isern
- **Amends**: [ADR 0003](0003-reputation-axes.md) in one respect, the direction (below). Its five axes and its two separated weights stand.

## Context

Reputation was Oxy Trust: a ledger and a rule table inside the Oxy API, written by
Oxy's own civic code and by any service holding `reputation:write`, and read by
anyone, because `GET /reputation/:userId/balance` answered without a token. CrowdSource
sat beside it and sent it one-way events.

Three things were wrong with that arrangement, and none is a bug in the code.

- **There were two systems.** Oxy Trust priced actions, CrowdSource judged conduct, and
  an application that wanted to record a lease or an endorsement had to talk to the first
  while its moderation talked to the second. Two catalogs drift.
- **The same rules did not apply to everybody.** An Oxy app held a broad privileged scope
  that could mint any rule's points for any person; a third party held none, and had no way
  to be held to the same terms.
- **A person's standing was public.** The `restricted` tier doubles as the sanction marker,
  and an unauthenticated read published it for any account.

## Decision

**One reputation system for everyone, in the CrowdSource backend**: a catalog of rules, a
ledger of every change, juries, and (later phases) appeals. Oxy apps and third parties are
held to the same catalog and the same enforcement. Every application reaches it only
through `@crowdsource.you/core`; there are no ad-hoc calls.

Phase 1 moves the existing module here and changes none of the numbers:

| Moved | To | Unchanged |
| --- | --- | --- |
| `reputationRules.ts`, `reputation.constants.ts` | `modules/reputation/catalog/catalog.v4.json`, `constants.ts` | Every rule's points, category, cooldown, once-per-person flag. Tier thresholds, influence clamps, reliability smoothing. |
| `reputation_transactions`, `reputation_balances` | the same names, in this database | Every row's id, points, timestamps and reversal pointers: the cutover moves them as they are. |
| `reputationDerive.ts` | `modules/reputation/derive.ts`, `balance.ts` | The V1 formulas. |
| `GET /reputation/rules`, `POST /reputation/award` | `GET /v1/reputation/rules`, `POST /v1/reputation/awards` | The catalog is the authority for the figure. |
| `GET /reputation/:userId/balance`, `/transactions`, `/influence` | `GET /v1/reputation/subjects/{id}/balance`, `GET /v1/me/reputation*` | |

The consequence engine moved in a later phase ([conduct](../ethos/conduct.md)):
`POST /reputation/moderation/effects` is gone, because the decision is this service's own, so
the strike is written with the deduction; identity bindings are registered by the person's
session. Not moved yet, and named so nobody assumes otherwise: the
civic modules (personhood, vouching, attestations, validations) and the public
leaderboard. Oxy keeps running them until their own phase. Deleting the Oxy module is a
separate change that waits on all of it.

### The direction is no longer one-way

ADR 0003 made the bridge to Oxy Trust one-way and structural: CrowdSource published a
decision and Oxy's own engine chose the effect. With the ledger here, there is no second
system to be one-way toward. What survives is the part that mattered: **an application can
say what happened, and can never say what it is worth.**

- The award body has no `points`, `category`, `tier`, `weight`, `reason` or `metadata`
  field, and is strict. The figure and the words the person reads are the catalog's.
- The ledger refuses a deduction with no decision by a `CHECK`, so no code path can forget.
- `applicationId` still comes from the credential and nowhere else.

## What a ledger row is

Append-only; a correction is a compensating reversal that names its original. Every row
carries, and a person can read:

| Field | What it is |
| --- | --- |
| `ruleId`, `rulesVersion` | Which rule priced it and which catalog version. A later catalog never reprices history. |
| `sourceEventId` | The application's own id for the event. `(application, sourceEventId)` is unique, so a retry never pays twice. |
| `reason` | Why, in words the person can read. Always the catalog's. |
| `decisionId` | The jury decision behind it. Required for every deduction. |
| `evidence*` | A reference to the proof and a kind. Never the material. |
| `appealableUntil` | Six calendar months from a deduction (at least six months, Oxy Terms §9.1). The appeals surface is a later phase; the field persists from day one so a reversal that restores points is never blocked. |
| `sourceWeight`, `sourceWeightVersion`, `dailyDecay`, `perSourceDecay` | How the figure was reached, for the generic catalog. Under catalog v4 all four are 1 and the version is 0 (no weighting applied). |
| `origin`, `importBatch`, `legacy*` | Moved from Oxy, by which run, and Oxy's own application and credential ids. |

The ledger holds no case content and nothing on a row can: the only free text is the
catalog's, and an application's evidence is an id.

## Enforced here, not by each application

1. **No subtraction without a jury decision.** A deduction needs a `decisionId` naming a
   FINAL decision of the caller's own application, from a panel of at least five with at
   least three of every five agreeing (not a bare majority), whose outcome is `violation`.
   A gain that is not objectively verifiable needs one too (`automatic: false`). One
   decision justifies at most one change to one person under one rule.
2. **Only a trusted tenant moves points.** A sandbox or restricted application is refused
   (`mayProduceGlobalReputationEffects`, which this service defined for the day the bridge
   landed).
3. **A self-claim earns nothing.** An action whose actor is its subject is recorded at 0.
4. **Limits live in the ledger**, under advisory locks taken in sorted order: per person
   lifetime and per day, per actor per day, once per actor and person. An award past one is
   recorded at 0 with the reason, so a retry is still idempotent. Only gains are capped; a
   deduction stops at the decision and the single-event cap, so a repeat offence is full price.
5. **One event moves at most 50 points**, by `CHECK`.
6. **Every rule is first-party reportable today.** An application-reportable rule is a
   reviewed addition, never a default. An external application holding the scope still
   cannot move a person's points.
7. **Rate limit and alerts.** 600 awards a minute per application; `reputation.anomaly` log
   lines for application and per-person velocity, self-claims and limits reached.

## What is exempt, and why

The deductions Oxy wrote before the jury rule existed are moved as they are
(`origin = 'oxy_import'`): history is intact, and they are findable as a set. The two
`CHECK`s that would reject them (decision required, 50-point cap) exempt that origin and
nothing else. They are never re-judged, never re-priced, and never get a decision invented
for them.

## Who may read a person's reputation

- **The person**, over their own Oxy session, in full (`/v1/me/reputation*`). The id is the
  session's; no route takes a person as a parameter.
- **A first-party Oxy service** reads a summary (`total`, `trustTier`).
- **A third party** is refused until that person's consent for that tenant exists
  (`modules/reputation/access.ts` is the seam). Closing the door first and opening it with
  the grant is the safe order.
- **Nobody else.** There is no anonymous read and no leaderboard. The reliability scores,
  influence weights and the earned/deducted split are a sanction history and a live readout
  of what an account is worth, and are served only to their subject.

Phase 1 plans the end of anonymous reads; Oxy's anonymous route keeps answering until its
consumers have moved (Mention reads it today), and stops in the removal phase.

## Account erasure

The ledger, balance and verification fact of an erased account are deleted, and the erased
id is detached from other people's rows (`actorsDetached`) rather than deleting a
stranger's row. This is a new `account.deleted` erasure site, which `AGENTS.md` asks to be
raised first; it is the behaviour Oxy had (`ON DELETE CASCADE` on the subject, `SET NULL`
on the actors), so it was done rather than left as an unerased copy of personal data, and
`accountErasure.integration.test.ts` seeds it.

## Not here yet

Named so none of it reads as done.

- The consumers of the [civic port](../ethos/civic.md): Oxy still runs its own jury.
- The appeals surface for reputation.
- The SDK (`@crowdsource.you/core`) and the consumers' move onto it; the Oxy-side removal.

## Phase 2

The generic catalog v5, `sw-v1` source weights, the decays, the red-team rules, the legal
validator, purpose restrictions, consent, the switches and legal gates and gated key
issuance are described in [`../ethos/`](../ethos/README.md). v6 has since
superseded v5, before it took effect, to carry the published 12-month pair period, and
`housing` is now a first-party purpose only.

Two statements above are superseded by it: a decision is now bound to its case **and** to
the person the case names, and a third party can read with signed terms, a declared purpose
and the person's consent.

## The cutover

Freeze, export, import, reconcile, and a way back: [the runbook](../runbooks/ethos-cutover.md).
The import verifies itself before it commits, and in testing that caught two real defects
(a jsonb value written as a string, and microseconds lost to a driver `Date`).
