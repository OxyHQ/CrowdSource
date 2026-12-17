# CrowdSource Ethos — legal rules for integrators

**Version 1.0** — 3 December 2026 (Europe/Madrid). Last updated: 17 December 2026 (Europe/Madrid). This page summarises the binding legal rules for apps, sites and other services that send events to CrowdSource or read Oxy Ethos. The full texts are the CrowdSource Terms, the CrowdSource Privacy Notice, the API Terms and DPA, and the Points Catalog legal rules, published by **Oxy Platforms, Inc.**, 2810 N Church St, STE 91894, Wilmington, DE 19802, USA, legal@oxy.so.

## 1. Where Ethos lives
Ethos is computed and stored only in the CrowdSource backend. Your app does not add, subtract or keep Oxy points. You send a **generic action type** from the public Catalog, plus evidence, through the official SDK (`@crowdsource.you/core` or the successor Oxy publishes). Decisions come back on a **signed webhook**, which you must verify.

## 2. Before you get a key
You must sign the **API Terms and the GDPR Article 28 DPA**. No signed contract means no key. You are **liable for the truth of the events you submit**. If events are fabricated, Oxy revokes the key and **voids the tainted points**.

## 3. Users and consent
- Scoring a person on a third-party service requires that person to **sign in with an Oxy account** and accept the standard consent screen (do not alter it).
- **No Oxy account means no Oxy Ethos.** You may still moderate inside your own service (for example, hide a comment).
- You may **read** a user's Ethos only with that user's permission, for the purpose you stated. There is no anonymous public look-up. Do not resell Ethos or build a shadow profile.

## 4. What you may send
Only Catalog actions, with the minimum evidence for that case type. Do not send names, photos, bios, special-category data, criminal, police or court data, location or biometrics for scoring, or data of children under 14 without a lawful basis.

For agreement events, send only **third-party-signed proof that the deal occurred** (a payment or delivery confirmation). **Do not send the amount** unless Oxy asks because a jury or a reversal strictly needs it.

Self-declared events score 0.

## 5. How points are calculated
`points = base × source weight × daily decay × per-source decay`, then **capped at ±50**.

- Bases are only **0.01, 1, 10 or 50**, with the sign from the action type. You cannot set a custom value.
- Source weight is **×0.5 to ×1.5**, from a **fixed, public, versioned formula**. It is not AI. It is **never increased because you pay Oxy or because you are an Oxy app**. New sources start at ×0.5. If fabrication is found, the weight can drop immediately.
- Daily decay applies to repeatable positives only; penalties are not reduced by it. Per-source decay applies in a 30-day window. Tenants of the same operator count as one source.
- Catalog or formula changes are announced at least **30 days** ahead and are **not retroactive**, except voiding of fraudulent events.

## 6. Juries, appeals and notices
**Every deduction needs a 5-person random jury, deciding 3 of 5.** Users can appeal to a new jury for at least six months from the decision. If an appeal succeeds, you must reverse your downstream action within 7 days of the webhook. Where the Digital Services Act applies, you must issue a **statement of reasons** (art. 17). Case content is deleted 7 months after the person is notified of the decision, or 30 days after an appeal is finally resolved if later; the ledger keeps no case content.

A report alone does not deduct points. A rejected report deducts from the reporter only for **clear bad faith** (DSA art. 23), not for an honest mistake or mere repetition. Persons under 14 receive **no deductions**.

## 7. Anti-collusion (you must enforce the evidence side)
- Each **pair of people** counts at most **once per published Catalog period** (default: rolling 12 months) for agreements and for counterpart in-person attestations.
- Agreements require third-party-signed proof of occurrence (payment or delivery).
- **Reciprocal rings score 0.**
- Organising an event scores only if **verified people independent of the organiser** attend.

## 8. Prohibited use
You **must not** use Oxy Ethos to make or inform decisions about **credit, employment, insurance, access to housing, immigration or policing**. This is a material term. Oxy's own services may take Ethos into account only with human or jury review and a right to contest (GDPR art. 22).

Do not request a weight boost, a private Catalog value, or scoring of anything listed as "never scored" in the Catalog legal rules (protected grounds, opinions, health, payments, Plus, disputed debts, council debts or sanctions, use of public services, exercise of rights, or being reported).

## 9. Councils
Councils need a convenio or public contract and ENS (RD 311/2022) compliance before live data. Jury findings are not administrative acts. Public aid stays with the council. Council debts, sanctions and the use of public services are not scored.

## 10. Mentions of the gold check
If you display a Mention-style badge, gold means a **paid Mention Plus subscription**, disclosed as such. It is not identity verification. Payment must not change points.

## 11. Contact
legal@oxy.so. Changes to these integrator rules follow the 30-day notice in the API Terms and the Catalog.
