# Ethos by Oxy

Your Oxy Ethos is one record for every person and application, Oxy's and third parties' alike:
a public catalog of rules, an append-only ledger of every change, jury decisions before
any deduction, and a balance derived from the ledger. The decision to put it here is
[ADR 0004](../architecture/0004-one-reputation-system.md).

The binding legal texts are in [`../legal/`](../legal/README.md) and on oxy.so:
[terms](https://oxy.so/transparency/legal/crowdsource-terms/),
[privacy](https://oxy.so/transparency/legal/crowdsource-privacy/),
[API terms and DPA](https://oxy.so/transparency/legal/crowdsource-api/),
[integrator rules](https://oxy.so/transparency/legal/crowdsource-integrators/),
[catalog rules](https://oxy.so/transparency/legal/crowdsource-catalog/),
[council agreement](https://oxy.so/transparency/legal/crowdsource-council/).
Developer pages: [CrowdSource](https://oxy.so/developers/docs/crowdsource/),
[Ethos](https://oxy.so/developers/docs/crowdsource/ethos/). The approved
design and where the code differs from it: [`../ethos.md`](../ethos.md).

Everything is **off** until the [settings record](gates.md) says otherwise. With no record,
nothing writes to the ledger and nobody is shown a score. The EU/EEA has a switch of its
own, off by default: [activation](activation.md).

| Document | Covers |
| --- | --- |
| [catalog.md](catalog.md) | Versions, generic actions, categories, the four tiers, and what may never be a rule. |
| [catalog-v6.md](catalog-v6.md) / [catalog-v6.json](catalog-v6.json) | The full v6 catalog, generated from the code's own data file. |
| [catalog-v5.md](catalog-v5.md) / [catalog-v5.json](catalog-v5.json) | The retired v5 catalog, archived. It never took effect. |
| [formula.md](formula.md) | How a figure is computed: source weight, daily decay, per-source decay, clamp, floor, expiry. |
| [civic.md](civic.md) | Civic validations and personhood audits in this jury, the vouch cascade, and what stays in Oxy. |
| [conduct.md](conduct.md) | Identity bindings, conduct strikes, standing, and one penalty per incident. |
| [jury-and-appeals.md](jury-and-appeals.md) | When a human decides, what the ledger checks, restorations and appeals. |
| [weighted-juries.md](weighted-juries.md) | How a juror's Ethos weighs their vote (bounded, 1.0 at Ethos 0, off while scoring is off), the country spread of a panel, and the jury-confirmed spam contract. |
| [red-team.md](red-team.md) | The ways to cheat and what stops each; scheduled jobs. |
| [purposes-and-consent.md](purposes-and-consent.md) | Who may read, for what, and with whose consent. |
| [gates.md](gates.md) | The switches and legal gates, and how they are recorded. |
| [activation.md](activation.md) | The region gate, and the exact steps to turn scoring on and later enable the EU/EEA. |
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

- Oxy does not use the [civic port](civic.md) yet: its own jury still runs.
- The appeals surface for Ethos (the fields and the reversal path exist).
- The consumers' move onto `@crowdsource.you/core`'s `client.ethos`.
- Identity signals are accepted ([integration](integration.md#identity-signals-oxy)), but
  Oxy does not send them yet and no source application is designated, so everyone is
  treated as inside the EEA, not under 14 and not linked. With the EU/EEA closed, that
  means nobody is scored until Oxy sends them.
- Detecting linked accounts: the ledger reads links it is told about and finds none itself.
