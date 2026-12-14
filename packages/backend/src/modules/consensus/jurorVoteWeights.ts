import { getPostgresDatabase } from '../../db/postgres/database';
import { readEthosSettings } from '../../db/postgres/repositories/ethosSettings';
import type { PgHandle } from '../../db/postgres/withTenant';
import { logger } from '../../utils/logger';
import { getBalance } from '../ethos/ethos.service';
import { eligiblePeople } from '../ethos/region';
import { VOTE_WEIGHT_FLOOR, voteWeightOf } from './voteWeight';

/**
 * Each juror's vote weight at tally time, from this service's own Ethos ledger.
 *
 * ## Where the figure comes from
 *
 * The ledger of record is this service's ([ADR 0004](../../../../../docs/architecture/0004-one-reputation-system.md)):
 * the balance is read here, through `getBalance`, and never fetched from Oxy's
 * `/ethos/:userId/standing`, which exists for the applications that consume Ethos.
 * A second source for the same figure would be the "two systems" that ADR ended.
 * Until the cutover has imported Oxy's ledger, every balance here is 0 or absent
 * and every weight is 1.0, which is the safe direction to be wrong in.
 *
 * ## Inert by construction
 *
 * Every path that cannot say a juror's Ethos matters returns exactly
 * `VOTE_WEIGHT_FLOOR` (1.0) for them:
 *
 *  - **Scoring off** (`ethos_settings.active` false, or no row, which is off):
 *    nothing is read at all, not a balance and not a region, and every juror
 *    weighs 1.0, so the engine decides as it did before weights existed.
 *  - **A juror the region gate does not open** (`region.ts`: while the EU/EEA is
 *    closed, a person not known to live outside it is not processed): their Ethos
 *    is not read, and they weigh 1.0. The gate is asked every time and nothing is
 *    cached.
 *  - **A balance that cannot be read** (a database error): 1.0, logged without the
 *    person. A failing ledger must not stop a jury deciding, and it must not
 *    count anybody for less than a newcomer either.
 *
 * The figure is the TRUE signed total, not `toSummary`'s floored one; a balance
 * of 0 or below weighs 1.0 by `voteWeightOf`, so a negative balance is never
 * punished a second time inside the tally.
 */

/**
 * Oxy user id -> weight, for every id asked. Never throws for a juror: the
 * worst answer for anybody is 1.0.
 */
export async function jurorVoteWeights(
  oxyUserIds: readonly string[],
  db: PgHandle = getPostgresDatabase(),
  now: Date = new Date(),
): Promise<ReadonlyMap<string, number>> {
  const asked = [...new Set(oxyUserIds)];
  const weights = new Map(asked.map((id) => [id, VOTE_WEIGHT_FLOOR]));
  if (asked.length === 0) return weights;

  const settings = await readEthosSettings(db);
  if (!settings.active) return weights;

  const readable = await eligiblePeople(db, asked);
  await Promise.all(
    [...readable].map(async (userId) => {
      try {
        weights.set(userId, voteWeightOf((await getBalance(userId, db, now)).total));
      } catch {
        logger.warn(
          { classification: 'juror_vote_weight_unreadable' },
          'A juror’s Ethos could not be read; their ballot counts at the floor weight',
        );
      }
    }),
  );
  return weights;
}
