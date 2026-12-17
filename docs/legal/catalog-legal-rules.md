# Points Catalog — Legal Rules / Reglas legales del catálogo de puntos

**Version 1.0** — 3 December 2026 (Europe/Madrid). Last updated: 17 December 2026 (Europe/Madrid). Public document (EN / ES). These rules bind every Catalog version. The numeric Catalog below is the generic catalog for the version that will be activated on at least 30 days' notice. Until that activation, migrated v4 figures stay as they were; no deduction is applied in the new code without a jury `decisionId`.

Provider / Proveedor: **Oxy Platforms, Inc.**, 2810 N Church St, STE 91894, Wilmington, DE 19802, USA, legal@oxy.so.

## 1. Rules for all contexts / Reglas comunes

1. **Fixed, public, versioned.** Every point-changing event has an ID, a base value, rule text, a version and an effective date. No bespoke values per customer. Changes to the Catalog or the source-weight formula are announced at least 30 days ahead and are **not retroactive**, except that points arising from fabricated or fraudulent events may be voided. Previous versions are archived. / Catálogo y fórmula fijos, públicos y versionados, sin valores a medida; cambios con al menos 30 días y sin retroactividad, salvo anulación por fraude.

2. **Fixed rule-based formula, no AI.** Points = base × source weight × daily decay × per-source decay. The final result is **capped at ±50**. Source weight is between ×0.5 and ×1.5, from a fixed public versioned formula, **not** machine learning or any other AI system, and **never boosted because a service pays Oxy or is an Oxy app** (AI Act, Regulation (EU) 2024/1689, art. 5(1)(c) targets AI social scoring; this formula is not an AI system. Any future ML or LLM use in scoring, triage, weighting or juror selection needs a new legal review). A new source starts at ×0.5. Reliability counts more than size. Tenants of the same operator are one source. Daily decay (0.5^(n−1)) applies only to repeatable positives; **penalties are not reduced by daily decay**. Per-source decay applies in a 30-day window; positives from an independent source start at full value. / Fórmula fija, sin IA; tope final ±50; sin recargo de peso por pagar a Oxy o por ser app de Oxy.

3. **Human decision before any subtraction.** No deduction without a 5-juror decision, 3 of 5, recorded as `decisionId`. Positive points may be automatic only for objectively verifiable events that meet the evidence rules in this document and the Catalog. Self-declaration scores 0.

4. **Immutable ledger.** Every change is appended (ruleId, rulesVersion, sourceEventId, decisionId, sourceWeight, sourceWeightVersion, daily and per-source decay, effect and reason). The user can see the reason. Contest for at least six months from the decision; a new jury hears the appeal; a reversal restores points. Appealing does not subtract points.

5. **Statement of reasons** (DSA art. 17) whenever a restriction or a denial follows.

6. **Case data deleted** 7 months after the person is notified of the decision, or 30 days after an appeal or out-of-court dispute is finally resolved if later (Privacy Notice §7). The ledger keeps no case content. Ledger entries are kept for the life of the account plus 12 months, then anonymised. Where the Catalog states a 12-month expiry ("caída"), the points from that event expire after 12 months.

7. **Consent once per Connected Service.** No scoring from a third-party site without a signed-in Oxy account. No sharing or reading of Ethos with a third party without the user's permission. No Oxy account means no Oxy Ethos. No anonymous public look-up.

8. **Ethos is not a legal status.** Third parties must not use it for credit, employment, insurance, housing access, immigration or policing. Oxy's own services (for example Homiio rentals or FairCoin aid) may take it into account only with human or jury review available and a right to contest (GDPR art. 22). It never blocks an essential service. Paying, including Mention Plus, never changes points or source weight.

9. **Under-14s: no deductions.** Minors never sit as jurors.

10. **Gold Mention badge.** Colour reflects Ethos. Gold means an active Mention Plus subscription (a paid feature) and, where product rules so provide, a maximum Ethos score. On tap it must say the holder is a Mention Plus subscriber, and separately the Ethos level. It must never be presented as verified identity.

## 2. Anti-collusion / Anticoliusión

These limits apply on top of the table below. / Estos límites se aplican además de la tabla.

- **Each pair of natural persons** may generate scoring events for formalised, fulfilled or clean-performance **agreements**, and for **in-person attestations between counterparts**, at most **once per published Catalog period** (by default, a rolling 12 months). / Cada pareja de personas, como máximo una vez por periodo publicado (por defecto, 12 meses móviles) en acuerdos y en atestaciones presenciales entre contrapartes.
- **Agreements** (formalised, fulfilled, clean performance) require **third-party-signed proof** that the deal occurred (a payment confirmation or a delivery confirmation). Only the fact that it occurred is stored. **The amount is not stored** unless strictly necessary for a jury or a reversal, and is then deleted with the case (rule 6). / Los acuerdos exigen prueba firmada por un tercero (pago o entrega); no se guarda el importe salvo necesidad.
- **Reciprocal rings** (groups of accounts that score one another) **score 0**. / Los anillos recíprocos valen 0.
- **Organising an event** scores only if **verified people who are independent of the organiser** attend. Related accounts do not count. / Organizar un acto solo suma si asisten personas verificadas e independientes del organizador.
- New or restricted accounts are damped as the Catalog provides. Graph and Sybil checks may zero collusive events.

