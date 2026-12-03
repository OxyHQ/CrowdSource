import { eq } from 'drizzle-orm';

import { staffAuditEvents } from '../schema/console';
import { reputationSettings } from '../schema/reputation';
import type { PgHandle, PgTransactionHandle } from '../withTenant';

/**
 * The reputation switches and legal-gate records. One row, and NO row means
 * everything is off: the default is here, in code, so nothing has to be seeded for
 * a deployment to be dark. What may be written is decided by
 * `modules/reputation/gates.ts`; the database refuses an active ledger, or an open
 * EU/EEA, with a missing gate whatever wrote it.
 */

export interface ReputationSettings {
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

export const SETTINGS_OFF: ReputationSettings = Object.freeze({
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

const ID = 'reputation';

export async function readReputationSettings(db: PgHandle): Promise<ReputationSettings> {
  const [row] = await db
    .select()
    .from(reputationSettings)
    .where(eq(reputationSettings.id, ID))
    .limit(1);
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

export async function writeReputationSettings(
  db: PgHandle,
  settings: ReputationSettings & { readonly updatedBy: string },
): Promise<void> {
  await db
    .insert(reputationSettings)
    .values({ id: ID, ...settings })
    .onConflictDoUpdate({
      target: reputationSettings.id,
      set: { ...settings, updatedAt: new Date() },
    });
}

/** The audit row of a privileged reputation change, in the SAME transaction as the change. */
export async function insertReputationStaffAudit(
  tx: PgTransactionHandle,
  entry: {
    readonly staffAuditId: string;
    readonly action:
      | 'staff.reputation.settings.changed'
      | 'staff.reputation.terms.recorded'
      | 'staff.reputation.fraud.recorded';
    readonly actorOxyUserId: string;
    readonly roles: string[];
    readonly applicationId: string | null;
    readonly occurredAt: Date;
  },
): Promise<void> {
  await tx.insert(staffAuditEvents).values(entry);
}
