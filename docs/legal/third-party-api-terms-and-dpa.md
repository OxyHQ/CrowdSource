# CrowdSource API Terms and Data Processing Agreement (Template) / Términos de API y Encargo de tratamiento (plantilla)

**Version 1.0** — 3 December 2026 (Europe/Madrid). Last updated: 17 December 2026 (Europe/Madrid). Effective when signed. No API key is issued until this agreement is signed (electronic signature is sufficient) and the Customer's identity and contact details are verified.

Between **Oxy Platforms, Inc.**, a Delaware corporation, 2810 N Church St, STE 91894, Wilmington, DE 19802, USA, legal@oxy.so ("Oxy") and [THIRD PARTY LEGAL NAME, COMPANY ID, ADDRESS] ("Customer").

## PART 1 — API TERMS

1. **Service.** Access to the CrowdSource SDK/API (`@crowdsource.you/core` or any successor Oxy publishes) to submit signed events and cases, with the evidence jurors will see, and to receive decisions via a signed webhook. **Ethos lives only in the CrowdSource backend.** Customer cannot add or subtract points and cannot set point values; Customer only submits the generic action type listed in the public Catalog and the supporting evidence. Self-declared events score 0.

2. **Account and key.** The key is confidential, issued per environment, and revocable at any time. Customer is responsible for its use and must verify webhook signatures. Tenants of the same operator are treated as one source for weighting.

3. **User relationship and consent.** Customer must integrate the Oxy/CrowdSource sign-in with the standard consent screen, unaltered. Without that sign-in, Customer may submit cases for its own moderation, but **no Oxy Ethos is created or changed** for users who have not signed in, and Customer may only act within its own service. Customer receives a user's Ethos only if that user has given permission to Customer, only for the stated purpose.

4. **Case data (data minimisation).** Customer must send only the minimum needed for the Catalog action and the case type. Customer must not send names, photos, bios, special-category data (GDPR art. 9), data relating to criminal convictions, offences, arrests or police or court records (GDPR art. 10), location or biometric data used for scoring, or personal data of children under 14 without a lawful basis. For agreement events, Customer may send only third-party-signed proof that the deal occurred (for example a payment or delivery confirmation). **Amounts and other financial detail must not be sent** unless Oxy asks for them because they are strictly necessary for a jury or a reversal. Oxy may redact or reject data.

5. **Prohibited use of Ethos.** Customer shall **not** use Oxy Ethos, in whole or in part, to make or inform decisions about **credit, employment, insurance, access to housing, immigration or policing**. Customer shall not resell Ethos, build a shadow profile, or provide anonymous or unauthorised look-ups. Read access is only with the user's permission. These restrictions are material.

6. **Customer use of decisions.** Jury decisions are community findings, not legal determinations, court judgements or administrative acts. Customer remains responsible for its own moderation actions, for giving users a **statement of reasons** where the Digital Services Act applies (Regulation (EU) 2022/2065 art. 17), and for honouring appeal outcomes (reversal within 7 days of the webhook).

7. **Accuracy and fabrication.** Customer is **liable for the truth of the events it submits**. Customer must not invent, falsify or coordinate false events or evidence. If Oxy reasonably finds fabrication or a material breach: (a) the API key is revoked; (b) points arising from the tainted events are **voided** (this is the permitted exception to non-retroactivity of Catalog and formula changes); (c) the source weight may fall immediately; and (d) Oxy may suspend the account and seek any other remedy.

8. **Other prohibited conduct.** Discriminatory targeting; reports or events about protected grounds, opinions, health or private life as such; reverse-identifying jurors; using CrowdSource for political persecution or harassment; circumventing the Catalog, the formula, anti-collusion rules or rate limits; requesting a bespoke point value or a source-weight boost, including in exchange for payment to Oxy.

9. **Catalog and formula.** Public, fixed and versioned. Source weight (×0.5 to ×1.5) comes only from the published formula: no AI, and **no boost for paying Oxy or for being an Oxy app**. Changes to the Catalog or the formula are notified at least 30 days ahead and are not retroactive, except voiding for fraud or fabrication as in clause 7. Anti-collusion rules in the Catalog bind Customer (including: each pair of people counts at most once per published period for agreements and counterpart in-person attestations; agreements require third-party-signed proof; reciprocal rings score 0; organising an event scores only if verified independent people attend).

10. **Fees and service level.** Fees, if any, are set out in an order form or on the pricing page Oxy publishes. If none is agreed, access is at no charge until Oxy gives at least 30 days' notice of fees. Service level: best effort, unless an order form states otherwise. Suspension may be immediate for breach, security risk or a legal order.

11. **Intellectual property.** Each party keeps its own intellectual property. Customer retains rights in its content and grants Oxy the licence needed to show it to jurors and to operate the service.

12. **Warranties and liability.** The service is provided "as is". Oxy's aggregate liability under this agreement is capped at the fees paid by Customer in the 12 months before the claim, except for wilful misconduct, the data-protection indemnity in Part 2, and liability that cannot be excluded. Customer indemnifies Oxy against claims arising from unlawful, fabricated or non-minimised data or events Customer submits, and from Customer's use of Ethos in breach of clause 5.

13. **Term and termination.** 12 months, auto-renewing, terminable on 30 days' notice, and immediately for material breach. On termination, keys are revoked; data is handled under DPA § deletion.

