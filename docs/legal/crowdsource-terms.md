# CrowdSource Terms of Use — User & Juror Terms / Términos de uso de CrowdSource — Usuarios y jurados

**Version 1.0** — 3 December 2026 (Europe/Madrid). Last updated: 17 December 2026 (Europe/Madrid). Effective on the date published by Oxy Platforms, Inc. on its legal pages. Replaces draft v0.1.

Provider / Proveedor: **Oxy Platforms, Inc.**, a Delaware corporation, 2810 N Church St, STE 91894, Wilmington, DE 19802, USA, legal@oxy.so ("Oxy", "we"). Oxy's single point of contact for users and authorities under the Digital Services Act is legal@oxy.so. An EU representative under GDPR Article 27 will be named on the same legal pages when appointed.

---
## PART A — ENGLISH

### 1. What CrowdSource is
CrowdSource is a community review and Ethos service operated by Oxy. Apps, websites and other services ("Connected Services") may send signed events about generic actions listed in a **public, fixed, versioned Points Catalog**. Ethos is computed and stored **only in the CrowdSource backend**. Connected Services never add, subtract or store Oxy Ethos points themselves; they only report the type of action and supporting evidence.

### 2. Eligibility
You must be 18 or over, with age verified by Oxy, to act as a juror. Users aged 14–17 may hold an account where the law of their country allows. Under 14, an account requires parental or guardian consent (in Spain: LOPDGDD art. 7). Minors never act as jurors. **No deduction is applied to a person under 14.**

### 3. One-time consent to cross-site Ethos
When you sign in with your Oxy/CrowdSource account on a Connected Service, we show a clear screen naming that service and stating that **conduct there is reviewed under these same rules and may add or subtract points**. Signing in after seeing that screen is your consent for that service. This is **not** an admission of any conduct. You may withdraw consent per service at any time in your account (effect: future events from that service stop being scored; past decisions remain, subject to appeal). If you do not sign in with an Oxy/CrowdSource account on a third-party site, **no Oxy Ethos is created or changed**; the site may only act on its own account (for example, hide a comment).

### 4. The Points Catalog and the formula
Points change only through Catalog events (each with an ID, base value, rule text, version and effective date, published by Oxy). There are no bespoke values per customer.

**Base levels** are only 0.01, 1, 10 or 50, with a plus or minus sign from the type of action.

**Points** for an event = base × source weight × daily decay × per-source decay. The final result, after those factors, is **capped at ±50**. Ethos never reaches a level that blocks an essential service.

**Source weight** is a factor between ×0.5 and ×1.5 for each tenant, app or service and context. It comes from a **fixed, public, versioned formula**. It is not set or adjusted by machine learning or any other AI system. It is **never increased because a service pays Oxy or because it is an Oxy app**. A new source starts at ×0.5 and is recalculated periodically with smoothing. Reliability (how often its events hold up under jury review or appeal) counts more than size. If fabrication is found, the weight falls immediately and the tainted points are voided.

**Daily decay** applies only to repeatable positive actions (such as publishing, sharing, attending or reporting). The first event of that type for that person on that day counts in full; the n-th is multiplied by 0.5^(n−1). **Penalties are not reduced by daily decay.** **Per-source decay** reduces further positives from the same source in a 30-day window; positives from an independent source start at full value. Tenants of the same operator count as one source.

**Catalog or formula changes** are announced at least 30 days in advance, are **not retroactive**, and previous versions are archived. The only exception to non-retroactivity is **voiding of points that arose from fabricated or fraudulent events**. Every change is recorded in an **append-only (immutable) points ledger** you can see, including date, event, catalog rule and version (`ruleId`, `rulesVersion`), source event ID, decision ID, source weight and its version, daily and per-source decay, and the effect and reason. The ledger does not store case content.

### 5. Ethos is not a legal status
Ethos is an internal trust signal. It is not a credit score, criminal record, identity proof, or a judgement of your worth. We do not process personal data relating to criminal convictions and offences (GDPR art. 10). Points are computed by the fixed formula from Catalog rules, without profiling by machine learning.

