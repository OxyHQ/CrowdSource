import { REPUTATION_REGION_NOT_ELIGIBLE } from '@crowdsource.you/contracts';
import type { SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import {
  findOutsideEea,
  isOutsideEea,
  lockOutsideEea,
} from '../../db/postgres/repositories/reputationRegion';
import { readReputationSettings } from '../../db/postgres/repositories/reputationSettings';
import type { PgHandle, PgTransactionHandle } from '../../db/postgres/withTenant';
import { ApiError } from '../../http/apiError';
import { euEeaOpen } from './gates';

/**
 * The region gate. While the EU/EEA is closed, a person not KNOWN to live outside
 * it is not processed: no read, no row, no job. Everything that touches a person's
 * reputation asks here, below the routes, so no caller can route around it.
 *
 * The region is only ever what Oxy's identity service reported
 * (`identitySignals.service.ts`); no request carries one.
 *
 * Nothing is cached. The switch and the residency are read from the database each
 * time, on the caller's own handle, so a flip or a move holds for every task from
 * its commit.
 */

type Lookup<H> = (db: H, userIds: readonly string[]) => Promise<string[]>;

async function eligibleBy<H extends PgHandle>(
  db: H,
  userIds: readonly string[],
  lookup: Lookup<H>,
): Promise<Set<string>> {
  const asked = [...new Set(userIds)];
  if (asked.length === 0 || euEeaOpen(await readReputationSettings(db))) return new Set(asked);
  return new Set(await lookup(db, asked));
}

/** Which of `userIds` may be processed now. */
export function eligiblePeople(db: PgHandle, userIds: readonly string[]): Promise<Set<string>> {
  return eligibleBy(db, userIds, findOutsideEea);
}

export function regionNotEligible(): ApiError {
  return new ApiError('forbidden', 'Reputation is not available for this person’s region.', {
    reason: REPUTATION_REGION_NOT_ELIGIBLE,
  });
}

type Named = readonly (string | null | undefined)[];

async function requireEvery<H extends PgHandle>(
  db: H,
  userIds: Named,
  lookup: Lookup<H>,
): Promise<void> {
  const named = [...new Set(userIds.filter((id): id is string => typeof id === 'string'))];
  if ((await eligibleBy(db, named, lookup)).size !== named.length) throw regionNotEligible();
}

/** Refuses unless EVERY person named may be processed. An absent id names nobody. */
export function requireRegionEligible(db: PgHandle, ...userIds: Named): Promise<void> {
  return requireEvery(db, userIds, findOutsideEea);
}

/**
 * The same, in the transaction that writes about them: their residency cannot change
 * until it ends.
 */
export function requireRegionEligibleForWrite(
  tx: PgTransactionHandle,
  ...userIds: Named
): Promise<void> {
  return requireEvery(tx, userIds, lockOutsideEea);
}

/**
 * The same rule as a condition on a person column, for a query that reads across
 * people. `undefined` (no condition) once the EU/EEA is open.
 */
export async function regionCondition(db: PgHandle, column: AnyPgColumn): Promise<SQL | undefined> {
  return euEeaOpen(await readReputationSettings(db)) ? undefined : isOutsideEea(db, column);
}
