# Who may read, and for what

| Reader | Gets | Needs |
| --- | --- | --- |
| The person | Everything about themselves | Their Oxy session |
| A first-party Oxy service | `total`, `trustTier` | Its service identity |
| A third party | `total`, `trustTier` | Signed terms, a **declared** `purpose` named on the read, and **that person's consent** for that application and purpose |
| Anyone else | Nothing | There is no anonymous read |

**Prohibited for everyone:** credit, employment, insurance, immigration and policing.
A read naming one is refused whatever was declared or consented.

**Prohibited for third parties:** access to housing
([API terms §5](../legal/third-party-api-terms-and-dpa.md),
[catalog legal rules §1.8](../legal/catalog-legal-rules.md)). Only a first-party Oxy
service may use the `housing` purpose. The enforcement point is
`refuseThirdPartyPurposes` in `packages/backend/src/modules/reputation/access.ts`:

| Where a third party could take it on | Called from | Answer |
| --- | --- | --- |
| Naming it on a balance read | `requireSummaryReadAuthority` (`access.ts`), before stored terms and consent are read | `403 purpose_prohibited` |
| Declaring it in signed terms | `recordTenantTerms` (`terms.service.ts`) | `400 purpose_prohibited` |
| A person consenting to it | `grantConsent` (`consent.service.ts`) | `400 purpose_prohibited` |

A first-party service is one whose Oxy workload token resolves to first-party authority
(`tenancy/oxyApplicationAuth.ts`). An API key is always a third party. There is no
narrower list of which first-party services may read for housing, and a first-party
read need not name a purpose.

Purposes a third party may declare: `marketplace_trust`, `community_moderation`,
`event_participation`, `social_features`, `service_eligibility`.

A person grants and withdraws consent at `/v1/me/reputation/consents/{applicationId}`, only
for purposes that application declared. Withdrawing works even while scoring is off.

Every service read returns `reviewableByJury: true`. First-party uses that can go against a
person (Homiio housing, FairCoin aid) must offer a jury review or human review and a right
to contest on that flag.