### 6. Reports, juries and decisions
- **Every deduction requires a jury**: 5 randomly selected jurors with no relationship to the parties; a finding needs **3 of 5**. Jurors do not know each other's identities. Votes may be staggered. A ledger entry that subtracts points must carry a `decisionId`.
- Jurors see only the pseudonymised minimum data declared for that case type (the reported content and context) — not the person's name, bio or photo.
- Jurors are not our employees, receive no wage, and must recuse themselves if they have a conflict (including a known relationship or prior involvement).
- Physical-world misconduct and non-payment or breach of an agreement (including a Homiio lease) can subtract points **only after jury confirmation**. A non-payment claim must be a debt that is certain, due, payable and not disputed, with prior notice to the debtor; the deduction is reversed on payment.
- Case data (content shown to jurors and jury votes) is kept and then deleted as set out in section 9 and the Privacy Notice. The ledger entry (event, rule, effect, IDs — no case content) is kept for as long as your account exists plus 12 months, then anonymised.
- Self-declared events score 0. Only signed events from a Connected Service, with evidence, can score.

### 7. Anti-collusion
To limit fake agreements and fake attestations:
- **Each pair of people** may generate scoring events for formalised, fulfilled or clean-performance **agreements**, and for **in-person attestations between counterparts**, at most **once per published Catalog period** (by default, a rolling 12 months).
- Agreement events (formalised, fulfilled, clean performance) require **third-party-signed proof** that the deal occurred, such as a payment confirmation or a delivery confirmation. Only the fact that it occurred is stored. Amounts and other financial detail are not stored unless strictly necessary for a jury or a reversal, and are then deleted with the case at 30 days.
- **Reciprocal rings** (groups of accounts that score one another) **score 0**.
- **Organising an event** scores only if **verified people who are independent of the organiser** attend. Accounts related to the organiser do not count.
- New or restricted accounts are damped as the Catalog provides. Graph and Sybil checks may zero collusive events.

### 8. Statement of reasons (DSA)
When content or an account is restricted, or a report is denied, because of a decision involving CrowdSource, the affected user and the reporter receive a **statement of reasons**: what was decided, the facts and circumstances, the legal or contractual ground, whether automated means were used (none decide a deduction), and how to appeal (Regulation (EU) 2022/2065, arts. 17 and 20 where they apply to hosting or online platform providers).

### 9. Appeals
You can contest any point change for at least **six months** from the decision. A new jury of 5 (excluding prior jurors) re-decides; 3 of 5 are needed. A successful appeal reverses the points and any downstream effect. **Appealing never subtracts points.** You may also contact legal@oxy.so, file a complaint with a data protection authority (the AEPD in Spain, or your authority), use an out-of-court dispute body where applicable (DSA art. 21), or go to the courts. These rights do not depend on using the jury appeal.

Content removed or restricted by a moderation decision is kept, hidden from other users, for 7 months after we notify you of the decision, and for longer while an appeal or out-of-court dispute is pending, so it can be restored if the decision is reversed. After that it is permanently deleted.

### 10. Juror pledge (binding when you accept a case)
I declare that: (1) I am 18 or over and my age was verified; (2) I will decide honestly, only on the information shown, and apply the Catalog rule without regard to who the person is; (3) I will not discriminate on any protected ground (race, sex, origin, religion, belief, disability, age, sexual orientation or gender identity, health, language, socio-economic status, or any other personal or social condition — Ley 15/2022); (4) **I will keep confidential** all case information and will not copy, screenshot, share, search for or try to identify anyone; (5) I will report any conflict of interest and recuse myself; (6) I will not accept any payment or advantage from anyone for how I vote; (7) I understand that a breach may result in removal, loss of juror status, Ethos consequences under the Catalog, and liability under applicable law.

### 11. Acceptable conduct
No abuse, collusion, vote-selling, fake reports, fabricated evidence, or other attempts to game Ethos. Clear bad-faith reports and fabricated events are themselves Catalog events after jury confirmation, where a deduction is involved. A good-faith report that is not upheld does not subtract points from the reporter (DSA art. 23: only clear bad faith; mere repetition or an honest mistake does not deduct). **Being reported, by itself, never subtracts points.**

### 12. How Ethos may and may not be used
**Third parties may not** use Oxy Ethos to make decisions about credit, employment, insurance, **access to housing**, immigration or policing.

