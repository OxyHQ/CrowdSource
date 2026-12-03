import type { GenericFormula } from './catalog/catalogSchema';

/**
 * The deterministic collusion check. Pure graph arithmetic over who gave gains to
 * whom, with thresholds in the versioned catalog and no model anywhere.
 *
 * A person is flagged when, among at least `minAwards` gains somebody caused in the
 * window, at least `mutualShare` of them come from at most `maxCounterparties`
 * people who ALSO got gains from that person. Mutual back-scratching in a small
 * circle looks exactly like that; a person endorsed by many strangers does not,
 * and neither does one who is endorsed by a few people they never endorse back.
 */

export interface Edge {
  readonly id: string;
  /** Who got the gain. */
  readonly userId: string;
  /** Who caused it. */
  readonly actorId: string;
}

export interface Ring {
  readonly userId: string;
  /** The gains to take back. */
  readonly edgeIds: readonly string[];
  readonly counterparties: number;
  readonly share: number;
}

export function detectRings(edges: readonly Edge[], config: GenericFormula['reciprocity']): Ring[] {
  const received = new Map<string, Edge[]>();
  const gave = new Set<string>();
  for (const edge of edges) {
    if (edge.userId === edge.actorId) continue;
    const list = received.get(edge.userId) ?? [];
    list.push(edge);
    received.set(edge.userId, list);
    gave.add(`${edge.actorId}\u0000${edge.userId}`);
  }

  const rings: Ring[] = [];
  for (const [userId, gains] of [...received].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (gains.length < config.minAwards) continue;
    // Counterparties who also got a gain from this person.
    const mutual = new Map<string, Edge[]>();
    for (const edge of gains) {
      if (!gave.has(`${userId}\u0000${edge.actorId}`)) continue;
      mutual.set(edge.actorId, [...(mutual.get(edge.actorId) ?? []), edge]);
    }
    const top = [...mutual]
      .sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))
      .slice(0, config.maxCounterparties);
    const taken = top.flatMap(([, list]) => list);
    const share = taken.length / gains.length;
    if (share >= config.mutualShare) {
      rings.push({
        userId,
        edgeIds: taken.map((edge) => edge.id).sort(),
        counterparties: top.length,
        share,
      });
    }
  }
  return rings;
}
