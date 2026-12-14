# Activating Ethos

Two separate acts, both writes to the one [settings record](gates.md), neither needing a
deploy:

1. [Turn scoring on outside the EU/EEA](#a-turn-scoring-on-outside-the-eueea).
2. Later, [enable the EU/EEA](#b-later-enable-the-eueea).

Nothing in this repository writes the production record. A named person does.

## The region gate

While `euEeaEnabled` is `false` (the default), a person is processed **only** if Oxy's
identity service reported them as living outside the EEA. Anybody else, including
everybody it has said nothing about, is treated as inside it.

| Question | Answer |
| --- | --- |
| Which countries are inside | EU 27, Iceland, Liechtenstein, Norway. |
| United Kingdom and Switzerland | **Outside.** The [legal texts](../legal/) gate nothing on them; the privacy notice names the UK only for international transfers. This gate covers no UK GDPR or Swiss FADP duty: Legal decides those separately. |
| Where the region comes from | The `outsideEea` bit of an [identity signal](integration.md#identity-signals-oxy), accepted from the one designated application. No other request carries a region, and this service holds no country: no report, binding or profile has one. |
| Who classifies a country | Oxy's identity service, which sends the bit. It must apply the first two rows. |
| Where it is enforced | `packages/backend/src/modules/ethos/region.ts`, called by the services, by the one function that appends a ledger row, by the jobs and by the cutover import. |
| When a change applies | From its commit, on every task. Neither the switch nor a residency is cached. |

### What a person inside a closed region gets

- **Refused**, `403` with `details.reason: "region_not_eligible"`: awards and restorations
  that name them (as subject, actor or `user` target), balance reads, everything under
  `/v1/me/ethos`, bindings, consent grants, vouches that name them, and a signal that
  does not say where they live. A third party without that person's consent is answered
  `consent_required` first, so a read reveals nobody's region to it.
- **Skipped**, while the rest of the work goes on: juror rewards, vouch cascades and their
  restorations, the effect an earlier revision left, the collusion check, source weights
  and fraud reversals.
- **Not stored**: nothing new is written about them. A signal saying they are inside only
  switches an existing record off and removes their account links.
- **Still works**: withdrawing a consent, and account erasure.
- **Unaffected**: moderation itself. Cases, juries and decisions are not Ethos.

A person who **moves** into the EEA keeps the rows already written, unread and unused, and
they count again if the person moves out or the EU/EEA is enabled. Nothing deletes them
except account erasure.

## How to write the record

Prefer the first: it validates and it writes an audit row.

**Staff API** (Oxy session of a person holding `trust_safety.security`):

    curl -X POST https://api.crowdsource.oxy.so/v1/trust-safety/ethos/settings \
      -H "Authorization: Bearer $OXY_SESSION_TOKEN" \
      -H 'Content-Type: application/json' \
      -d '<the JSON of the step>'

`GET` on the same path shows the record.

**Script**, inside the backend image with its `DATABASE_URL` (same validation and audit):

    bun dist/scripts/ethos-settings.js show

**SQL**, PostgreSQL, only if neither is possible. The database still refuses a switch with
a missing gate, but **no audit row is written** and the 30-day catalog notice is not
checked. Record who ran it and why.

## a. Turn scoring on outside the EU/EEA

### Before

- The release holding migration `0028_reputation_eu_eea_gate` is deployed.
- Legal approved the catalog (`catalogReviewedVersion`) and the legal texts are published
  (`legalDocsPublishedVersion`). The Art. 27 representative and the DPIA are **not**
  needed for this step: they gate the EU/EEA alone.
- You have the CrowdSource application id of Oxy's identity service.
- That service sends identity signals. **Until it does, nobody is scored**: everybody is
  unresolved, so everybody is treated as inside the EEA.
- If the [cutover](../runbooks/ethos-cutover.md) is to run, read its region note first.

### Step 1: name the identity source

    {"identitySourceApplicationId": "<app_…>"}

    bun dist/scripts/ethos-settings.js set --by=<oxy user id> --target-database=<db> \
      --identity-source=<app_…>

### Step 2: have Oxy send the signals

For every person outside the EEA, one `PUT` with all three fields:

    PUT /v1/ethos/subjects/{userId}/identity-signals
    {"outsideEea": true, "underFourteen": false, "linkedUserIds": []}

Signals are accepted before the ledger is on. Send them all in one signal: while the
EU/EEA is closed, a signal that leaves residency unknown is refused.

### Step 3: turn it on

    {"catalogReviewedVersion": 6, "legalDocsPublishedVersion": "1.0",
     "ledgerEnabled": true, "active": true, "euEeaEnabled": false}

    bun dist/scripts/ethos-settings.js set --by=<oxy user id> --target-database=<db> \
      --catalog-reviewed-version=6 --legal-docs-version=1.0 --ledger=on --active=on --eu-eea=off

Use the versions Legal actually approved and published. This leaves catalog **v4** pricing,
whose actions only Oxy's own services may report. The generic catalog is scheduled
separately (`nextCatalogEffectiveFrom`, at least 30 days after its announcement,
[catalog](catalog.md)).

SQL for steps 1 and 3 together. The row's `id` is still `'reputation'`, its value from
before the Ethos rename; the next release renames it.

```sql
INSERT INTO ethos_settings
  (id, ledger_enabled, active, eu_eea_enabled, catalog_reviewed_version,
   legal_docs_published_version, identity_source_application_id, updated_by)
VALUES
  ('reputation', true, true, false, 6, '1.0', '<app_…>', '<your oxy user id>')
ON CONFLICT (id) DO UPDATE SET
  ledger_enabled = true,
  active = true,
  eu_eea_enabled = false,
  catalog_reviewed_version = 6,
  legal_docs_published_version = '1.0',
  identity_source_application_id = EXCLUDED.identity_source_application_id,
  updated_by = EXCLUDED.updated_by,
  updated_at = now();
```

### Check

- `GET` the record: `active: true`, `euEeaEnabled: false`.
- A balance read for a person Oxy has not reported answers `403` `region_not_eligible`.
- A balance read for a person reported outside the EEA answers `200`.

### Turning it off

`{"active": false}` hides every score; `{"active": false, "ledgerEnabled": false}` also
stops writes. Both answer `503`, so outboxes keep their events.

    bun dist/scripts/ethos-settings.js set --by=<oxy user id> --target-database=<db> \
      --active=off --ledger=off

## b. Later: enable the EU/EEA

### Before

- The GDPR Art. 27 representative is appointed and named on the legal pages.
- The DPIA is closed.
- Oxy can re-send identity signals for every person inside the EEA. While the region was
  closed nothing about them was stored, **including who is under 14 and which accounts are
  linked**. The order below keeps anybody from being scored before those are known.

### Step 1: stop the ledger

    {"active": false, "ledgerEnabled": false}

    bun dist/scripts/ethos-settings.js set --by=<oxy user id> --target-database=<db> \
      --active=off --ledger=off

Writes answer `503`; outboxes keep their events.

### Step 2: record the gates and open the region

    {"art27RepresentativeAppointedAt": "<ISO date>", "dpiaClosedAt": "<ISO date>",
     "euEeaEnabled": true}

    bun dist/scripts/ethos-settings.js set --by=<oxy user id> --target-database=<db> \
      --art27-appointed-at=<date> --dpia-closed-at=<date> --eu-eea=on

```sql
UPDATE ethos_settings SET
  art27_representative_appointed_at = '<ISO date>',
  dpia_closed_at = '<ISO date>',
  eu_eea_enabled = true,
  updated_by = '<your oxy user id>',
  updated_at = now()
WHERE id = 'reputation';
```

### Step 3: backfill the signals

Oxy re-sends, for every person inside the EEA, `underFourteen` and `linkedUserIds` (with
`outsideEea: false`).

### Step 4: turn the ledger back on

    {"ledgerEnabled": true, "active": true}

    bun dist/scripts/ethos-settings.js set --by=<oxy user id> --target-database=<db> \
      --ledger=on --active=on

### After

- Record each earlier fraud finding again
  (`POST /v1/trust-safety/applications/{applicationId}/ethos-fraud`): a gain of a
  person who was inside a closed region was left standing.
- Nothing refused while the region was closed comes back. Applications dropped those
  events, and skipped juror rewards and cascades are not replayed.

### Closing it again

`{"euEeaEnabled": false}` (script: `set ... --eu-eea=off`) applies from the next request. What was written about people in
the EEA stays stored and is no longer read or used.