## 3. NEVER add or subtract points for / NUNCA suman ni restan puntos

- Any **protected ground** (Ley 15/2022 art. 2: birth, racial or ethnic origin, sex, religion, belief or opinion, age, disability, sexual orientation or gender identity or expression, illness or health, serological status, genetic predisposition, language, socio-economic status, or any other personal or social condition or circumstance), including proxies.
- **Criminal records, convictions, charges, arrests or offences**, or any police or court data (GDPR art. 10). If conduct may be a crime, it is referred to the authorities; it is not imported as a record.
- **Political, religious or philosophical opinions, trade-union membership, health or sex life** as such (GDPR art. 9). Lawful speech is never penalised for viewpoint. Spam and abuse rules must be content-neutral and viewpoint-neutral.
- **Payment of money** (no buying points; no points for subscriptions, donations, purchases, FairCoin holdings; Mention Plus has zero effect on Ethos or source weight).
- **Wealth, income, credit scores**, or debts that are not a Catalog agreement event.
- **Disputed, uncertain, not-yet-due or time-barred debts**; debts of minors; debts without prior notice to the debtor.
- **Council or other public-authority debts or administrative sanctions** (LOPDGDD arts. 20 and 27); **using a public service or completing a public procedure**.
- **Lawful exercise of rights**: appealing, filing a data-protection, DSA or consumer complaint, unsubscribing, withdrawing consent, whistleblowing, or reporting in good faith (even if the jury does not uphold the report).
- **Non-use** of CrowdSource, or refusal to sign in on a third-party site.
- Anything a council or third party asks **outside the Catalog**; third-party disputes with no jury decision where a deduction is involved.
- **Private life or off-platform conduct** not covered by a defined action; location, biometrics, contacts.
- **Being reported** (a report alone never subtracts); **sitting on the losing minority of a jury**.
- **A rejected report**, except where a jury finds **clear bad faith** (DSA art. 23). An honest mistake or mere repetition does not deduct.
- **Self-declarations**; a source-weight surcharge for paying Oxy or for being an Oxy app.
- **Persons under 14**, as to deductions.

## 4. Generic catalog (base values, before weight and decays) / Catálogo genérico (base, antes de peso y caídas)

