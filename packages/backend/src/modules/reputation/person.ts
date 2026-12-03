import { findLinkedUserIds } from '../../db/postgres/repositories/reputationTrust';
import type { PgHandle } from '../../db/postgres/withTenant';
import { eligiblePeople } from './region';

/**
 * One natural person's accounts: `userId` and every account linked to it, directly
 * or through another, as Oxy's identity service reported them. A signal names one
 * account's links, so two accounts of a person may be joined only through a third.
 *
 * The walk neither returns nor passes through an account the region gate refuses.
 */
export async function accountsOfPerson(db: PgHandle, userId: string): Promise<string[]> {
  const accounts = new Set([userId]);
  let frontier = [userId];
  while (frontier.length > 0) {
    const reported = await findLinkedUserIds(db, frontier);
    frontier = [
      ...(await eligiblePeople(
        db,
        reported.filter((id) => !accounts.has(id)),
      )),
    ];
    for (const id of frontier) accounts.add(id);
  }
  return [...accounts];
}
