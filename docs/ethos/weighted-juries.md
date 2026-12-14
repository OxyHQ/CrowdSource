# Weighted juries and country spread

> Decided by Nate Isern, 2026-12-14. Public so Legal can cite it (DSA art. 14, art. 17
> statement of reasons) and a person can check how a jury reached a decision about them.
> The code is the definition: `consensus/voteWeight.ts`, `consensus/consensus.ts`,
> `consensus/jurorVoteWeights.ts` and `sortition/weightedSampling.ts`.

Two changes to how a jury is formed and counted. Neither shows a juror anyone's Ethos,
and neither changes anything for a deployment where Ethos scoring is off.

## 1. A vote's weight

A juror's ballot counts for a **weight** between 1.0 and 1.5, derived from their Ethos
balance (the true signed total in this service's ledger) at the moment the votes are counted:

```
weight = 1 + 0.5 × min(1, ln(1 + max(0, balance) / 100) / ln(1 + 500 / 100))
```

| Balance | Weight | Why |
| --- | --- | --- |
| below 0, or 0 | **1.0** | The floor. A newcomer, and anybody below zero, counts as one. Ethos never takes a vote's weight away. |
| 50 | 1.11 | Log-scaled: the first points matter most. |
| 100 (the `trusted` tier's minimum) | 1.19 | |
| 250 | 1.35 | |
| 500 (the `high_trust` tier's minimum) and above | **1.5** | The cap. Nobody counts for more. |

The constants are `VOTE_WEIGHT_FLOOR` (1.0), `VOTE_WEIGHT_CAP` (1.5), `VOTE_WEIGHT_ANCHOR`
(100) and `VOTE_WEIGHT_SATURATION` (500), in code, not configuration. A weight is stored on
no review and no assignment: it is computed when the votes are counted, and the engine
clamps whatever it is given to [1.0, 1.5].

### The decision rule

A position decides when **both** hold:

1. **Weighted supermajority.** Its jurors' summed weight is at least the round's fraction
   of the panel's total weight. The fraction is the headcount the ladder always asked
   for over the panel's size: 3 of 3 (round 1), 4 of 5 (round 2), 5 of 7 (round 3),
   raised by the case's risk row (medium 4, high 5) and by an appeal's higher bar, exactly
   as before.
2. **Enough people.** Never fewer than three, never fewer than three of every five (the
   ratio the ledger demands before any deduction), and never fewer than the risk row's and
   an appeal's minimum. A heavier vote narrows a margin; it does not stand in for a person.

Then §9.4's composition (a trusted reviewer, a specialist, no critical conflict) applies as
before. A tie in weight is a tie, never resolved. With the cap at 1.5, no weighting lets a
position decide with fewer people than the ladder asked for, so in practice weights can
make a decision **harder** to reach when a heavier juror dissents (a four-to-one panel
whose dissenter weighs 1.5 reaches 4 / 5.5 = 0.73 of the weight, short of 0.8, and the
panel expands to seven) and never easier than the headcount rule. `consensusWeighting
.test.ts` proves this over every round, risk and panel size.

Confidence (§9.5) is computed after the verdict, from headcounts and reliability, and
never from a weight. The decision record states headcounts (`winningVotes`,
`decisiveVotes`, `agreement`); the weighted share is logged as an aggregate with the policy
version (`ethos-vote-weight.v1`) and never as a juror's own weight.

### Inert while scoring is off

While `ethos_settings.active` is off, or there is no settings row, **every juror weighs
exactly 1.0 and the ledger is not read at all**. The engine then decides exactly as it did
before weights existed (a test compares it with the headcount rule over every case). The
same holds for a juror the [region gate](activation.md) does not open (a person not known
to live outside the EEA while the EU/EEA is closed), and for a balance that cannot be read.

## 2. Juries spread across countries

A panel prefers **one juror per country**. In every seat, among the people eligible for
that seat's class, the draw picks the one whose country has the fewest jurors already
seated, and relaxes that one step at a time (two from a country, then three) rather than
refuse. It never lowers who may sit in a seat: the slot's class order, the reliability
floor, the community limit (one seat fewer than the deciding votes, per locale) and every
exclusion are unchanged.

The country is the region of the locale the juror chose for their Oxy account
(`es-AR` is `AR`). Nothing new is collected; it is not their location or residency. A
juror whose locale names no region (`es`) is never held back. Added in sortition rules
version **2026.3**, because a seed drawn under the previous rules does not reproduce the
same panel.

## Where the Ethos figure comes from

This service's own ledger ([ADR 0004](../architecture/0004-one-reputation-system.md)),
through `getBalance`. It does not fetch Oxy's `/ethos/:userId/standing`, which exists for
the applications that consume Ethos: a second source for the same figure would be the "two
systems" that ADR ended. Until the cutover has imported Oxy's ledger the balances here are
0 or absent, and every weight is 1.0.

## What an application can consume: jury-confirmed spam

An application that wants to act on spam a jury has confirmed (Mention's per-instance
Fediverse Ethos is one) needs no new endpoint: it files the report, so it knows which of
its own objects the case is about.

- **Event**: `case.decided`, plus `decision.corrected` and `appeal.decided` when a later
  revision replaces it ([webhooks](../api/webhooks.md)).
- **Confirmed spam** is `decision.outcome === 'violation'` with a finding whose
  `code === 'integrity.spam'` and `attribution === 'author'`, on the `resourceIds` the
  application named. `inconclusive` and `no_violation` are never spam.
- **Which instance** is the application's own record of the reported content's author
  (the remote actor's domain). CrowdSource never receives or returns it.
- **Always take the latest revision.** A `decision.corrected` or an `appeal.decided` that
  changed the outcome supersedes the earlier one (`supersedesDecisionId`), so a per-instance
  count must be recomputed from the latest decision of each case, not incremented per event.
- A decision's `jury.size` and `jury.winningVotes` tell the application how large the
  confirming jury was. Juror identities and weights are never in a payload.
