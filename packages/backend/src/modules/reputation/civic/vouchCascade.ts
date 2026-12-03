import type { ReputationVouchRow } from '../../../db/postgres/schema/reputation';
import { vouchesLiveAt } from '../../../db/postgres/repositories/reputationCivic';
import type { PgHandle } from '../../../db/postgres/withTenant';
import { eligiblePeople } from '../region';

/**
 * The vouch-responsibility cascade (moved from Oxy Trust).
 *
 * When a jury finds a person is not real, everyone who staked a vouch on them loses
 * reputation, and so do the people who vouched for those people, further attenuated
 * by distance: `stake x 0.5^(depth - 1)`, depth 1 to 3, never more than the stake.
 *
 * Bounded: at most 50 vouchers followed per person (highest stake first), at most
 * 1000 people per decision, and the ledger caps what one person loses in 30 days.
 *
 * The walk never passes through anybody in a closed region (`region.ts`).
 */

export const CASCADE_MAX_DEPTH = 3;
const CASCADE_DECAY = 0.5;
export const CASCADE_MAX_FANOUT = 50;
export const CASCADE_MAX_NODES = 1_000;

export function cascadePenalty(stake: number, depth: number): number {
  if (!(stake > 0) || depth < 1 || depth > CASCADE_MAX_DEPTH) return 0;
  return Math.max(1, Math.floor(stake * CASCADE_DECAY ** (depth - 1)));
}

export interface PlannedPenalty {
  readonly userId: string;
  readonly depth: number;
  readonly points: number;
}

export interface CascadePlan {
  readonly penalties: readonly PlannedPenalty[];
  /** The live edges the walk crossed. */
  readonly vouchIds: readonly string[];
}

/** Walk the graph breadth-first from the person found fake. Reads only. */
export async function planVouchCascade(
  db: PgHandle,
  subjectUserId: string,
  offenceAt: Date,
): Promise<CascadePlan> {
  const best = new Map<string, PlannedPenalty>();
  const expanded = new Set<string>([subjectUserId]);
  const vouchIds = new Set<string>();
  let frontier: string[] = [subjectUserId];

  for (let depth = 1; depth <= CASCADE_MAX_DEPTH && frontier.length > 0; depth += 1) {
    const live: ReputationVouchRow[] = await vouchesLiveAt(db, frontier, offenceAt);
    const eligible = await eligiblePeople(
      db,
      live.flatMap((edge) => [edge.voucherUserId, edge.subjectUserId]),
    );
    const edges = live.filter(
      (edge) => eligible.has(edge.voucherUserId) && eligible.has(edge.subjectUserId),
    );
    // Strongest stake first, so the fan-out cap drops the smallest.
    edges.sort((a, b) => b.stake - a.stake || a.vouchId.localeCompare(b.vouchId));
    const followed = new Map<string, number>();
    const next: string[] = [];
    for (const edge of edges) {
      const count = followed.get(edge.subjectUserId) ?? 0;
      if (count >= CASCADE_MAX_FANOUT) continue;
      followed.set(edge.subjectUserId, count + 1);
      const voucher = edge.voucherUserId;
      if (voucher === subjectUserId) continue;

      const points = cascadePenalty(edge.stake, depth);
      const known = best.get(voucher);
      if (!known && (points === 0 || best.size >= CASCADE_MAX_NODES)) continue;
      if (!known || points > known.points) best.set(voucher, { userId: voucher, depth, points });
      if (edge.status === 'active') vouchIds.add(edge.vouchId);
      if (!expanded.has(voucher)) {
        expanded.add(voucher);
        next.push(voucher);
      }
    }
    frontier = next;
  }
  return { penalties: [...best.values()], vouchIds: [...vouchIds] };
}
