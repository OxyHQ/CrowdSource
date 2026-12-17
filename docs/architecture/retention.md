# Retention: seven months from notice

A moderation case's content, review packages, evidence and jury votes are kept
for **seven calendar months from the date the affected person is notified of the
decision**: the six-month right to appeal (Oxy Terms §9.1, DSA art. 20(1)) plus a
month's buffer. If an appeal is open, they are kept until **30 days after it is
finally resolved**, whichever is later, and then deleted
([privacy notice §7](../legal/crowdsource-privacy.md), Terms §9, the DPA's
retention clause; decided by Legan, 2026-12-17). The periods are constants in
`domain/retention.ts` (`CASE_RETENTION_MONTHS`, `CASE_RESOLUTION_GRACE_DAYS`) and
`domain/appealWindow.ts` (`APPEAL_WINDOW_MONTHS`). The envelope's
`privacy.retentionDays` is stored and neither shortens nor extends them.

"Notified" is the first moment the application acknowledged `case.decided`
(`notified_at`), or the decision's `publishedAt` where that was never recorded: see
[the notice date](#the-notice-date). The application tells its user after that, which
CrowdSource never sees.

## How a deletion is owed

The transaction that publishes a decision also writes an outbox row dated when the
deletion falls due: `case.retention_due`, or `aid_review.retention_due` for an aid
review. For a case that date is `max(first decision + 7 months, this decision + 30
days)` (`caseRetentionDueAt`): an appeal's decision never brings it forward, and
the clock always starts at the FIRST decision's notice (`noticeDateOf`, below). A decision cannot exist
without its deletion being owed, and there is no sweeper or queue to forget it. A
control case has no decision, so its row is written when it is issued, 30 days on.

When the row comes due the handler deletes only if that is still true. A case
under appeal (`decidedRevision` behind `currentRevision`) or with a newer decision
is left alone: the later decision wrote its own row. If a row fires before the
case is truly due (one written at publication, before the application had
acknowledged `case.decided`, so dated from `published_at`; or one written by an
image that still had the old 30-day period, during a rollout) the handler owes the
deletion again at the true date instead of
dropping it. The case's `content_deleted_at` makes a redelivery a no-op.

Migration `0041` moves every deletion still owed to the new date, and only ever
later: a row already due later is untouched, so no case gets an earlier date than
it had. Content already deleted under the old 30-day period is **not restored**
and nothing tries to.

## The appeal window and retention

- **Appeals** are accepted for six calendar months from the decision's notice, and
  refused only after that (`409`, "the time to appeal this decision has passed",
  `fileAppeal`). Seven months of retention means the content is still there on
  the last day.
- **Whether the content is still there is not a reason to refuse.** An appeal filed
  within the six months on a case whose content was deleted early (purged under the
  old 30-day rule, or erased) is accepted. No jury can read what is gone, so it is
  resolved in the author's favour instead of drawing a panel: a new revision,
  `no_violation`, that supersedes the one appealed, through the same `publishDecision`
  an appeal panel uses (`resolveAppealWithoutRecord`, from the `case.ready_for_review`
  event). It says what it is: `jury.size` 0, no findings, confidence 0, nobody voted.
  The application receives `appeal.decided` and `decision.corrected` and lifts the
  restriction as for any successful appeal, and Ethos returns what a decision on this
  case took (`civic/consequences.ts`). The appeal keeps neither the appellant's id nor
  their words (`deleted`, `null`): there is no content left for retention to sweep them
  with, and no material to check the appellant against.

## The notice date

CrowdSource does not notify the person; the application does, after it receives
`case.decided`. That delivery can be retried for up to about 32 hours (and a dead
letter replayed by hand), so the person can be notified after the decision is
published. CrowdSource never sees that moment, so it records the nearest one it can:
`decisions.notified_at`, set once to the first acknowledged delivery of `case.decided`
(`markDecisionNotified`, from `recordAttempt`). The notice date every deadline uses
(`noticeDateOf`) is `notified_at`, and `published_at` where it was never recorded (a
decision from before it existed, or a delivery that never succeeded). It is never
earlier than publication, so it can only make a deadline later. Migration `0042` adds
the column, nullable and without a backfill, so no existing date moves.

## Open points

- **Out-of-court disputes** (DSA art. 21): the rule keeps content while one is
  pending, but CrowdSource has no record that one exists, so only an appeal
  extends retention today. Holding a case for a dispute needs a signal from the
  application or an operator action that does not exist yet.
- **A second appeal.** An appeal's decision can itself be appealed (the code
  allows one appeal per revision). The content is kept 30 days after that
  decision at the least, so a second appeal is only possible while it still
  exists, which may be shorter than six months from that decision.
- **Aid reviews and control cases** keep 30 days. Aid reviews have their own appeal
  (six months, `AID_APPEAL_WINDOW_MONTHS`) and the same conflict as before: content
  deleted at 30 days cannot be re-judged. It is outside this decision, which is
  about moderation cases, and is for Legan to settle separately.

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

- An appeal is still accepted within the six months and resolved in the author's
  favour (above); it is refused (`409`) only past them.
- A later report of the same material opens a new case.
- An Ethos event citing the decision is refused, because the case no longer
  names anybody. Nothing is deducted on evidence that cannot be checked.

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
