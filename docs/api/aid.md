# Aid review API

For an Oxy service **acting for the applicant**. How aid reviews work, and what
they never do: [`../architecture/aid-reviews.md`](../architecture/aid-reviews.md).

Every call carries the service's own Oxy token and `X-Oxy-User-Id` (the
applicant), on the authority its entry in Oxy's first-party registry declares
(`actsForPeople` on CrowdSource's application id, oxy ADR 0066). Oxy is asked
live on every request. A service token alone, a third party, a CrowdSource
service key and a person's session are all refused. The calling Oxy application
must be bound to a CrowdSource application, whose webhook endpoints receive the
results.

| Method | Path | Does |
| --- | --- | --- |
| POST | `/v1/aid-reviews/consents` | Records the applicant's consent (`{ "consentVersion": "1", "accepted": true }`). A retry returns the same unused consent. |
| POST | `/v1/aid-reviews` | Opens a review. `201`; the same `externalReviewId` and content again is `200`, different content `409`; without the applicant's unused consent `422`. |
| GET | `/v1/aid-reviews/{aidReviewId}` | The review, the decision in force with its statement of reasons, and `appealableUntil`. Somebody else's is `404`. |
| POST | `/v1/aid-reviews/{aidReviewId}/appeal` | The applicant's appeal to a new jury (`{ "statement"?: "…" }`), once, within six calendar months of the applicant's notice (the first acknowledged `aid_review.decided`, or its publication if that was never acknowledged). Past that it is `409`. If the review's content was deleted early it is still accepted, and resolved for the applicant as `denial_overturned` with `panelSize` 0 ([retention](../architecture/retention.md#what-a-decision-does-to-a-person)). |

`@crowdsource.you/core` (5.4 and later) wraps them as `client.aidReviews`, on a
client built with `crowdSourceForOxyService(oxy, { actingFor: { accountId } })`.

The schemas are `AidReviewRequestSchema` and `AidReviewSchema` in
`@crowdsource.you/contracts`. The request is closed: `externalReviewId`,
`consentId`, `language`, `denial.reason`, `criteria[]` (`ruleId`, `text`) and
`activity[]` (`activityId`, `description`, `occurredOn?`). There is no field for
a name, handle, bio, photo, profile or Ethos figure, and the texts must not
contain them.

## How a result is read

Either way; use both:

- **Webhook** `aid_review.decided`: `{ aidReviewId, externalReviewId, decision:
  { revision, outcome, statement, publishedAt } }`, to endpoints the tenant
  registered for that event type.
- **Poll** `GET /v1/aid-reviews/{aidReviewId}` while `status` is `in_review`.

`outcome` is `denial_upheld`, `denial_overturned`, `insufficient_information` or
`inconclusive`. **`inconclusive` is not an upheld denial.** `statement` is
`{ summary, panelSize, agreeingVotes, criteria: [{ ruleId, finding }] }` with
`finding` one of `met`, `not_met`, `unclear`.

## The juror's side

Jurors use the [reviewer API](./reviewer.md) session routes under
`/v1/reviewer/aid-assignments`.
