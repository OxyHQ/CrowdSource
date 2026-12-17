# Architecture

Architecture decision records, the threat model, and the module boundaries of the
backend's modular monolith.

| Document | Settles |
| --- | --- |
| [ADR 0002](0002-the-universal-case-envelope.md) | One Case Envelope for every application, why resources and policies are versioned, and what the envelope refuses to carry. |
| [ADR 0003](0003-reputation-axes.md) | Why contribution, conduct, reporting, reviewing and personhood are separate axes and never one number. |
| [ADR 0004](0004-one-reputation-system.md) | One Ethos system for every person and application, living here: the ledger, the catalog, the rule that no deduction happens without a jury decision, and who may read a person's standing. |
| [Account erasure](account-erasure.md) | What happens to a person's reports, notes, reviewer profile and console access when their Oxy account is deleted: the signed event, what is deleted, what is kept anonymised and why. |
| [Evidence files](evidence-files.md) | Oxy file ownership, references and lifecycle for a case's binary evidence (oxy ADR 0043): who may submit a file, the reference worker, the nightly reconciliation, and the file events that withhold evidence from a jury. |
| [Aid reviews](aid-reviews.md) | A person's appeal against a refusal of aid: consent, minimum material, five jurors, three decide, and why Ethos can never touch it. |
| [Retention](retention.md) | Case content, evidence and votes deleted seven months after the person is notified of the decision (30 days after an appeal is resolved, if later): what goes, what stays, and how the deletion is owed. |
| [Control cases](control-cases.md) | Known-answer cases in the live queue: how they reach a juror, what a control vote can and cannot do, and why the bank is never committed. |
| [Community notes](community-notes.md) | Reader-written context: who writes and rates, why ratings need an assignment, the bridging scorer, and anonymity. |
| [Dependency audit](dependency-audit.md) | Patched runtime parsers, the exact Expo build-only residual and its fail-closed lock-path checks. |
| [Threat model](threat-model.md) | PLAN §13.1 revised against what the system now is: each threat, its control, the file that implements it, and whether a test proves it. |

The plan's §15.1 also asked for an ADR of the service architecture itself — own
repository, modular monolith, Oxy Auth. It is not recorded separately because
nothing about it diverges from either the plan or the ecosystem, and `AGENTS.md`
already holds the module list and the `app.ts`/`server.ts` split such an ADR would
have restated.

Two rules govern anything added here. A document that describes behaviour the code
does not have is a bug — every document above marks absent controls as absent and
ends with a list of its gaps, for exactly that reason. And a claim that is
mechanically checkable should acquire a check: the repository already gates several
invariants with source-scanning tests (`collectionBoundary.test.ts`,
`decisionImmutability.test.ts`, `weightSeparation.test.ts`), each carrying a
mutation test and a vacuity floor so a broken traversal cannot pass silently.
