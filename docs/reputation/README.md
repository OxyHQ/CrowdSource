# Reputation

One reputation system for every person and application, Oxy's and third parties' alike:
a public catalog of rules, an append-only ledger of every change, jury decisions before
any deduction, and a balance derived from the ledger. The decision to put it here is
[ADR 0004](../architecture/0004-one-reputation-system.md).

Everything is **off** until the [settings record](gates.md) says otherwise. With no record,
nothing writes to the ledger and nobody is shown a score.

| Document | Covers |
| --- | --- |
| [catalog.md](catalog.md) | Versions, generic actions, categories, the four tiers, and what may never be a rule. |
| [catalog-v5.md](catalog-v5.md) / [catalog-v5.json](catalog-v5.json) | The full v5 catalog as sent to Legal, generated from the code's own data file. |
| [formula.md](formula.md) | How a figure is computed: source weight, daily decay, per-source decay, clamp, floor, expiry. |
| [jury-and-appeals.md](jury-and-appeals.md) | When a human decides, what the ledger checks, restorations and appeals. |
| [red-team.md](red-team.md) | The ways to cheat and what stops each; scheduled jobs. |
| [purposes-and-consent.md](purposes-and-consent.md) | Who may read, for what, and with whose consent. |
| [gates.md](gates.md) | The switches and legal gates, and how they are recorded. |
| [integration.md](integration.md) | The API for applications and third parties. |

## What a ledger row says

Every change carries `ruleId` and `rulesVersion` (which rule priced it), `sourceEventId`
(the reporter's id for the event, unique per application, so a retry never pays twice),
`reason` (in words the person can read, always the catalog's), `decisionId` and `caseId`
where a jury decided, a reference to the evidence (never the material),
`sourceWeight`, `sourceWeightVersion`, `dailyDecay` and `perSourceDecay` (how the figure
was reached), and `appealableUntil` and `expiresAt` on a deduction. Rows are never
edited: a correction is a compensating reversal.

## What is not built

- The consequence engine (conduct strikes and standing) and Oxy's civic modules still run
  in Oxy.
- The appeals surface for reputation (the fields and the reversal path exist).
- `@crowdsource.you/core` methods and the consumers' move onto them.
- Signals the service cannot yet see: a person's age (the under-14 protection is a flag
  nothing sets), residency (EEA status is unknown, so treated as EEA), and account
  linkage between people.
- Scheduling for the [two jobs](red-team.md#scheduled-jobs): they exist as a command.
