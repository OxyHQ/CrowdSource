# The catalog

A catalog is data: a versioned JSON file in
`packages/backend/src/modules/reputation/catalog/`, validated when the service starts. No
table and no endpoint edits it, so nobody can re-price an action by hand. An application
reports **which action happened and shows evidence**; it never sends a points value and
has no catalog of its own. A ledger row keeps the version that priced it.

| Version | State | What it is |
| --- | --- | --- |
| 4 | Active | Oxy Trust's rules, moved unchanged. Fixed points; no weighting or decay. |
| 5 | Retired | The first generic catalog. Superseded by v6 before it took effect, so it priced nothing in production. Its 90-day pair period contradicted the published legal rules. Archived as [catalog-v5.md](catalog-v5.md). |
| 6 | Announced 2026-12-03 | The generic catalog below: v5 with the published pair period, a rolling 12 months. Takes effect only on the date recorded in the [settings](gates.md), at least 30 days after the announcement, and never retroactively (except fraud and collusion reversals). Its recorded legal review is that of the published [catalog legal rules](../legal/catalog-legal-rules.md) v1.0, which state that period. |

## Categories and tiers

Generic actions in five categories: **content**, **community**, **dealings**,
**in_person**, **moderation**. Every rule carries one of four fixed tiers:

| Tier | Points |
| --- | --- |
| minimal | 0.01 |
| minor | 1 |
| serious | 10 |
| very_serious | 50 |

The full list, with caps, pair rules and evidence requirements, is
[catalog-v6.md](catalog-v6.md). Regenerate it with
`bun scripts/export-reputation-catalog.ts` in `packages/backend`; a test fails if the
committed copy differs.

## v4 to v6

| v4 | v6 |
| --- | --- |
| `endorsement_received` +2 | `endorsement_received` +1 |
| `real_life_attested` +25 | `interaction_attested` +10 |
| `validation_correct` +3 | `juror_vote_accurate` +1 |
| `validation_incorrect` -10 | `juror_vote_against_evidence` -10 |
| `personhood_verified` +10 | `personhood_verified` +10 |
| `personhood_vouched` +5 | `vouched_in_person` +1 |
| `vouch_cascade_slashed`, `vouch_slashed` | `vouch_proven_fake` -10 |
| `lease_signed` +10 | `agreement_formalized` +10 |
| `lease_completed` +15 | `agreement_fulfilled` +10 |
| `clean_moveout` +8 | `agreement_fulfilled_clean` +10 |
| `lease_default` -12 | `agreement_default` -10 |
| `peer_validated` +8 | none: the case jury covers it |

## What may never be a rule

Points are never about purchases, payments, subscriptions or Plus, donations, FairCoin
holdings, municipal or council debts and fines, or completing a public-service procedure;
protected grounds; criminal records or police or court data; opinions; health; private
life; being reported; losing as a jury minority; exercising a right (appealing,
complaining, withdrawing consent); or not using a product.

Two layers enforce it (`catalog/legalValidator.ts`): every rule declares a lawful `basis`
from a closed list that has no entry for any of those, and a rule whose key names a
forbidden subject is refused. The validator also requires: no automatic deduction; every
deduction expires after 12 months and says whom in the case it is about; a report costs
points only on a finding of report abuse (DSA art. 23); a default needs a certain, due,
undisputed debt and prior notice. An award naming a purchase is refused outright.
