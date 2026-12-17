# Aid reviews

A person who was refused aid can ask a jury to look again. Code:
`packages/backend/src/modules/aid/`; routes: [`../api/aid.md`](../api/aid.md).

## The legal limit: Ethos never influences aid

Nothing an aid review runs reads Ethos, and nothing about it is written to
the ledger: no gain and no loss to anybody, whatever the outcome. Its jurors are
not rewarded, no control case is attached to its panel, and its decisions live in
their own tables, where no Ethos rule that needs a decision can find them.
`aidEthosBoundary.test.ts` fails the build if anything reachable from the
module imports Ethos code, or if the ledger imports aid, and the
integration test counts the ledger before and after with scoring on.

## Lifecycle

1. **Consent.** The applicant's consent is recorded first. A review cannot be
   inserted without spending an unused consent of that applicant.
2. **Open.** By an Oxy service acting for the applicant (oxy ADR 0066), never by
   an application alone. The material is the denial reason, the need criteria
   applied and the activity the applicant chose to submit, and nothing else.
3. **Jury.** Five jurors, drawn like any jury: verified real adults asked of Oxy
   at the draw and at every action, who read the language, with no more than two
   from one account community. The applicant can never sit. A seat left by a
   recusal or an expiry (48 hours) is drawn again; a pool too small to fill five
   is tried again every six hours, and fewer than five never decide.
4. **Decision.** Once all five have voted, **three** for one position decide.
   Otherwise the outcome is `inconclusive`. This threshold exists only here: a
   moderation case still needs 3 of 3, then 4 of 5, then 5 of 7.
5. **Statement of reasons.** Every outcome has one: how many agreed and, per
   criterion, what they found. It is composed from the votes; jurors write no
   free text.
6. **Appeal.** The applicant may appeal once, within six calendar months of being notified of
   the decision (Oxy Terms §9.1). Five different jurors decide; their decision supersedes
   the first, which is never edited. If the content was deleted early and there is nothing
   left to read, the appeal is still accepted and resolved for the applicant
   ([retention](retention.md#what-a-decision-does-to-a-person)).

## What a juror sees

The material, the language, the applicant's appeal statement if any, an expiry
and a watermark. No applicant id, application, review id, revision, tally or
earlier decision.

## Deletion

Seven months after the applicant is notified of the decision, or 30 days after an
appeal is resolved if that is later, the denial, criteria, activity, appeal statement
and votes are deleted; the outcome, its statement of reasons and the consent
record stay ([retention](retention.md)). An aid review is a person asking to look again at
aid they were refused, so every outcome is kept as a decision that affects them.

## Gaps

- Free text can carry a name or a figure the schema cannot see; whoever composes
  the request must not put one there.
- Jurors are not asked to opt in to aid reviews separately: every eligible juror
  who reads the language can be drawn.
- Deleting the applicant's Oxy account deletes their reviews whole
  ([account erasure](account-erasure.md)).
