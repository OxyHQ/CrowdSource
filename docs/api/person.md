# The person API

A person, holding an **Oxy session** and nothing more, reading their own
reputation. No profile, membership or role is involved and none is created as a
side effect: unlike `requireReviewerSession`, this guard does not make a reviewer
profile for somebody who only asked how many points they have.

The person is the session's. **No route here takes a person as a parameter**, so
"a person reads only their own" is a property of the routing table rather than a
check somebody remembers in each handler (`modules/identity/personSession.ts`).
Every route but the withdrawal answers `503` until scoring is active for the person
([gates](../reputation/gates.md)).

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/v1/me/reputation` | The full balance. |
| GET | `/v1/me/reputation/transactions` | Their own ledger, newest first. |
| GET | `/v1/me/reputation/influence` | The weight on one axis. |
| GET | `/v1/me/reputation/conduct` | Their conduct standing and the consequences behind it. |
| PUT | `/v1/me/reputation/bindings/{applicationId}` | Prove they use an application. Called by that application with their session. |
| GET | `/v1/me/reputation/consents` | Which applications may read their summary, and for what. |
| PUT | `/v1/me/reputation/consents/{applicationId}` | Grant consent for stated purposes. |
| DELETE | `/v1/me/reputation/consents/{applicationId}` | Withdraw it. Works even while scoring is off. |

## `GET /v1/me/reputation`

`total`, `trustTier`, `positive`, `negative`, a per-category `breakdown`,
`influence` and `reliability`. This is the one view that carries the platform's
internal judgements about the person, which is why nobody else is served it: the
split of earned and deducted points is a sanction history, and the influence
weights are a live readout of what an account is worth to ranking and moderation.

## `GET /v1/me/reputation/conduct`

`standing` (`good`, `watch`, `limited`, `restricted`), the active risk and strikes, when the
next one lapses, and up to `limit` consequences, newest first. Nobody else can read it.
See [conduct](../reputation/conduct.md).

## `PUT /v1/me/reputation/bindings/{applicationId}`

An **identity binding**. The application the person is using calls this with the person's own
Oxy session; only somebody holding that session can, which is what makes it proof. Without a
binding made **before** an action, no deduction can follow from it. No body, `204`, idempotent
(the earliest proof stands). `404` for an unknown application, `503` while the ledger is off.
No token is stored.

## `GET /v1/me/reputation/transactions`

`?limit` (1 to 100, default 50) and `?offset`. Every row explains itself: the
`ruleId` and `rulesVersion` that priced it, a `reason` in words the person can
read, the `decisionId` of the jury decision behind a deduction, the reference to
the evidence (never the material) and, on a deduction, `appealableUntil`, which is
30 days from the row. A row never carries case content.

## `GET /v1/me/reputation/influence`

`?context=default|report|moderation|ranking`. A weight on how often a person is
drawn, how their reports are prioritised or how their feedback is read. **None of
them is the weight of a vote**: one qualified person, one vote.
