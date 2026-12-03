# Cheating, and what stops it

| Attack | What stops it |
| --- | --- |
| Reporting your own good deed | Recorded at 0 (`actorId` equals the person). |
| Two people trading big awards back and forth | Each **unordered** pair counts once per 90 days per action. |
| "The other side confirms it" | For agreements, a counterparty attestation alone counts 0: third-party evidence signed by the tenant is needed. |
| A circle that endorses itself | The reciprocity sweep: if at least 70% of a person's caused gains (3 or more) in 90 days come from at most 3 people who also got gains from them, those gains are reversed and the person is flagged for a human. v5 rows only. |
| Fake events | Organizing counts only with 5 Oxy-verified attendees who are not the organizer, not people who traded points with them in 90 days, and not their vouchers or vouchees. |
| Endorsement farms | Once per endorser, 10 endorsers per person, 300 a day per endorser; restricted or new (under 30 days) endorsers count 0. |
| Flooding | Daily caps, daily and per-source decay, 600 awards a minute per application, velocity alerts. |
| A tenant fabricating events | A fraud finding: weight 0 at once, every credential of the operator revoked, every gain it minted reversed, nothing more accepted. The tenant is liable under the API terms. |
| Buying standing | No rule can be about money, no weight can take money as input. |
| Pointing a decision at the wrong person | The case must name the person (see [jury-and-appeals.md](jury-and-appeals.md)). |

Not covered yet: linked accounts belonging to one person (there is no linkage signal),
and forged evidence beyond what an audit finds.

## Scheduled jobs

    bun dist/scripts/reputation-maintenance.js recompute-weights    # monthly
    bun dist/scripts/reputation-maintenance.js sweep-reciprocity    # daily

Both are idempotent and print counts only. Nothing schedules them yet.

Alerts are `reputation.anomaly` log lines (application and per-person velocity, self-claims,
limits reached).