| Category / Categoría | Action / Acción | Base | Jury / Jurado | Limits / Límites | Expiry / Caída |
|---|---|---:|---|---|---|
| Content / Contenido | Publish or comment on a service / Publicar o comentar en un servicio | +0.01 | No (objective fact) | Daily cap and decays; new accounts damped | 12 months |
| Content / Contenido | Share or repost content / Compartir o republicar contenido | +0.01 | No (objective fact) | Daily cap and decays | 12 months |
| Content / Contenido | Minor rule breach (spam, flood) / Infracción leve de normas (spam, flood) | −1 | Yes, 3 of 5 | Daily cap; a report alone does not deduct; daily decay does not reduce a penalty | 12 months |
| Content / Contenido | Serious breach (harassment, impersonation, content fraud) / Infracción grave (acoso, suplantación, fraude de contenido) | −10 | Yes, 3 of 5 | Final cap ±50 | 12 months |
| Content / Contenido | Very serious rule breach / Infracción muy grave de normas | −50 | Yes, 3 of 5 | Final cap ±50; possible crimes go to the authorities; no criminal records imported | 12 months |
| Community / Comunidad | Endorsement or recommendation received / Aval o recomendación recibida | +1 | No | 10 endorsers per person; 300 per day per endorser; not from new or restricted accounts | No |
| Community / Comunidad | Verified real person / Persona real verificada | +10 | No (once, never for sale) | Once per person; daily decay does not apply | No |
| Community / Comunidad | Juror vote in line with the evidence or with control cases / Voto de jurado acorde a la evidencia o a casos de control | +1 | Control | Daily cap | No |
| Community / Comunidad | Endorsing someone who proves false / Avalar a alguien que resulta falso | −10 | Yes, 3 of 5 | Up to the stake; cap −50 in 30 days | 12 months |
| Deals / Tratos | Formalised agreement (contract, rental, person-to-person service) / Acuerdo formalizado | +10 | No (objective fact) | 1 per agreement; pair and third-party-proof rules in §2 | No |
| Deals / Tratos | Agreement fulfilled / Acuerdo cumplido | +10 | No (objective fact) | 1 per agreement; pair and third-party-proof rules in §2 | No |
| Deals / Tratos | Clean performance (no damage, no debts) / Cumplimiento limpio (sin daños ni deudas) | +10 | No (objective fact) | 1 per agreement; pair and third-party-proof rules in §2 | No |
| Deals / Tratos | Agreed resolution of a dispute / Resolución acordada de una disputa | +1 | No; both parties sign | 1 per dispute | 12 months |
| Deals / Tratos | Delay or minor breach of an agreement / Retraso o incumplimiento leve de un acuerdo | −1 | Yes, 3 of 5 | Prior notice | 12 months |
| Deals / Tratos | Breach of agreement (for example non-payment) / Incumplimiento de acuerdo (p. ej. impago) | −10 | Yes, 3 of 5 | Debt certain, due and undisputed; prior notice; reversed on payment | 12 months |
| In person / Presencial | Attendance at an event, attested by the organiser / Asistencia a un acto, atestada por el organizador | +0.01 | No; signed, never self-declared | Signed evidence; daily and per-source decays | 12 months |
| In person / Presencial | In-person interaction attested by the counterpart / Interacción presencial atestada por la contraparte | +10 | No; signed, never self-declared | Signed evidence; daily cap; pair rule in §2 | No |
| In person / Presencial | Verified good in-person act / Buena acción presencial verificada | +1 | No; the person's consent | Signed evidence; daily cap | 12 months |
| In person / Presencial | Organising a verified in-person event / Organización de un acto presencial verificado | +1 | No; objective evidence | Daily cap; per-source decay; independent verified attendees required (§2) | 12 months |
| In person / Presencial | In-person verification of a person (with a stake) / Verificación presencial de una persona (con stake) | +1 | No | With a stake | No |
| In person / Presencial | Minor in-person misconduct / Mala conducta presencial leve | −1 | Yes, 3 of 5 | Never from criminal records or police data | 12 months |
| In person / Presencial | Serious in-person misconduct / Mala conducta presencial grave | −10 | Yes, 3 of 5 | Never from criminal records or police data | 12 months |
| In person / Presencial | Very serious in-person misconduct / Mala conducta presencial muy grave | −50 | Yes, 3 of 5 | Possible crimes go to the authorities; no records imported | 12 months |
| Moderation / Moderación | Report confirmed as well-founded / Reporte confirmado como cierto | +1 | Yes (the same case) | Daily cap and decays | 12 months |
| Moderation / Moderación | Report in clear bad faith / Reporte de mala fe clara | −1 | Yes, 3 of 5 | Only clear bad faith (DSA art. 23); a good-faith error or mere repetition does not deduct | 12 months |
| Moderation / Moderación | Juror vote against the evidence or a troll vote / Voto de jurado contra la evidencia o de troll | −10 | Control cases | Losing on the minority side does not deduct | 12 months |

Everyday acts are worth 0.01, not 1. Publishing is not scored for "quality": only that the content exists. Signs come from the action type.

## 5. Context rules / Reglas por contexto

### A. Oxy apps (Mention, Homiio and others)
The same Catalog and the same weight formula. Being an Oxy app confers no advantage. Mention content deductions (spam, harassment, fake reports) only after a jury. Homiio or other agreement non-payment (−10 base): only after (i) a debt that is certain, due, payable and not disputed; (ii) prior notice to the debtor; (iii) jury confirmation; (iv) no use of dismissed or still-disputed claims; (v) expiry after 12 months and reversal on payment. Conditions inspired by LOPDGDD art. 20; CrowdSource is not offered as a credit-information system. Mention badge: colour = Ethos; gold = Plus subscriber (paid, disclosed on tap, never "verified identity").

### B. Third-party apps
Only after signed API Terms plus a GDPR art. 28 DPA. Scoring only if the user signs in with an Oxy account (one-time consent). The third party sends only Catalog events, cannot set values, and may read Ethos only with the user's permission. No third-party-specific definition of spam: the Catalog's neutral definition applies to everyone the same way. The third party must give a statement of reasons where the DSA applies and must implement appeal reversals. Fabrication: key revoked and tainted points voided. Prohibited uses in §1.8 apply.

### C. Physical-world acts
Only verified, objectively documented acts with signed evidence. Positives need the person's knowledge in advance (for example a poster or QR with a Catalog link) and, where the table says so, their consent. Negative physical-misconduct events always need a jury and are **never** based on criminal records or police or court data (art. 10). No tracking, location or biometric data to score. Photos and evidence are minimised and deleted with the case (rule 6). Conduct that may be a crime goes to the authorities, not into points as a record.

### D. Councils and public services
Only via a convenio or public contract, plus ENS (RD 311/2022) before live data. Jury decisions are never binding administrative acts; the council adopts its own reasoned act if it wants legal effects (and must respect art. 41 Ley 40/2015 on automated administrative action). Public aid, benefits and services remain exclusively with the council. Ethos is not an eligibility or priority criterion. There is always an equivalent route for people without an Ethos account. Council debts and sanctions are not scored. Completing a public procedure or using a public service never adds points.

## 6. Governance
Catalog or formula changes: legal and product review, DPIA update, public changelog, at least 30 days' notice, no retroactive effect except fraud voiding. Annual bias audit of outcomes (including language, region and age proxies, and minors).
