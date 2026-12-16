# Juries and appeals

## When a human decides

Every deduction, and any gain that is not objectively verifiable. The report must carry
`decisionId` **and** `caseId`, and the ledger checks all of:

1. the decision belongs to the reporting application, and is **final**;
2. a panel of at least **5** with at least **3 of every 5** agreeing (not a bare majority);
3. it is the decision **of that case**;
4. that case **names this person**: an `oxy_user` principal binding with its proof, in the
   role the rule is about (the author of the material, or the person who reported);
5. the jury found what the rule is about: `violation` for a deduction, a finding
   attributed to that role, and for bad-faith reporting a report-abuse finding.

A deduction also needs an [identity binding](conduct.md#identity-binding) of that person to
the reporting application, made no later than the action, and is the incident's only one.

The subject is read from the case, not from the caller, so a decision about one person
cannot be pointed at another. One decision changes one person under one rule once. A
database `CHECK` refuses any row that takes points without a decision.

The one exception is integrity reversals (collusion and tenant fraud), which remove points
that were never earned, as compensating rows.

## What jury work earns

A juror whose vote matched a [control case](../architecture/control-cases.md)
earns `juror_vote_accurate`, settled weekly. Nothing else about jury service is
priced: not the number of reviews and not agreeing with the majority.

## What never costs points

A report on its own; a rejected report, unless a jury finds clear bad faith; good-faith
mistakes; repeating a report; losing as a jury minority; appealing or complaining.

## Restorations and appeals

A deduction can be appealed for at least **six calendar months** from the decision (`appealableUntil`). Points come back through a
compensating reversal that restores them. The reporting application can restore its own
deduction with `POST /v1/ethos/restorations` (`obligation_settled`,
`decision_overturned`, `appeal_upheld`, `reported_in_error`): an agreement default is
reversed when the debt is paid. The appeal screens for Ethos are not built yet.

Every service read is marked `reviewableByJury`: whoever takes an adverse decision on a
person's figure must offer them a jury review.
