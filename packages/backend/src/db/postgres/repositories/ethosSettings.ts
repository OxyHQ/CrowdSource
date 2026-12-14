import { eq } from 'drizzle-orm';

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

const ID = 'ethos';

type SettingsRow = typeof ethosSettings.$inferSelect;

function settingsOf(row: SettingsRow): EthosSettings {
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

export async function readEthosSettings(db: PgHandle): Promise<EthosSettings> {
  const [row] = await db.select().from(ethosSettings).where(eq(ethosSettings.id, ID)).limit(1);
  return row ? settingsOf(row) : SETTINGS_OFF;
}

/**
 * The settings with the moment the row last changed, in ONE read. `updatedAt` is null
 * when there is no row: nothing has ever been recorded, and every switch is off.
 */
export async function readEthosSettingsStamped(
  db: PgHandle,
): Promise<{ readonly settings: EthosSettings; readonly updatedAt: Date | null }> {
  const [row] = await db.select().from(ethosSettings).where(eq(ethosSettings.id, ID)).limit(1);
  return row
    ? { settings: settingsOf(row), updatedAt: row.updatedAt }
    : { settings: SETTINGS_OFF, updatedAt: null };
}

export async function writeEthosSettings(
  db: PgHandle,
  settings: EthosSettings & { readonly updatedBy: string },
): Promise<void> {
  await db
    .insert(ethosSettings)
    .values({ id: ID, ...settings })
    .onConflictDoUpdate({
      target: ethosSettings.id,
      set: { ...settings, updatedAt: new Date() },
    });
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
