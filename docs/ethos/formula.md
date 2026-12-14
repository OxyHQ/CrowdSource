# The formula

Fixed, public, versioned and deterministic. No machine learning or language model scores
anything, weighs any source, triages or selects jurors.

    points = clamp(base x sourceWeight x dailyDecay x perSourceDecay, -50, +50)

rounded to two decimals. Under v4 every factor is 1 and `sourceWeightVersion` is 0.

## base

The rule's signed tier (see [catalog.md](catalog.md)).

## sourceWeight (`sw-v1`)

Applies to gains **and** to jury-confirmed deductions.

    w = clamp(0.5 + 0.6*F + 0.25*U + 0.15*A, 0.5, 1.5)
    F = upheld / (reviewed + 20)
    U = min(1, log10(1 + verified active Oxy users in 90 days) / 6)
    A = min(1, log2(1 + age in months) / log2(37))

- One weight **per source and per category**. A source is the operator: every application
  of one organization counts as one.
- A source with no computed weight is worth **0.5**, and a new one starts there because
  `F` shrinks to 0.
- Reliability dominates; users and age saturate, so size alone cannot win. Users are those
  Oxy verified, never a figure the tenant states.
- Recomputed monthly with smoothing: `new = 0.5*old + 0.5*computed`.
- A fraud finding sets it to 0 at once (see [red-team.md](red-team.md)).
- **Forbidden inputs:** payment, plan, Plus, being an Oxy application, or any commercial
  relationship. The function takes no such input and the configuration schema refuses one;
  a test toggles them and asserts nothing changes. Oxy's apps use the same formula.

## dailyDecay

Only for repeatable gains the catalog lists (publish, comment, share, attend an event,
confirmed report): the n-th event of the UTC day for that person and rule pays
`0.5^(n-1)`. Never for deductions (a repeat offence is full price) and never for one-off
gains.

## perSourceDecay

Gains only: `1 / (1 + max(0, P - 1) / 50)`, where `P` is the positive points that person
got from that source in the last 30 days. An independent source starts again at 1.

## Floor and expiry

- A service or third party is never shown a total below **0**, so a figure cannot shut a
  person out of an essential service. The person's own view shows the true total.
- A generic-catalog deduction stops counting after **12 months** (`expiresAt`). The row stays in the
  ledger. Rows written under v4 never expire.
