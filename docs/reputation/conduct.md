# Conduct: strikes, standing and identity bindings

Moved from Oxy Trust's consequence engine. It ships with the rest of reputation: **off**
until the [gates](gates.md) are recorded.

## Identity binding

A deduction an application reports needs a **binding**: that person proved, with their own
session, that they use that application, no later than the action
([`PUT /v1/me/reputation/bindings/{applicationId}`](../api/person.md)). An application
writing an Oxy account id into its own report proves nothing. The action's time is the
reported material's date, and never later than the first report.

In `@crowdsource.you/core` this is `client.reputation.bindIdentity`. Until an application calls
it when people sign in, none of its deductions are accepted.

## What a deduction does on the conduct axis

The points are the [catalog](catalog.md)'s and nothing else's. In the same transaction the
ledger writes one **conduct effect**, and a **strike** when the jury found something about
that person that reaches beyond the application (`oxy_network` or `identity_integrity`) and
the conduct policy names. A finding that stays inside the application leaves no strike. A
person no deduction applies to (under 14) gets neither.

**One penalty per incident.** One effect per incident, person, axis and decision revision,
by unique index: another application retry, report or rule for the same incident gets
`409`. A later revision of the decision reverses what the earlier one did.

Reversing the ledger row (appeal, restoration, fraud) reverses the effect and the strike.

## The policy (`oxy.2026.1`)

| Severity | Active risk | Lapses after |
| --- | --- | --- |
| low | 1 | 30 days |
| medium | 3 | 90 days |
| high | 8 | 180 days |
| critical | 20 | never on its own |

Risk is multiplied by repetition (1, 1.5, 2, 2.5 by prior incidents of the same family in 365
days) and by further findings (+25% each, at most 1.5). Points are never multiplied.

| Active risk | Standing |
| --- | --- |
| 0 | `good` |
| 1 or more | `watch` |
| 8 or more | `limited` |
| 20 or more | `restricted` (the trust tier is `restricted` too) |

Points earned never cancel a strike. A lapse needs no job: it is derived when read.

The standing is shown to its subject only. No application, third party or juror sees it
beyond what the trust tier already says.
