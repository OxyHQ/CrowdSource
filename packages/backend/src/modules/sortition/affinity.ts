import type { TransactionSession } from '../../db/collections';
import { getPostgresDatabase } from '../../db/postgres/database';
import {
  findAffinitiesAboveThreshold,
  recordCoService,
} from '../../db/postgres/repositories/reviewers';
import { affinityPairKey } from '../reviewer/reviewer.collection';
import type { SeatedReviewer } from './weightedSampling';

/**
 * How many panels two reviewers may have shared before they stop counting as
 * two independent judgements (§8.5's affinity throttle).
 *
 * Three is a judgement call the plan does not make. It is high enough that a
 * small deployment can still form panels — with fifty reviewers, pairs recur —
 * and low enough that a stable clique cannot form inside a large one.
 */
export const MAX_CO_SERVICE = 3;

/**
 * §8.5's high-affinity pairs, restricted to the people who could actually be
 * drawn together.
 *
 * One query over the sampled set rather than the whole affinity collection: a
 * pair matters only if both halves are in this draw.
 */
export async function gatherAffinity(
  reviewerIds: readonly string[],
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const blocked = new Map<string, Set<string>>();
  if (reviewerIds.length < 2) return blocked;

  const pairs = await findAffinitiesAboveThreshold(
    getPostgresDatabase(),
    reviewerIds,
    MAX_CO_SERVICE,
  );

  const link = (from: string, to: string): void => {
    const set = blocked.get(from) ?? new Set<string>();
    set.add(to);
    blocked.set(from, set);
  };

  for (const pair of pairs) {
    link(pair.reviewerIdA, pair.reviewerIdB);
    link(pair.reviewerIdB, pair.reviewerIdA);
  }

  return blocked;
}

/**
 * §8.5's affinity counters, incremented for every pair on the finished panel.
 *
 * Both the newly drawn and the incumbents, because affinity is about who SAT
 * TOGETHER — a replacement who joins two people who always serve together has
 * served with both of them.
 */
export async function bumpAffinities(
  seats: readonly SeatedReviewer[],
  now: Date,
  session: TransactionSession,
): Promise<void> {
  for (let left = 0; left < seats.length; left += 1) {
    for (let right = left + 1; right < seats.length; right += 1) {
      const a = seats[left].reviewerId;
      const b = seats[right].reviewerId;
      await recordCoService(session, affinityPairKey(a, b), a < b ? a : b, a < b ? b : a, now);
    }
  }
}
