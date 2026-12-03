# Civic validations, personhood audits and vouches

Oxy Trust had a second jury for civic claims. It is gone: a civic claim is a **case in this
service's own jury**, filed by Oxy's identity service like any other report. Off until the
[gates](gates.md) are recorded.

The **identity source** is the one application Trust & Safety names in
`identitySourceApplicationId`. Its cases are the civic ones.

## How it works

| Step | Who |
| --- | --- |
| File the claim or audit as a report (`POST /v1/reports`) | identity service |
| Draw and run the jury | this service. A personhood audit (subject type `identity.profile`) opens with **5** jurors, never 3 |
| Reward jurors who voted with the outcome | the ledger (`juror_vote_accurate`, or `validation_correct` under v4) |
| Audit finds the profile is not a real person (`violation`, `integrity.impersonation`, 3 of 5) | the ledger runs the **vouch cascade** |
| A later revision finds the person is real | the ledger gives every cascade point back. `inconclusive` changes nothing |
| Award or protect the subject (`peer_validated`, personhood) | identity service, over the ordinary award route, citing the decision |

Each jury effect is queued in the decision's own transaction and is idempotent by decision.

## The vouch cascade

`PUT /v1/reputation/vouches/{vouchId}` (identity source only; `client.reputation.reportVouch`)
keeps the graph: who vouched for whom, the stake, and when it was withdrawn.

Everyone with a vouch **live at the decision** loses `stake × 0.5^(depth − 1)`, depth 1 to 3,
never more than the stake. At most 50 vouchers are followed per person and 1,000 people per
decision; one person loses at most 50 points to cascades in 30 days; nobody under 14 loses
anything. One cascade per case. The rows name the decision, carry a 30-day appeal window and
never name the person found fake. Crossed vouches become `slashed`.

The voucher's proof is the signed vouch the identity service verified; no application
binding is needed.

## What stays in Oxy, and why

These read data this service does not and should not hold. They report to the ledger as a
first-party application, naming only the action.

| Oxy module | Why it cannot move |
| --- | --- |
| `personhood.service` (accepting a vouch, scoring, `users.verified`) | verifies the voucher's DID signature, excludes sock puppets by follows, blocks and devices, and writes the account itself |
| `realLife.service` | DID-signed QR attestation, single-use nonce, graph and device exclusion |
| `attestation.service` | signs with Oxy's custodial key onto the per-subject record chain |
| `credential.service` | verifiable credentials issued and verified by DID; not reputation |
| `graphExclusion`, `sybil.service` | Oxy's follows, blocks, sessions and devices |
| `personhoodAudit` sampling | picks who to audit from Oxy's personhood statuses; the audit itself is a case here |

## What is not ported

- `publicCard` and the public leaderboard: this service has no anonymous read.
- The automatic penalties on jurors and real-life attestors when an award is reversed
  (`slash.service`). No points are taken without a jury decision about **that** person; a
  juror shown to have voted against the evidence is reported with such a decision
  (`juror_vote_against_evidence`).
- Oxy's co-vote affinity throttle: this service's sortition has its own exclusions. The old
  counts are kept as history.

## Still to do in Oxy

Send vouches here, file validations and audits as reports, act on the decision webhooks
(including no longer counting a slashed vouch toward personhood), and delete the old jury.

## Moving the data

The [cutover](../runbooks/reputation-cutover.md) moves `personhood_vouches` into the graph and
keeps validation requests, their verdicts and co-vote counts verbatim as history.