**Oxy's own services** (for example Homiio rentals or FairCoin aid) may take Ethos into account **only** where human or jury review is available and you have a right to contest the outcome (GDPR art. 22). No decision with legal or similarly significant effects is based solely on automated processing. Public authorities remain solely responsible for public aid, benefits and administrative acts; jury findings are not administrative acts.

A Connected Service may **read** a user's Ethos only with that user's permission, for the stated purpose. There is no anonymous public look-up. Ethos is not sold.

### 13. Gold check on Mention (disclosure)
The Mention verified badge colour reflects Ethos and grows stronger as Ethos grows. **Gold means the account holds an active Mention Plus subscription** (and, where the product rules so provide, a maximum Ethos score); it is a **paid feature**. It is **not proof of identity**. On tap, the badge states "Mention Plus subscriber" and, separately, the Ethos level. Paying for Plus, or any other payment, does not change points or an app's source weight. Identity verification, if ever offered, will be labelled separately.

### 14. Data protection
See the CrowdSource Privacy Notice. Ethos is shared with a third party only with your permission, per service.

### 15. Liability, changes, law
The service is provided "as is" to the extent allowed by law. Nothing in these Terms limits liability that cannot be limited, or consumer rights under mandatory law. Changes to these Terms: at least 30 days' notice. Governing law: the laws of the State of Delaware, USA, without regard to conflict-of-law rules; courts located in Delaware have exclusive jurisdiction, unless the law gives you the right to bring a claim elsewhere. If you are a consumer, this does not take away the mandatory consumer-protection rules of the country where you live, or your right to bring a claim in the courts of that country. Contact: legal@oxy.so.

---
## PARTE B — ESPAÑOL

### 1. Qué es CrowdSource
Servicio de revisión comunitaria y reputación operado por Oxy. Apps, sitios y otros servicios («Servicios conectados») pueden enviar eventos firmados sobre acciones genéricas de un **Catálogo de puntos público, fijo y versionado**. La reputación se calcula y se guarda **solo en el backend de CrowdSource**. Ningún Servicio conectado suma, resta ni almacena puntos de reputación de Oxy; solo informa el tipo de acción y la evidencia.

### 2. Requisitos
Para ser jurado: 18 años o más, con edad verificada por Oxy. Los usuarios de 14 a 17 años pueden tener cuenta si lo permite la ley de su país. Los menores de 14 años necesitan consentimiento de padres o tutores (en España: LOPDGDD art. 7). Los menores nunca son jurados. **A una persona menor de 14 años no se le aplica ninguna resta.**

### 3. Consentimiento único a la reputación entre sitios
Al iniciar sesión con tu cuenta Oxy/CrowdSource en un Servicio conectado verás una pantalla que lo nombra e indica que **tu conducta allí se revisa con las mismas reglas y puede sumar o restar puntos**. Iniciar sesión tras verla es tu consentimiento para ese servicio. **No es admitir ninguna conducta.** Puedes retirarlo por servicio en tu cuenta (se dejan de puntuar hechos futuros; las decisiones pasadas se mantienen, salvo apelación). Si no inicias sesión con cuenta Oxy, **no se crea ni se modifica reputación de Oxy**; el sitio solo puede actuar sobre su propia cuenta (por ejemplo, ocultar un comentario).

### 4. Catálogo de puntos y fórmula
Solo cambian puntos los hechos del Catálogo (identificador, valor base, texto, versión y fecha, publicados por Oxy). No hay valores a medida por cliente.

**Niveles base:** solo 0,01, 1, 10 o 50, con signo + o − según el tipo de acción.

**Puntos** de un hecho = base × peso de la fuente × caída diaria × caída por fuente. El resultado final, ya con esos factores, **no pasa de ±50**. La reputación nunca llega a bloquear un servicio esencial.

**Peso de la fuente:** entre ×0,5 y ×1,5, por inquilino, app o servicio y contexto. Sale de una **fórmula fija, pública y versionada**. No la fija ni la ajusta el aprendizaje automático ni ningún otro sistema de IA. **Nunca se incrementa porque un servicio pague a Oxy o porque sea una app de Oxy.** Una fuente nueva empieza en ×0,5 y se recalcula periódicamente, con suavizado. Cuenta más la fiabilidad (qué parte de sus eventos aguanta un jurado o una apelación) que el tamaño. Si hay fabricación, el peso cae de inmediato y esos puntos se anulan.

