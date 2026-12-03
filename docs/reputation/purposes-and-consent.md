# Who may read, and for what

| Reader | Gets | Needs |
| --- | --- | --- |
| The person | Everything about themselves | Their Oxy session |
| A first-party Oxy service | `total`, `trustTier` | Its service identity |
| A third party | `total`, `trustTier` | Signed terms, a **declared** `purpose` named on the read, and **that person's consent** for that application and purpose |
| Anyone else | Nothing | There is no anonymous read |

**Prohibited for everyone:** credit, employment, insurance, immigration and policing.
A read naming one is refused whatever was declared or consented. Housing is allowed.

Allowed purposes: `housing`, `marketplace_trust`, `community_moderation`,
`event_participation`, `social_features`, `service_eligibility`.

A person grants and withdraws consent at `/v1/me/reputation/consents/{applicationId}`, only
for purposes that application declared. Withdrawing works even while scoring is off.

Every service read returns `reviewableByJury: true`. First-party uses that can go against a
person (Homiio housing, FairCoin aid) must offer a jury review on that flag.
