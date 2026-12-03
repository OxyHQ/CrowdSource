# Reputation

The unified Oxy reputation system: one reputation per person, computed and stored
only in the CrowdSource backend, fed by generic actions that applications report
and that juries confirm.

> **Status: approved, not activated, not yet served.** Legal approved the design
> on 2026-12-03 and Nate approved the plan the same day. **Reputation is off.**
> Nothing in this tree computes a point, and no route, SDK method or webhook
> event for reputation exists. Everything below describes the approved design
> and is written in the present tense of that design, not of the code. Where the
> code already does something different, [What the code does
> today](#what-the-code-does-today) says so.
>
> It stays off until all three of these are true:
>
> 1. these documents are live on oxy.so;
> 2. Nate appoints the EU representative under GDPR Article 27;
> 3. Legalus closes the Data Protection Impact Assessment (DPIA).
>
> Until then no one is scored and no one's reputation is read. Do not build an
> integration that assumes otherwise.

**The legal documents are the binding text.** This page is the technical
reading of the approved plan. Where it and a document in
[`legal/`](./legal/README.md) differ, the legal document prevails, and the
difference is a defect in this page. Two such places are already known and are
marked **Open point** below.

## Contents

- [What the code does today](#what-the-code-does-today)
- [Architecture](#architecture)
- [Fixed tiers](#fixed-tiers)
- [The formula](#the-formula)
- [Source weighting (`sw-v1`)](#source-weighting-sw-v1)
- [Action catalog](#action-catalog)
- [What never adds or subtracts](#what-never-adds-or-subtracts)
- [Juries and appeals](#juries-and-appeals)
- [By context](#by-context)
- [Abuse defences](#abuse-defences)
- [The ledger](#the-ledger)
- [Migration from the v4 rules](#migration-from-the-v4-rules)
- [Integration API](#integration-api)
- [The Mention badge](#the-mention-badge)
- [Legal documents](#legal-documents)
- [What this page cannot tell you](#what-this-page-cannot-tell-you)

## What the code does today

The approved design asks for several things the code on `main` does not do. They
are listed first so that nobody reads the rest as a description of behaviour.

| The approved design | `main` today |
| --- | --- |
| A points ledger, a source-weight computation, a Points Catalog and the decays. | **Not built.** No module under `packages/backend/src/modules` computes points or a source weight, and none holds a catalog. |
| A reputation API for integrators, and SDK methods to send a catalog action. | **Not served.** `docsClaims.test.ts` asserts that no route matches `/reputation`. `@crowdsource.you/core` has no reputation method. See [Integration API](#integration-api). |
| A deduction needs a jury of 5 that decides 3 of 5. | **Different.** The moderation jury opens at 3 reviewers and escalates through 5 to 7 (`COMMUNITY_ROUNDS` in `modules/sortition/panelSpec.ts`), with the thresholds in `modules/consensus/consensus.ts`. A 5-juror, 3-of-5 jury for reputation is not implemented. |
| A 30-day appeal window. | **Not built.** [The appeals ADR](./architecture/appeals.md) records "no appeal deadline" as a deliberate choice that waits on the retention work. |
| Case data deleted 30 days after the final decision or appeal. | **Not built.** `cases.retention_days` is recorded and nothing sweeps a case ([account erasure](./architecture/account-erasure.md#not-covered-yet)). |
| Reputation computed here, and the Oxy Trust module removed from the Oxy API. | **Not reflected yet.** [ADR 0003](./architecture/0003-reputation-axes.md) and [`api/README.md`](./api/README.md#what-is-not-served) still describe a one-way bridge that emits a decision to Oxy Trust. They describe the architecture before this plan and are **not edited by this change**; they will be revised when the implementation lands. |
| A signed webhook that carries decisions back. | **Exists** for moderation decisions. See [webhooks](./api/webhooks.md). It carries no reputation effect. |

One thing the approved design does **not** change: a reviewer still never sees
anyone's reputation, and a vote still counts as one. Source weight (below)
scales *points*; it is never applied to a vote.

## Architecture

There is one reputation. It is computed and stored only in the CrowdSource
backend.

- An application (an Oxy app, a third party, or a council) sends a **generic
  action type plus evidence** through the official SDK, `@crowdsource.you/core`
  or the successor Oxy publishes.
- The application **never sends a point value** and **never stores Oxy points**.
- Decisions come back on a **signed webhook**, which the integrator must verify.
- Identity and the 18+ check come from the Oxy API.
- The Oxy Trust module leaves the Oxy API and is deleted there.

Without an Oxy account there is no Oxy reputation. A third party may only act
within its own service, for example by hiding a comment. Reputation is read only
with the person's permission, and anonymous public reads end.

## Fixed tiers

Every action has one of four base values. The sign comes from the action type.
There are no bespoke values for any customer.

| Tier | Base | Used for |
| --- | ---: | --- |
| Minimum | 0.01 | Everyday actions: publish, comment, attend an event. |
| Mild | 1 | Endorsements, confirmed reports, jury votes, verified good deeds. |
| Serious | 10 | Agreements, verified personhood, serious breaches or non-payment. |
| Very serious | 50 | A very serious breach or conduct. The final result is capped at ±50. |

Paying Oxy, or being an Oxy app, adds no weight. Changes to the catalog or the
formula are announced at least 30 days ahead and are **not retroactive**, with
one exception: points that arose from fabricated or fraudulent events are voided.

## The formula

```text
points = base × sourceWeight × dailyDecay × perSourceDecay      then clamped to ±50
```

| Factor | Applies to | Range |
| --- | --- | --- |
| `base` | Every event. One of 0.01, 1, 10, 50, signed by the action type. | 0.01 – 50 |
| `sourceWeight` | Automatic positives **and** jury negatives. Not to a vote. | 0.5 – 1.5 |
| `dailyDecay` | **Repeatable positives only**: publish, share, attend, report. | `0.5^(n−1)` |
| `perSourceDecay` | Positives from one source over a 30-day window. | ≤ 1 |

- **`dailyDecay`.** The first event of the day for that person and action type
  counts in full. The n-th is multiplied by `0.5^(n−1)`. **Penalties are never
  reduced by repetition.**
- **`perSourceDecay`.** Over a 30-day window, further positives from the same
  source lose value after the first ones; a positive from an independent source
  starts again at full value. **Open point:** the approved plan fixes this
  behaviour but gives no curve. The curve will be published with the catalog
  version that is activated, and is not stated here so that it is not invented.
- **No diversity bonus.** Events arriving from many different sources earn
  nothing extra.
- **The rules are fixed, public and versioned.** There is no machine learning in
  scoring, in source weights or in juror selection. Any future use would need a
  new legal review ([catalog legal rules §1.2](./legal/catalog-legal-rules.md)).
- **Precision and rounding** of the stored result are not specified by the
  approved plan.

### Worked examples

These use the source weights from the [next section](#source-weighting-sw-v1),
and assume `perSourceDecay = 1` (the first positive from that source in the
window). They illustrate the arithmetic; they are not catalog figures.

| Event | Calculation | Result |
| --- | --- | ---: |
| Third post of the day by one person, source weight 1.2348 | 0.01 × 1.2348 × 0.5² × 1 | +0.0031 |
| Jury-confirmed serious breach, source weight 1.2348 | −10 × 1.2348 (decay does not reduce a penalty) | −12.35 |
| Jury-confirmed very serious breach, source weight 1.5 | −50 × 1.5 = −75, clamped | −50 |
| Jury-confirmed mild breach, new source (weight 0.5) | −1 × 0.5 | −0.5 |

## Source weighting (`sw-v1`)

A source is a tenant, application or service in a context. Its weight reflects
how reliable its events have proved, not how large it is or what it pays.

```text
sourceWeight = clamp( 0.5 + 0.6·F + 0.25·U + 0.15·A , 0.5 , 1.5 )

F = upheld / (reviewed + 20)
U = min( 1 , log10( 1 + verifiedUniqueActiveOxyUsers90d ) / 6 )
A = min( 1 , log2( 1 + ageMonths ) / log2( 37 ) )
```

| Term | Meaning |
| --- | --- |
| `F` | Reliability: how many of the source's reviewed events held up under jury review or appeal. The `+ 20` is a prior, so a source with no reviewed events has `F = 0` and starts at **0.5**, and `F` approaches but never reaches 1. |
| `U` | Size, saturating. Counts only unique, verified, active, sybil-filtered Oxy accounts over 90 days. Reaches 1 at about one million. Never a figure the app declares. |
| `A` | Age, saturating at 36 months. |

Reliability carries the most weight (0.6 against 0.25 and 0.15), so a small
reliable source outweighs a large unreliable one.

| Source | Reviewed / upheld | Users (90d) | Age | `F` | `U` | `A` | Weight |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| New | 0 / 0 | 0 | 0 months | 0 | 0 | 0 | **0.50** |
| Growing | 500 / 400 | 10,000 | 12 months | 0.769 | 0.667 | 0.710 | **1.23** |
| Established | 1,000 / 980 | 1,000,000 | 36 months | 0.961 | 1 | 1 | **1.48** |

Further rules:

- **Per source and context.** Content, deals and in-person each carry their own
  weight.
- **Recomputed monthly, with smoothing.**
- **Same operator, one source.** Tenants of the same operator count as one.
- **Not inputs:** paying Oxy, being owned by Oxy, being an Oxy app, or any size
  figure the application declares.
- **Fraud.** A fraud finding drops the weight immediately and reverses the
  affected points retroactively. This is the one retroactive step.
- **Where it applies.** To automatic positives and to jury negatives.

The version is recorded on every ledger row as `sourceWeightVersion`.

## Action catalog

This is the generic catalog: the base value *before* source weight and decays.
The numeric catalog is a **version that will be activated on at least 30 days'
notice**; until then migrated v4 figures stay as they were
([catalog legal rules](./legal/catalog-legal-rules.md), preamble). "Fade" is the
12-month expiry the legal text calls *caída*: points from that event expire
after 12 months.

Every deduction needs a jury (3 of 5). Positives are automatic only for
objectively verifiable events with signed evidence. Self-declared events score 0.

**Content**

| Action | Base | Jury | Conditions | Fade |
| --- | ---: | --- | --- | --- |
| Publish or comment on a service | +0.01 | No (objective fact) | Daily cap and decays. New accounts damped. | 12 months |
| Share or republish content | +0.01 | No | Daily cap and decays. | 12 months |
| Mild rule breach (spam, flood) | −1 | 3 of 5 | Daily cap. A report alone does not subtract. | 12 months |
| Serious breach (harassment, impersonation, content fraud) | −10 | 3 of 5 | Final cap ±50. | 12 months |
| Very serious rule breach | −50 | 3 of 5 | Final cap ±50. A possible crime goes to the authorities; no criminal records are imported. | 12 months |

**Community**

| Action | Base | Jury | Conditions | Fade |
| --- | ---: | --- | --- | --- |
| Endorsement or recommendation received | +1 | No | 10 endorsers per person; 300 a day per endorser; not from new or restricted accounts. | None |
| Real person verified | +10 | No (once, never purchased) | One per person. Daily decay does not apply. | None |
| Jury vote in line with the evidence or with control cases | +1 | Control cases | Daily cap. | None |
| Endorsing someone who proves false | −10 | 3 of 5 | Up to the stake; cap −50 in 30 days. | 12 months |

**Deals**

| Action | Base | Jury | Conditions | Fade |
| --- | ---: | --- | --- | --- |
| Formalised agreement (contract, lease, person-to-person service) | +10 | No (objective fact) | Proof signed by a third party (a payment or delivery confirmation). The other party's word is worth 0. Pair rule below. | None |
| Agreement fulfilled | +10 | No | Payment settled or delivery confirmed by a third party. Pair rule below. | None |
| Clean fulfilment (no damage, no debts) | +10 | No | Third-party proof. Pair rule below. | None |
| Agreed resolution of a dispute | +1 | No; both parties sign | One per dispute. | 12 months |
| Mild delay or breach of an agreement | −1 | 3 of 5 | Prior notice. | 12 months |
| Agreement default (for example non-payment) | −10 | 3 of 5 | Debt certain, due and uncontested; prior notice; reversed on payment. | 12 months |

**In person**

| Action | Base | Jury | Conditions | Fade |
| --- | ---: | --- | --- | --- |
| Attendance at an event, attested by the organiser | +0.01 | No; signed, never self-declared | Signed evidence; daily and per-source decays. | 12 months |
| In-person interaction attested by the counterpart | +10 | No; signed, never self-declared | Pair rule below; reciprocity detection. | None |
| Organise an in-person event | +1 | No | Only with at least 5 verified attendees independent of the organiser (no linked accounts, no frequent reciprocal partners). | 12 months |
| Verified good in-person deed | +1 | No; the person's consent | Signed evidence; daily cap. | 12 months |
| In-person verification of a person (with a stake) | +1 | No | With a stake. | None |
| Mild in-person misconduct | −1 | 3 of 5 | Never from criminal records or police data. | 12 months |
| Serious in-person misconduct | −10 | 3 of 5 | Never from criminal records or police data. | 12 months |
| Very serious in-person misconduct | −50 | 3 of 5 | A possible crime goes to the authorities; no records imported. | 12 months |

**Moderation**

| Action | Base | Jury | Conditions | Fade |
| --- | ---: | --- | --- | --- |
| Report confirmed as true | +1 | The same case | Daily cap and decays. | 12 months |
| Clearly bad-faith report | −1 | 3 of 5 | Only clear bad faith (DSA art. 23). A good-faith mistake or repetition alone does not subtract. | 12 months |
| Jury vote against the evidence, or trolling | −10 | Control cases | Losing in the minority does not subtract. | 12 months |

Publishing is not scored for quality, only for existing. Everyday actions are
worth 0.01, not 1. Every subtraction needs a 5-person jury deciding 3 of 5 and is
not softened by repetition.

> **Open point: the pair period.** The approved plan says each pair of people
> counts **once per 90 days** per action type for agreements and counterpart
> attestations. The catalog legal rules say **once per published Catalog period,
> by default a rolling 12 months** ([§2](./legal/catalog-legal-rules.md)), and
> the API terms say "per published period". The two numbers differ. This page
> does not choose: the period in force is the one in the catalog version that is
> activated. It needs reconciling before activation.

## What never adds or subtracts

Reproduced from the approved plan; the binding wording is
[catalog legal rules §3](./legal/catalog-legal-rules.md).

- Protected grounds (Ley 15/2022), opinions, health, private life, criminal
  records or police data (GDPR arts. 9 and 10).
- Paying, Mention Plus, donations, purchases, wealth, or debts that are not a
  catalog deal; contested, minor or expired debts.
- Council sanctions or debts (LOPDGDD arts. 20 and 27); filing a form or using a
  public service.
- Appealing, complaining, withdrawing consent, not using CrowdSource, or not
  signing in on a third-party site.
- Being reported (it subtracts only if a jury confirms); a good-faith report even
  if it is rejected; losing a vote in the minority.
- Self-declarations; anything a third party asks outside the catalog; conduct
  outside a defined action.
- A weight surcharge for paying Oxy or for being an Oxy app.

## Juries and appeals

**Approved rules**

- **Jury.** 5 random people with no relation to the parties; the decision is 3 of
  5 (51% is not enough).
- **Who can be a juror.** Oxy-verified, 18 or over, with geographic diversity.
  Minors never sit.
- **No deduction without a jury.** A deduction requires a `decisionId`. A report
  alone never subtracts.
- **Appeal.** 30 days, to a new jury. A reversal restores the points. Appealing
  never subtracts.
- **Blindness.** The jury sees what each case type declares, with name, photo and
  bio hidden.
- **Statement of reasons** (DSA art. 17) whenever a restriction is applied.
- **Retention.** Case data is deleted 30 days after the final decision or later
  appeal. The ledger does not keep case content.
- **Floor and cap.** The final result is capped at ±50, and reputation never
  blocks an essential service.
- **Under 14.** No deductions until safeguards with a guardian are defined.
- **Juror integrity.** Jurors are random and unrelated, identities are hidden,
  votes are staggered, juror reliability is tracked, and a vote against the
  evidence is penalised.

**What exists in code today**

The moderation jury, its blindness, its appeals (a new panel, the appeal ladder)
and its signed decision webhooks exist and are documented in
[appeals](./architecture/appeals.md), [policies](./policies/README.md) and
[webhooks](./api/webhooks.md). They do not yet produce reputation, do not use a
3-of-5 rule, and do not carry the 30-day window or the 30-day deletion.
[What the code does today](#what-the-code-does-today) lists the differences.

## By context

- **Oxy apps.** SDK, signed event and evidence. Objective positives are
  automatic; every subtraction is a jury decision. Consent is Oxy's terms at
  sign-up. The same catalog and weight formula apply; being an Oxy app is no
  advantage.
- **Third-party apps.** SDK and webhooks, only with a signed contract and DPA.
  The same decision rules apply. The third party chooses only the action type,
  never the value. The person signs in with Oxy once; reading reputation needs
  their permission. There are no custom spam definitions.
- **Councils and public services.** SDK, an agreement and the Spanish National
  Security Scheme (ENS). The jury is not an administrative act, and aid is
  granted by the council. Consent is per tenant, and an equivalent path must
  exist without a reputation account. Using a procedure never adds points, and
  reputation does not decide aid. The agreement is a template:
  [`legal/council-agreement.md`](./legal/council-agreement.md).
- **In person.** A signed attestation by the other person. Negatives always go to
  a jury and are never based on criminal records. Both parties know the fact in
  advance (for example a poster or QR). No geolocation or biometrics. Evidence is
  deleted after 30 days. Weight is per context.

**Prohibited uses by third parties.** Credit, employment, insurance, access to
housing, immigration and policing ([API terms §5](./legal/third-party-api-terms-and-dpa.md),
[catalog legal rules §1.8](./legal/catalog-legal-rules.md)). Oxy's own services
(for example Homiio rentals or FairCoin aid) may take reputation into account
only with human or jury review available and a right to contest.

> **Open point: housing.** The approved plan lists the third-party prohibition as
> "credit, employment, insurance, immigration or policing". The v1.0 legal texts
> add *access to housing*. This page follows the legal texts.

## Abuse defences

The rules, not a threat model. The structural threats are in the
[threat model](./architecture/threat-model.md).

| Abuse | Rule |
| --- | --- |
| Self-declared good deeds or deals | Only signed events from a tenant with a contract and evidence count. Self-declaration is 0. |
| A fabricated event by an app | API contract liability; audit, sharp weight drop, key revocation, retroactive voiding. |
| Inflating users to raise weight | Weight never uses figures the app declares. Only unique, verified, active, sybil-filtered Oxy accounts count; size saturates; cap ×1.5. |
| Paying Oxy, or being an Oxy app, for more weight | The formula forbids it. |
| Fake accounts or endorsement rings | One Oxy account per person; damping for new accounts; reciprocal-graph and collusion detection. |
| Point farming by mass publishing | Geometric daily decay (×0.5 each time) on repeatable positives, plus a daily cap. |
| Inflating reputation from a single app | 30-day per-source decay; the same operator counts as one source. |
| Forged evidence | Suspension under the terms. No evidence, no event. |
| Jury bribery or brigading | Random unrelated jurors, hidden identities, staggered votes, juror reliability, a penalty for voting against the evidence. |
| False reports | Being reported never subtracts; only a confirmed jury finding does. Clear bad-faith reporting subtracts from the reporter. |
| Covert reputation reads or resale | Per-tenant permission; no anonymous public reads; contracts forbid foreign uses. |
| Rewriting history | The ledger is append-only. |
| Two friends repeatedly signing fake agreements | Each pair counts once per period; signed third-party proof is required; the other party's word is 0. |
| Two people attesting a daily in-person interaction | The same pair rule. If a group's positives are mostly mutual, those points go to 0 and the case goes to human review. |
| An organiser inventing events with fake accounts | Organising scores only with at least 5 verified attendees independent of the organiser. |

## The ledger

Every change is appended and nothing is rewritten. A row records:

| Field | Meaning |
| --- | --- |
| `ruleId`, `rulesVersion` | The catalog rule and its version. |
| `sourceEventId` | The event the source sent. |
| `decisionId` | The jury decision, required for every deduction. |
| `sourceWeight`, `sourceWeightVersion` | The weight applied and the formula version that produced it. |
| `dailyDecay`, `perSourceDecay` | The two decays applied. |
| the effect and the reason | The person can see the reason. |

The ledger does not store case content. Entries are kept for the life of the
account plus 12 months, then anonymised
([catalog legal rules §1.6](./legal/catalog-legal-rules.md)). The row layout is
the approved design's; **no schema for it exists in the repository yet.**

## Migration from the v4 rules

Phase 1 moves the existing ledger (`reputationRules` v4) **without changing any
figure**, so no history is lost or altered. The generic catalog and formula above
are the next version, activated with 30 days' notice and without retroactivity.
The planned base mapping:

| v4 action | Value | Becomes | Value |
| --- | ---: | --- | ---: |
| `endorsement_received` | +2 | Endorsement received | +1 |
| `real_life_attested` | +25 | In-person interaction attested | +10 |
| `peer_validated` | +8 | Covered by the case jury (no separate action) | — |
| `validation_correct` | +3 | Jury vote in line with the evidence | +1 |
| `validation_incorrect` | −10 | Vote against the evidence or trolling | −10 |
| `personhood_verified` | +10 | Real person verified | +10 |
| `personhood_vouched` | +5 | In-person verification of a person | +1 |
| `vouch_cascade_slashed` | −10 (stake) | Endorsing someone who turns out false | −10 |
| `lease_signed` | +10 | Formalised agreement | +10 |
| `lease_completed` | +15 | Agreement fulfilled | +10 |
| `clean_moveout` | +8 | Clean fulfilment | +10 |
| `lease_default` | −12 | Agreement default | −10 |

From activation of the new code, no v4 subtraction is applied without a jury
`decisionId` (3 of 5), even while the numeric value is kept until the version
changes. Weights and decays are not rewritten onto migrated history. The v4
ledger is not in this repository.

## Integration API

> **Not yet served.** There is no reputation route, no SDK method for it and no
> reputation webhook event. This section states the intended contract in prose
> only. It names no endpoint, because none exists; the route tables in
> [`api/`](./api/README.md) list what is served, and a reputation route is
> asserted absent by `docsClaims.test.ts`.

The intended contract, as approved:

1. **What you send.** A generic action type from the public catalog, plus the
   evidence for it, through the official SDK (`@crowdsource.you/core` or the
   successor Oxy publishes). Never a point value. Evidence is the minimum the
   case type needs; for agreements, only third-party-signed proof that the deal
   occurred, never the amount. Self-declared events score 0.
2. **What you never do.** Add, subtract or keep Oxy points; set a value; boost a
   weight; look up a reputation anonymously.
3. **What you receive.** Decisions on a signed webhook. **You must verify the
   signature.** The mechanism that exists today is documented in
   [webhooks](./api/webhooks.md#signature), and `@crowdsource.you/core/express`
   implements it. What a reputation event on that channel would look like is not
   defined yet.
4. **What you must do with it.** Honour appeal outcomes (reversal within 7 days
   of the webhook), and give users a statement of reasons where the DSA applies
   ([API terms §6](./legal/third-party-api-terms-and-dpa.md)).
5. **Before you get a key.** No API key is issued until the CrowdSource API Terms
   and the GDPR Article 28 DPA are signed and the customer's identity is
   verified. You are liable for the truth of the events you submit; fabrication
   means key revocation and voiding of the tainted points.
6. **Users.** Scoring a person on a third-party service needs that person to sign
   in with an Oxy account and accept the standard consent screen, unaltered.
   Reading their reputation needs their permission, for the purpose you stated.

The binding wording is [`legal/docs-reputation-legal.md`](./legal/docs-reputation-legal.md)
(the integrator page) and [`legal/third-party-api-terms-and-dpa.md`](./legal/third-party-api-terms-and-dpa.md).

What does exist and is unrelated to reputation: the moderation API in
[`api/`](./api/README.md), where an application sends a report and receives a
decision.

## The Mention badge

Not live, and not to be presented as live until it ships. Verification is never
paid, and paying does not change points or any application's weight. When
reputation starts, a badge appears and its colour runs from light to strong as
reputation grows. A **gold check** means a paid Mention Plus subscription (and,
where product rules provide, a maximum score); on tap it says "Plus subscriber"
and the reputation level separately, and never "verified identity".
[Catalog legal rules §1.10](./legal/catalog-legal-rules.md).

## Legal documents

The six documents below are Legalus's v1.0 wording, published verbatim in
[`legal/`](./legal/README.md). Placeholders in them are left as written.

| Document | In this repository | Intended oxy.so page |
| --- | --- | --- |
| Terms of Use (users and jurors) | [`legal/crowdsource-terms.md`](./legal/crowdsource-terms.md) | `https://oxy.so/transparency/legal/crowdsource-terms/` |
| Privacy Notice | [`legal/crowdsource-privacy.md`](./legal/crowdsource-privacy.md) | `https://oxy.so/transparency/legal/crowdsource-privacy/` |
| API Terms and DPA (template) | [`legal/third-party-api-terms-and-dpa.md`](./legal/third-party-api-terms-and-dpa.md) | `https://oxy.so/transparency/legal/crowdsource-api/` |
| Points Catalog legal rules | [`legal/catalog-legal-rules.md`](./legal/catalog-legal-rules.md) | `https://oxy.so/transparency/legal/crowdsource-catalog/` |
| Legal rules for integrators | [`legal/docs-reputation-legal.md`](./legal/docs-reputation-legal.md) | `https://oxy.so/transparency/legal/crowdsource-integrators/` |
| Council collaboration agreement (template) | [`legal/council-agreement.md`](./legal/council-agreement.md) | `https://oxy.so/transparency/legal/crowdsource-council/` |

**The oxy.so pages are not yet published.** They are the paths the website will
serve; until it does they do not resolve. This page's own intended address is
`https://oxy.so/developers/docs/crowdsource/reputation/`, and that does not
resolve until CrowdSource is added to the website's docs registry.

## What this page cannot tell you

- **That reputation works.** It is not implemented in this tree and not active.
- **The `perSourceDecay` curve, the rounding of stored points, or the pair
  period.** Not fixed by the approved plan, or fixed differently in two places.
  See the open points above.
- **The API shape.** No reputation route, SDK method or webhook event exists, so
  there is no schema to cite.
- **A reputation schema.** The ledger's fields are the approved design's; no
  table exists yet.
- **That the 3-of-5 jury, the 30-day appeal window or the 30-day case deletion
  exist.** They do not, as [the first table](#what-the-code-does-today) says.
- **Whether the Article 27 representative or the DPIA are in place.** Both are
  open activation gates; this page does not track them.
- **What the Oxy Trust removal changes elsewhere.** That is Oxy's repository, not
  this one.