**Caída diaria:** solo en positivos repetibles (publicar, compartir, asistir, reportar). El primero del día, para esa persona y ese tipo de acción, cuenta entero; el n-ésimo se multiplica por 0,5^(n−1). **Las penas no se reducen por la caída diaria.** **Caída por fuente:** en una ventana de 30 días, los positivos posteriores de la misma fuente pierden valor; en una fuente independiente vuelven a contar entero. Los inquilinos del mismo operador son una sola fuente.

**Los cambios de catálogo o de fórmula** se anuncian con al menos 30 días, **no son retroactivos** y las versiones anteriores se archivan. La única excepción a la no retroactividad es la **anulación de puntos nacidos de hechos fabricados o fraudulentos**. Cada cambio queda en un **libro de puntos de solo añadido (inmutable)** visible para ti: fecha, hecho, regla y versión (`ruleId`, `rulesVersion`), identificador del evento de origen, identificador de decisión, peso de la fuente y su versión, caídas, efecto y motivo. El libro no guarda el contenido del caso.

### 5. La reputación no es un estatus legal
Es una señal interna de confianza; no es solvencia, antecedentes penales ni prueba de identidad. No tratamos datos de condenas ni infracciones penales (RGPD art. 10). Los puntos se calculan con la fórmula fija a partir de las reglas del Catálogo, sin perfilado mediante aprendizaje automático.

### 6. Reportes, jurados y decisiones
- **Toda resta exige un jurado:** 5 personas al azar, sin relación con las partes; se necesitan **3 de 5**. No conocen la identidad de los demás. Los votos pueden ser escalonados. Un asiento que reste puntos debe llevar un `decisionId`.
- Ven solo los datos mínimos seudonimizados previstos para ese tipo de caso, sin nombre, biografía ni foto.
- Los jurados no son empleados ni cobran salario; deben abstenerse si hay conflicto de interés.
- La mala conducta presencial y el incumplimiento o impago de un acuerdo (incluido un alquiler de Homiio) **solo restan puntos tras confirmación del jurado**. El impago debe ser una deuda cierta, vencida, exigible y no discutida, con aviso previo al deudor; la resta se revierte al pagar.
- Los datos del caso (contenido mostrado al jurado y votos) se conservan y después se eliminan según lo previsto en la sección 9 y en el Aviso de privacidad. Se conserva el asiento del libro (hecho, regla, efecto, identificadores; sin contenido) mientras exista la cuenta y 12 meses más, y después se anonimiza.
- La autodeclaración vale 0. Solo puntúan eventos firmados de un Servicio conectado, con evidencia.

### 7. Anticoliusión
Para limitar acuerdos y atestaciones falsos:
- **Cada pareja de personas** solo puede generar hechos de puntuación por **acuerdos** formalizados, cumplidos o de cumplimiento limpio, y por **interacciones presenciales atestadas entre contrapartes**, **una vez por el periodo publicado en el Catálogo** (por defecto, 12 meses móviles).
- Los hechos de acuerdo (formalizado, cumplido, cumplimiento limpio) exigen **prueba firmada por un tercero** de que el trato existió, como la confirmación de un pago o de una entrega. Solo se guarda el hecho de que ocurrió. No se guarda el importe ni otros datos financieros salvo que sean estrictamente necesarios para un jurado o una reversión, y entonces se borran con el caso a los 30 días.
- Los **anillos recíprocos** (grupos de cuentas que se puntúan entre sí) **valen 0**.
- **Organizar un acto** solo suma si asisten **personas verificadas e independientes de quien lo organiza**. Las cuentas relacionadas con el organizador no cuentan.
- Las cuentas nuevas o restringidas se amortiguan como indique el Catálogo. Los controles de grafo y de sybil pueden anular hechos colusorios.

### 8. Motivación (DSA)
Si se restringe contenido o una cuenta, o se deniega un reporte, por una decisión de CrowdSource, el afectado y el denunciante reciben una **exposición de motivos**: qué se decidió, hechos, fundamento legal o contractual, que ninguna resta se decide solo de forma automática, y cómo recurrir (Reglamento (UE) 2022/2065, arts. 17 y 20 cuando procedan).

