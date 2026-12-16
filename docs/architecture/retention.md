# Retention: deletion 30 days after the end

Case content, review packages, evidence and jury votes are deleted **30 days
after the final decision, or after an appeal is resolved if that is later**
([catalog legal rules §6](../legal/catalog-legal-rules.md),
[privacy notice §7](../legal/crowdsource-privacy.md)). The period is a constant,
`CASE_RETENTION_DAYS` (`domain/retention.ts`). The envelope's
`privacy.retentionDays` is stored and neither shortens nor extends it.

## How a deletion is owed

The transaction that publishes a decision also writes an outbox row dated 30 days
on: `case.retention_due`, or `aid_review.retention_due` for an aid review. A
decision cannot exist without its deletion being owed, and there is no sweeper or
queue to forget it. A control case has no decision, so its row is written when it
is issued.

When the row comes due the handler deletes only if that is still true. A case
under appeal (`decidedRevision` behind `currentRevision`) or with a newer decision
is left alone: the later decision wrote its own row. The case's
`content_deleted_at` makes a redelivery a no-op. Cases decided before this existed
were given their rows by migration `0035`.

## What goes, and what stays

| Deleted | Kept |
| --- | --- |
| The content snapshot: resources, relations, principals, the permalink | Case, report and decision ids; the subject's external id and type |
| Every report's envelope, apart from its version and ids | The payload fingerprint, so a redelivery is still recognised |
| Reporter fingerprints and the content and dedup keys | Allegation codes and lifecycle timestamps |
| Votes and juror notes, assignments, draws, who agreed with the decision | The decision: outcome, findings, confidence, jury counts, policy versions |
| An appeal's added context and the appellant's id | That an appeal was filed, and why (a closed code) |
| The hold on evidence files (`removal_pending`, released at Oxy by the [reference worker](evidence-files.md)) | The file ids |
| An aid review's denial, criteria, activity, appeal statement, votes and draws | Its outcome and statement of reasons, and the consent record |

Ethos ledger entries never held case content and are not touched. Erasing a
person's account is a separate path ([account erasure](account-erasure.md)).

## Afterwards

- An appeal is refused (`409`): there is nothing left for a jury to read.
- A later report of the same material opens a new case.
- An Ethos event citing the decision is refused, because the case no longer
  names anybody. Nothing is deducted on evidence that cannot be checked.

## The appeal window and retention

Two promises, kept apart on purpose:

- **The right to appeal** lasts at least six calendar months from the decision
  (Oxy Terms §9.1, DSA art. 20(1)): `APPEAL_WINDOW_MONTHS` for a deduction
  (`appealableUntil`) and `AID_APPEAL_WINDOW_MONTHS` for an aid review.
- **Retention** of the case content stays 30 days (`CASE_RETENTION_DAYS`, the
  privacy notice §7). Nothing here changed it.

They conflict. An appeal needs a jury to read the content, the content is gone
after 30 days, and an appeal after that is refused (`409`). So for a case or an aid
review whose content has been deleted, the six months is a promise the code cannot
yet keep for the months after the first. Closing the gap means keeping the
material needed to appeal for the whole window (or re-deciding on the kept outcome
and statement of reasons alone), which changes what the privacy notice §7, the
Terms, the catalog legal rules §6 and the API Terms' DPA say about deletion. That is
a privacy decision of its own and is not made by this change.

## Watching it

The handler logs one line per deletion with counts only (`retention_deleted`).
`GET /v1/trust-safety/metrics` serves `retention.deleted` (cases) and
`retention.overdue` (deletion rows that are dead-lettered, or more than a day
late). `overdue` above zero is a broken promise: follow
[the outbox runbook](../runbooks/outbox-backlog.md).

## Gaps

- A case that is never decided (no jury could be drawn, or an appeal that never
  resolves) has no deletion date.
- `community_note` text is not case content and is not covered.
- Database backups age out on their own schedule, which this does not set.
