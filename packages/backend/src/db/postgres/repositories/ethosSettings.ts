import { staffAuditEvents } from '../schema/console';
import { ethosSettings } from '../schema/ethos';
import type { PgHandle, PgTransactionHandle } from '../withTenant';

/**
 * The Ethos switches and legal-gate records. One row, and NO row means
 * everything is off: the default is here, in code, so nothing has to be seeded for
 * a deployment to be dark. What may be written is decided by
 * `modules/ethos/gates.ts`; the database refuses an active ledger, or an open
 * EU/EEA, with a missing gate whatever wrote it.
 */

export interface EthosSettings {
  readonly ledgerEnabled: boolean;
  readonly active: boolean;
  /** Whether people in the EU/EEA, or of unresolved residency, are processed. */
  readonly euEeaEnabled: boolean;
  readonly nextCatalogEffectiveFrom: Date | null;
  readonly catalogReviewedVersion: number | null;
  readonly legalDocsPublishedVersion: string | null;
  readonly art27RepresentativeAppointedAt: Date | null;
  readonly dpiaClosedAt: Date | null;
  readonly identitySourceApplicationId: string | null;
}

export const SETTINGS_OFF: EthosSettings = Object.freeze({
  ledgerEnabled: false,
  active: false,
  euEeaEnabled: false,
  nextCatalogEffectiveFrom: null,
  catalogReviewedVersion: null,
  legalDocsPublishedVersion: null,
  art27RepresentativeAppointedAt: null,
  dpiaClosedAt: null,
  identitySourceApplicationId: null,
});

/**
 * The singleton's key is still the value it was written with: it is renamed by the
 * release after this one, once no image that reads it by that value is serving.
 * Reads and updates here name no key, so both spellings work.
 */
const ID = 'reputation';

export async function readEthosSettings(db: PgHandle): Promise<EthosSettings> {
  // One row, whatever its key: `ethos_settings_singleton_check` allows no other.
  const [row] = await db.select().from(ethosSettings).limit(1);
  if (!row) return SETTINGS_OFF;
  return {
    ledgerEnabled: row.ledgerEnabled,
    active: row.active,
    euEeaEnabled: row.euEeaEnabled,
    nextCatalogEffectiveFrom: row.nextCatalogEffectiveFrom,
    catalogReviewedVersion: row.catalogReviewedVersion,
    legalDocsPublishedVersion: row.legalDocsPublishedVersion,
    art27RepresentativeAppointedAt: row.art27RepresentativeAppointedAt,
    dpiaClosedAt: row.dpiaClosedAt,
    identitySourceApplicationId: row.identitySourceApplicationId,
  };
}

export async function writeEthosSettings(
  db: PgHandle,
  settings: EthosSettings & { readonly updatedBy: string },
): Promise<void> {
  const set = { ...settings, updatedAt: new Date() };
  const updated = await db.update(ethosSettings).set(set).returning({ id: ethosSettings.id });
  if (updated.length > 0) return;
  await db
    .insert(ethosSettings)
    .values({ id: ID, ...settings })
    .onConflictDoUpdate({ target: ethosSettings.id, set });
}

/** The audit row of a privileged Ethos change, in the SAME transaction as the change. */
export async function insertEthosStaffAudit(
  tx: PgTransactionHandle,
  entry: {
    readonly staffAuditId: string;
    readonly action:
      | 'staff.ethos.settings.changed'
      | 'staff.ethos.terms.recorded'
      | 'staff.ethos.fraud.recorded';
    readonly actorOxyUserId: string;
    readonly roles: string[];
    readonly applicationId: string | null;
    readonly occurredAt: Date;
  },
): Promise<void> {
  await tx.insert(staffAuditEvents).values(entry);
}