### 9. Apelaciones
Puedes impugnar cualquier cambio de puntos durante al menos **seis meses** desde la decisión. Un nuevo jurado de 5 (sin los anteriores) decide por 3 de 5. Si prospera, se revierten puntos y efectos. **Apelar nunca resta puntos.** Además puedes escribir a legal@oxy.so, reclamar ante la AEPD o tu autoridad, acudir a un órgano de resolución extrajudicial (DSA art. 21) o a los tribunales.

El contenido retirado o restringido por una decisión de moderación se conserva, oculto para otros usuarios, durante 7 meses desde que te notificamos la decisión, y durante más tiempo mientras haya una apelación o una disputa extrajudicial pendiente, para poder restituirlo si se revoca la decisión. Pasado ese plazo se elimina de forma permanente.

### 10. Compromiso del jurado
Declaro que: (1) soy mayor de 18 años y mi edad fue verificada; (2) decidiré con honestidad, solo con la información mostrada, aplicando la regla sin importar quién sea la persona; (3) no discriminaré por ningún motivo protegido (Ley 15/2022: nacimiento, origen racial o étnico, sexo, religión, convicciones, discapacidad, edad, orientación o identidad sexual, enfermedad, lengua, situación socioeconómica o cualquier otra condición personal o social); (4) **guardaré confidencialidad** y no copiaré, capturaré, compartiré, buscaré ni intentaré identificar a nadie; (5) declararé conflictos de interés y me abstendré; (6) no aceptaré pagos ni ventajas por mi voto; (7) entiendo que el incumplimiento puede conllevar expulsión, pérdida de la condición de jurado, consecuencias según el Catálogo y responsabilidad legal.

### 11. Conducta
Prohibidos el abuso, la colusión, la compraventa de votos, los reportes falsos, la evidencia fabricada y cualquier otro intento de falsear la reputación. Los reportes de mala fe clara y los hechos fabricados son hechos del Catálogo, y si conllevan resta, tras confirmación del jurado. Un reporte de buena fe que no se estima no resta puntos a quien lo hizo (DSA art. 23: solo mala fe clara; un error honesto o la reiteración sola no restan). **Ser reportado, por sí solo, nunca resta puntos.**

### 12. Usos permitidos y prohibidos
**Un tercero no puede** usar la reputación de Oxy para decidir sobre crédito, empleo, seguros, **acceso a vivienda**, inmigración o policía.

**Los propios servicios de Oxy** (por ejemplo alquileres de Homiio o ayudas en FairCoin) solo pueden tener en cuenta la reputación **si** hay revisión humana o del jurado y derecho a impugnar el resultado (RGPD art. 22). Ninguna decisión con efectos jurídicos o de impacto similar se basa solo en un tratamiento automatizado. Las autoridades públicas siguen siendo las únicas responsables de ayudas, prestaciones y actos administrativos; las conclusiones del jurado no son actos administrativos.

Un Servicio conectado solo **lee** la reputación de un usuario con su permiso, para la finalidad indicada. No hay consulta pública anónima. La reputación no se vende.

### 13. Check dorado de Mention (transparencia)
El color del check de Mention refleja la reputación y se refuerza al crecer. **El dorado significa que la cuenta tiene una suscripción activa de Mention Plus** (y, si lo prevén las reglas del producto, la puntuación máxima); es una **función de pago**. **No es prueba de identidad.** Al tocarlo se muestra «Suscriptor de Mention Plus» y, aparte, el nivel de reputación. Pagar Plus, u otro pago, no cambia los puntos ni el peso de una app.

### 14–15. Datos, responsabilidad y ley aplicable
Ver el Aviso de privacidad de CrowdSource. La reputación solo se comparte con terceros con tu permiso. El servicio se ofrece «tal cual» en la medida que permita la ley; nada limita la responsabilidad que no se puede limitar ni los derechos de las personas consumidoras. Cambios de estos Términos: aviso de al menos 30 días. Ley aplicable: leyes del Estado de Delaware (EE. UU.), sin sus normas de conflicto; tribunales de Delaware, salvo que la ley te permita reclamar en otro lugar. Si eres consumidor, conservas las normas imperativas del país donde vives y el derecho a litigar en sus tribunales. Contacto: legal@oxy.so.
