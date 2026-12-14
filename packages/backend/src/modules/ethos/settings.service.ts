import {
  insertEthosStaffAudit,
  readEthosSettings,
  writeEthosSettings,
  type EthosSettings,
} from '../../db/postgres/repositories/ethosSettings';
import { applicationExists } from '../../db/postgres/repositories/ethosTrust';
import type { PgHandle } from '../../db/postgres/withTenant';
import { ApiError } from '../../http/apiError';
import { newPublicId } from '../../utils/identifiers';
import { settingsProblem } from './gates';

/**
 * Changing a switch or recording a gate: one transaction that validates the whole
 * resulting state, writes it and writes the audit row. Used by the Trust & Safety
 * route and by the operator script, so there is one definition of what is refused.
 * It imports no application config, so the script can use it.
 */
export async function changeEthosSettings(
  db: PgHandle,
  change: Partial<EthosSettings>,
  actor: { readonly oxyUserId: string; readonly roles: readonly string[] },
  now: Date = new Date(),
): Promise<EthosSettings> {
  return db.transaction(async (tx) => {
    const next = { ...(await readEthosSettings(tx)), ...change };
    if (
      change.identitySourceApplicationId &&
      !(await applicationExists(tx, change.identitySourceApplicationId))
    ) {
      throw new ApiError('conflict', 'Refused: the identity source names no application.');
    }
    const problem = settingsProblem(next);
    if (problem) throw new ApiError('conflict', `Refused: ${problem}.`);
    await writeEthosSettings(tx, { ...next, updatedBy: actor.oxyUserId });
    await insertEthosStaffAudit(tx, {
      staffAuditId: newPublicId('auditEvent'),
      action: 'staff.ethos.settings.changed',
      actorOxyUserId: actor.oxyUserId,
      roles: [...actor.roles],
      applicationId: null,
      occurredAt: now,
    });
    return next;
  });
}
