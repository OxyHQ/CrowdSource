import { createHash } from 'node:crypto';

/**
 * The row shape a cutover moves, and the canonical text its digests are over.
 *
 * ONE definition of "this row", read from either database. The source (Oxy
 * Trust's `reputation_transactions`) and the target (this service's) name a few
 * columns differently, and the target holds two of Oxy's values in `legacy_*`
 * columns because it rebinds the application. Both are projected here into the
 * same fields, so "the target row equals the source row" is a comparison of two
 * strings built by the same function, not two hand-written queries that agree
 * until one of them changes.
 */

/** A ledger row in Oxy's terms, every value exactly as Oxy stored it. */
export interface MovedRow {
  readonly id: string;
  readonly user_id: string;
  /** Text, so a decimal and an integer spelling of the same figure compare equal. */
  readonly points: string;
  /** Oxy's `action_type`; the target's `rule_id`. */
  readonly rule_id: string;
  readonly category: string;
  readonly application_id: string | null;
  readonly credential_id: string | null;
  /** Oxy's `source_action_id`; the target's `source_event_id`. */
  readonly source_event_id: string | null;
  readonly source_action_type: string | null;
  readonly target_entity_id: string | null;
  readonly target_entity_type: string | null;
  readonly status: string;
  readonly reversed_transaction_id: string | null;
  readonly reason: string | null;
  /** `jsonb` as text, which PostgreSQL normalises (key order, spacing). */
  readonly metadata: string | null;
  readonly created_by_user_id: string | null;
  readonly reviewed_by_user_id: string | null;
  /** Microsecond-precision UTC text: a JS `Date` would silently drop the last three digits. */
  readonly reviewed_at: string | null;
  readonly caused_by: string | null;
  readonly depth: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** A timestamp, as microsecond UTC text. The same expression reads both databases. */
export function utcMicros(column: string): string {
  return `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/** The fields, in the order a canonical line lists them. */
const CANONICAL_FIELDS: readonly (keyof MovedRow)[] = [
  'id',
  'user_id',
  'points',
  'rule_id',
  'category',
  'application_id',
  'credential_id',
  'source_event_id',
  'source_action_type',
  'target_entity_id',
  'target_entity_type',
  'status',
  'reversed_transaction_id',
  'reason',
  'metadata',
  'created_by_user_id',
  'reviewed_by_user_id',
  'reviewed_at',
  'caused_by',
  'depth',
  'created_at',
  'updated_at',
];

/**
 * One row as a canonical line: a JSON array in a fixed field order with the points
 * as a fixed two-decimal string. An array, not an object, so key order is not a
 * thing that can differ; `null` stays `null`, so "absent" and "empty string" are
 * different rows, as they are in the database.
 */
export function canonicalLine(row: MovedRow): string {
  return JSON.stringify(
    CANONICAL_FIELDS.map((field) =>
      field === 'points' ? Number(row.points).toFixed(2) : (row[field] ?? null),
    ),
  );
}

/** SHA-256 of the lines, in `id` order, each followed by a newline. */
export function digestOfRows(rows: readonly MovedRow[]): string {
  const hash = createHash('sha256');
  for (const row of [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    hash.update(`${canonicalLine(row)}\n`);
  }
  return `sha256:${hash.digest('hex')}`;
}

export function sha256OfText(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/** A user id, shortened to something an operator can compare without printing the id. */
export function opaque(id: string): string {
  return createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 12);
}
