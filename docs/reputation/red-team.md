# Cheating, and what stops it

| Attack | What stops it |
| --- | --- |
| Reporting your own good deed | Recorded at 0 (`actorId` equals the person). |
| Two people trading big awards back and forth | Each **unordered** pair counts once per rolling 12 months per action (agreements and counterpart attestations). |
| "The other side confirms it" | For agreements, a counterparty attestation alone counts 0: third-party evidence signed by the tenant is needed. |
| A circle that endorses itself | The reciprocity sweep: if at least 70% of a person's caused gains (3 or more) in 90 days come from at most 3 people who also got gains from them, those gains are reversed and the person is flagged for a human. Rows priced by the generic catalog only. |
| Fake events | Organizing counts only with 5 Oxy-verified attendees who are not the organizer, not people who traded points with them in 90 days, and not their vouchers or vouchees. |
| Endorsement farms | Once per endorser, 10 endorsers per person, 300 a day per endorser; restricted or new (under 30 days) endorsers count 0. |
| Flooding | Daily caps, daily and per-source decay, 600 awards a minute per application, velocity alerts. |
| A tenant fabricating events | A fraud finding: weight 0 at once, every credential of the operator revoked, every gain it minted reversed, nothing more accepted. The tenant is liable under the API terms. |
| Buying standing | No rule can be about money, no weight can take money as input. |
| Pointing a decision at the wrong person | The case must name the person (see [jury-and-appeals.md](jury-and-appeals.md)). |

A person's linked accounts, when Oxy's identity service reports them, count as the same
person, also through a third one: an award between them earns nothing, they are not
independent attendees, and the pair cap counts the person, not the account.

Not covered yet: **detecting** linked accounts (only reported links count), and forged
evidence beyond what an audit finds.

## Scheduled jobs

The service runs them itself (`modules/reputation/maintenance.ts`): every task ticks hourly,
and a lease on the job's row lets one of them run it once per period.

| Job | Period |
| --- | --- |
| Source weights | every 30 days |
| Collusion check | every 24 hours |

**Both do nothing while scoring is not active.** They can also be run by hand:

    bun dist/scripts/reputation-maintenance.js recompute-weights
    bun dist/scripts/reputation-maintenance.js sweep-reciprocity

Alerts are `reputation.anomaly` log lines (application and per-person velocity, self-claims,
limits reached).