14. **Law and venue.** The laws of the State of Delaware, USA, without regard to conflict-of-law rules. Courts located in Delaware have exclusive jurisdiction, subject to mandatory EU or Spanish law that applies to Customer's data-protection obligations or that cannot be derogated from by contract.

15. **Contact:** legal@oxy.so.

## PART 2 — DATA PROCESSING AGREEMENT (GDPR art. 28)

**Roles.** For Customer's own moderation use of case intake and decisions, **Customer = controller** and **Oxy = processor**. For Ethos, the points ledger, juries, appeals and the user account and consent, **Oxy = independent controller** (see the CrowdSource Privacy Notice). The parties are not joint controllers except as separately agreed in writing.

**Annex I — Details of processing.** Subject-matter: handling of moderation cases submitted by Customer. Duration: for the term of the Agreement plus 30 days, except Moderation Case Data, which is retained as set out in clause (h). Nature and purpose: receive signed events and cases, show the minimum to jurors, return decisions, and — only where the user has signed in with an Oxy account and consented — apply Catalog scoring in Oxy's controller capacity. Data: pseudonymised content snippets, user identifiers, action types, minimised proof flags, decisions. Data subjects: Customer's users and other people whose content is submitted. Special categories and art. 10 data: none intended; Customer must not send them.

**Obligations of Oxy (art. 28(3)).**
(a) Process only on documented instructions (this agreement and the API calls), unless Union or Member State law requires otherwise; inform Customer if an instruction infringes the GDPR or other applicable data-protection law.
(b) Persons authorised to process the data are bound by confidentiality, **including jurors, who accept a confidentiality pledge**.
(c) Implement the security measures in Annex II (GDPR art. 32).
(d) Sub-processors: general written authorisation, with the current list published by Oxy; at least 30 days' notice of changes; the same obligations flow down; Oxy remains liable for sub-processors.
(e) Assist Customer with data-subject requests (arts. 15–22) within 5 business days of receiving a request that concerns Customer's controller processing.
(f) Assist Customer with arts. 32–36 (security, breach, DPIA, prior consultation).
(g) **Notify a personal-data breach** to Customer without undue delay and in any event within **48 hours** of becoming aware of it.
(h) Deletion: Moderation Case Data. Processor shall retain Moderation Case Data for seven (7) months from the date the affected user is notified of the moderation decision and, where an appeal or out-of-court dispute is pending, until thirty (30) days after its final resolution, after which Processor shall delete it, unless Union or Member State law requires further storage. This period prevails over any shorter retention period stated elsewhere in this DPA. At termination, remaining processor data is deleted or returned within 30 days, unless Union or Member State law requires storage. Oxy's independent-controller ledger is retained as described in the Privacy Notice.
(i) Audits: information and audit rights, on 30 days' notice, once a year (and additionally after a breach), via an independent report where reasonably available.

**Transfers.** Oxy is in the United States. Transfers rely on the **Standard Contractual Clauses, Commission Implementing Decision (EU) 2021/914, Module 2 (controller to processor)**, incorporated by reference, with the annexes completed by this DPA, unless and until Oxy is listed under the EU–US Data Privacy Framework (Decision (EU) 2023/1795). Where the Customer is in Spain, the competent supervisory authority is the AEPD; Spanish law governs the SCCs where they permit a choice of Member State law.

**Customer obligations.** Customer warrants that it has a valid legal basis and has informed its users; that it sends only minimised, lawful data; that it accepts Ethos read access only with the user's permission; and that it will not use Ethos for the purposes forbidden in clause 5 of the API Terms.

**Annex II — Security.** Encryption in transit and at rest; role-based access and multi-factor authentication for privileged access; signed webhooks (HMAC or equivalent); append-only change ledger; secure deletion jobs; incident response; at least annual review.

**Annex III — Sub-processors.** The list published by Oxy at the URL indicated when the key is issued, as updated under (d) above.

## PARTE 3 — RESUMEN EN ESPAÑOL

Sin contrato firmado, no hay clave. El Cliente es responsable del tratamiento de sus datos de moderación y Oxy es encargado (art. 28 RGPD); Oxy es responsable independiente de la reputación. El Cliente responde de la veracidad de los eventos que envía: si fabrica hechos, se revoca la clave y se anulan esos puntos. Datos mínimos y seudonimizados, sin datos de condenas ni categorías especiales; en acuerdos, solo prueba firmada por un tercero de que el trato ocurrió, sin guardar el importe salvo necesidad. La reputación solo se lee con permiso del usuario. **Queda prohibido usarla para crédito, empleo, seguros, acceso a vivienda, inmigración o policía.** Aviso de brechas en 48 h, transferencias mediante cláusulas tipo (o el Marco UE-EE. UU. si Oxy figura en la lista). Duración del encargo: la vigencia del Contrato más 30 días, salvo los Datos de casos de moderación, que se conservan según lo dispuesto en la cláusula (h). Datos de casos de moderación: el Encargado los conservará durante siete (7) meses desde la fecha en que se notifique la decisión de moderación al usuario afectado y, cuando haya una apelación o una disputa extrajudicial pendiente, hasta treinta (30) días después de su resolución definitiva, y después los eliminará, salvo que el Derecho de la Unión o de un Estado miembro exija una conservación adicional; este plazo prevalece sobre cualquier plazo de conservación más breve indicado en otra parte de este DPA. El Cliente debe dar motivación (DSA) y revertir tras una apelación estimada. El peso de la fuente sale de la fórmula pública: no hay recargo por pagar a Oxy.
