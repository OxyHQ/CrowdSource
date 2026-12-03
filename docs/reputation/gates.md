# Switches and legal gates

One row, `reputation_settings`, in the database. **No row means everything is off.** There
are no environment variables for any of this.

| Field | Meaning |
| --- | --- |
| `ledgerEnabled` | Writes are accepted. |
| `active` | Scores are shown: a person's pages and every service read. |
| `nextCatalogEffectiveFrom` | The day catalog v6 takes effect. |
| `catalogReviewedVersion` | The newest catalog Legal approved. v6 cannot be scheduled until this records 6. |
| `legalDocsPublishedVersion` | Published terms, privacy, API terms with DPA, integrator docs. |
| `art27RepresentativeAppointedAt` | GDPR Art. 27 representative appointed. |
| `dpiaClosedAt` | Data protection impact assessment closed. |
| `identitySourceApplicationId` | The one application whose [identity signals](integration.md#identity-signals-oxy) are accepted. |

## Refusals

- `active` needs `ledgerEnabled` and **all four** gates. The service refuses it and so does
  a database `CHECK`.
- `nextCatalogEffectiveFrom` must be at least 30 days after v6's announcement and needs
  `catalogReviewedVersion` of 6.
- While the Art. 27 representative or the DPIA is unrecorded, nobody not known to live
  outside the EEA is scored, whatever the row says. Residency is unknown for everyone
  today, so it means everyone.

## Recording them

Trust & Safety (`security` role), audited:
`GET` and `POST /v1/trust-safety/reputation/settings`. Or, with database access:

    bun dist/scripts/reputation-settings.js show
    bun dist/scripts/reputation-settings.js set --by=<oxy user id> --target-database=<db> \
      --ledger=on --catalog-reviewed-version=6 --legal-docs-version=1.0 \
      --art27-appointed-at=<date> --dpia-closed-at=<date> --active=on

`--identity-source=<application id>` names the identity source.
