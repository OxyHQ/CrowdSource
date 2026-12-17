# Control cases

A juror's reliability is measured on cases whose answer is already known, mixed
into the real queue (§9.7). Code: `packages/backend/src/modules/controls/`.

## How one reaches a juror

When a real panel is drawn, each juror picked is also given a control with
probability **0.1** (`CONTROL_CASE_RATE`), decided from the draw's own seed.
Only when they have room for both under the open and daily limits, and only an
item in the real case's language, in a family they accept (the real case's family
first), that they have never been given.

It is a case, an assignment and a review package like any other: same fields,
same TTL, same routes, the baseline policy, resource ids as
`@crowdsource.you/core` composes them. It is filed under an internal tenant
(`controlTenant.ts`) that no organization, application or credential resolves to.

## How long a control case is kept

A graded vote that **moves a figure** at the weekly settlement (the juror's reliability, or the
Ethos point a right answer owes) affects that juror, so the control case, the vote and how it
was graded are kept **7 months from that settlement** (the latest, if there are several), and
held until the settlement has applied it. A control that moved nothing (never answered, or
settled without moving anything) goes **30 days after it was issued**
([retention](retention.md#control-cases)). There is no appeal for a juror to make: they are
never told which case was a control or how it was graded.

## What a control vote does, and does not

| | |
| --- | --- |
| Consensus, decision, webhook, application read | Never: consensus is not woken and refuses the tenant, and publishing a decision for it throws. |
| Staff case and review figures | Excluded. |
| Replacement on recusal or expiry | None: there is no panel to fill. |
| The juror's completed-review count | Counted, as any review is: a count that skipped them would reveal them. |
| The juror's reliability in the family | Moved by 0.1 of the distance to 1 (right) or 0 (wrong), at the **weekly settlement**. |
| Vote weight | Nothing. Reliability changes how often somebody is drawn, never what a vote counts. |
| A real case's losing minority | Never touched: no real ballot is read here. |

Right means the expected outcome and, for a violation, a finding in the item's
family.

## Why the settlement is weekly

A reliability figure or an Ethos row that changed the moment a vote landed
would tell the juror which case had been the control and whether they matched.
Graded answers therefore wait for the first Monday 00:00 UTC after the vote
(an outbox row dated then). The juror's history shows a control as a case with no
result, exactly as an undecided case looks; no result is invented for it.

## Points for a right answer

At the settlement, a right answer also reports `juror_vote_accurate` (+1, at
most 10 a day) to the [Ethos ledger](../ethos/README.md), as any
first-party action: the catalog prices it, the region gate applies, a retry
never pays twice and the row can be reversed. Its evidence reference is random,
so the ledger never says which case was the control. A wrong answer costs
nothing (`juror_vote_against_evidence` needs a jury decision), and voting with a
majority earns nothing.

Nothing is written while the ledger is off or scoring is not active, nor before
catalog v6 takes effect (v4 has no such rule), and none of it is replayed later.

## The bank

This repository is public, so **no item and no answer is ever committed**. Items
live in `control_items` and are written by Trust & Safety with the
`trust_safety.policy` permission, from the console's *Control cases* screen or
`/v1/trust-safety/control-items`, every call audited. They are immutable (retire
and rewrite), synthetic (never a past case: privacy and the retention limits both
forbid it) and restricted to ordinary community material. No reviewer or
application route returns an answer.

A reviewer never meets an item twice, so the bank needs new items as the pool
works through it; with none left for a juror, none is issued.

## What this cannot do

- A juror who sees the same item as another juror and compares notes can learn
  its answer. The defence is a large, replaced bank.
- A control that stays without a result in the history for weeks can be guessed
  at afterwards. By then the vote is cast and the item is never reissued.
