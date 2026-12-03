import { eq } from 'drizzle-orm';

import { reputationSettings } from '../schema/reputation';
import type { PgHandle } from '../withTenant';

/**
 * The reputation switches. One row, and NO row means everything is off: the default
 * is here, in code, so nothing has to be seeded for a deployment to be dark.
 */

export interface ReputationSettings {
  readonly ledgerEnabled: boolean;
}

const ID = 'reputation';

export async function readReputationSettings(db: PgHandle): Promise<ReputationSettings> {
  const [row] = await db
    .select({ ledgerEnabled: reputationSettings.ledgerEnabled })
    .from(reputationSettings)
    .where(eq(reputationSettings.id, ID))
    .limit(1);
  return { ledgerEnabled: row?.ledgerEnabled ?? false };
}

export async function writeReputationSettings(
  db: PgHandle,
  settings: ReputationSettings & { readonly updatedBy: string },
): Promise<void> {
  const columns = { ledgerEnabled: settings.ledgerEnabled, updatedBy: settings.updatedBy };
  await db
    .insert(reputationSettings)
    .values({ id: ID, ...columns })
    .onConflictDoUpdate({
      target: reputationSettings.id,
      set: { ...columns, updatedAt: new Date() },
    });
}
