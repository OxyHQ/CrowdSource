import { toCenti } from '../points';
import { effectDocument } from './conduct';
import type { Export } from './cutover';
import { digestOfDocuments, parseDocument, type Queryable } from './documents';
import { digestOfRows, type MovedRow } from './rows';

/**
 * The region gate (`../region.ts`) for the one writer that does not go through the
 * ledger service. While the EU/EEA is closed, the import moves the part of the
 * export that is only about people known to live outside it, and stores nothing
 * naming anybody else. A later run, over the same export format, moves the rest.
 *
 * A person's ledger moves WHOLE or not at all, so the balance derived here is the
 * one Oxy stored and the import and reconcile checks stay exact:
 *
 *  - somebody who may not be processed moves nothing;
 *  - somebody who may, but has a ledger row naming somebody who may not (as its
 *    creator or reviewer, or anywhere in its target, source id, reason or
 *    metadata), is held back too;
 *  - a reversal and the row it reverses move together;
 *  - a vouch or a civic history record moves only if everybody it names moves,
 *    its payload included.
 *
 * What a row only implies is not seen here: Oxy's `endorsement:<sha256>` source id
 * is a pseudonym of the (endorser, member) pair, and the endorser is not resolved
 * from it.
 *
 * Everything this returns about a person is a count, never an id.
 */

export interface RegionCounts {
  /** People the moved records name as theirs. */
  readonly peopleMoved: number;
  /** People the export names who may not be processed. */
  readonly notRegionEligible: number;
  /** People who may be, held back because their ledger names somebody who may not. */
  readonly heldForRegion: number;
  readonly rowsMoved: number;
  readonly rowsLeft: number;
  /** The canonical digest of the moved rows: what import and reconcile compare to. */
  readonly ledgerDigest: string;
}

export interface Selection {
  /** The movable part, with a manifest that counts and digests exactly it. */
  readonly exported: Export;
  readonly counts: RegionCounts;
  /** Everybody whose records may move. Never logged: it is a set of account ids. */
  readonly moved: ReadonlySet<string>;
}

const ids = (...values: readonly unknown[]): string[] =>
  values.filter((value): value is string => typeof value === 'string');

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(strings);
}

/**
 * The accounts written anywhere inside a value, bare or as a part of a longer key
 * (a DID ends in one). Only ids the export knows count: an endorsement edge or a
 * post is not a person.
 */
function mentions(value: unknown, accounts: ReadonlySet<string>): string[] {
  return strings(value)
    .flatMap((text) => text.split(/[^A-Za-z0-9_-]+/))
    .filter((part) => accounts.has(part));
}

/** Who a ledger row names: its person columns, and anyone its free fields mention. */
function peopleOfRow(row: MovedRow, accounts: ReadonlySet<string>): string[] {
  return [
    ...ids(row.user_id, row.created_by_user_id, row.reviewed_by_user_id),
    ...mentions(
      [
        row.target_entity_id,
        row.source_event_id,
        row.reason,
        row.metadata === null ? null : JSON.parse(row.metadata),
      ],
      accounts,
    ),
  ];
}

const vouchPeople = (row: Export['civic']['vouches'][number]): string[] => {
  const vouch = parseDocument(row);
  return ids(vouch.voucher_user_id, vouch.subject_user_id);
};
/** A history record is stored verbatim, and its payload can name more than `userIds`. */
function historyPeople(
  row: Export['civic']['history'][number],
  accounts: ReadonlySet<string>,
): string[] {
  const record = parseDocument(row);
  return [...ids(...(record.userIds as unknown[])), ...mentions(record.body, accounts)];
}
const bindingPeople = (row: Export['conduct']['bindings'][number]): string[] =>
  ids(parseDocument(row).user_id);
const effectPeople = (row: Export['conduct']['effects'][number]): string[] =>
  ids(effectDocument(row).effect.principal_id);

/** Every person the records of an export write something about. */
function peopleNamed(exported: Export, accounts: ReadonlySet<string>): Set<string> {
  return new Set([
    ...exported.rows.flatMap((row) => peopleOfRow(row, accounts)),
    ...exported.verified,
    ...exported.conduct.bindings.flatMap(bindingPeople),
    ...exported.conduct.effects.flatMap(effectPeople),
    ...exported.civic.vouches.flatMap(vouchPeople),
    ...exported.civic.history.flatMap((row) => historyPeople(row, accounts)),
  ]);
}

/**
 * Every account id the export holds in a person column: what a free field is
 * searched for. Somebody mentioned there and nowhere else, with no balance, is not
 * recognised.
 */
function accountsOf(exported: Export): Set<string> {
  return new Set([
    ...exported.balances.map((row) => row.user_id),
    ...exported.rows.flatMap((row) =>
      ids(row.user_id, row.created_by_user_id, row.reviewed_by_user_id),
    ),
    ...exported.verified,
    ...exported.conduct.bindings.flatMap(bindingPeople),
    ...exported.conduct.effects.flatMap(effectPeople),
    ...exported.civic.vouches.flatMap(vouchPeople),
    ...exported.civic.history.flatMap((row) => ids(...(parseDocument(row).userIds as unknown[]))),
  ]);
}

/** Which of `userIds` the target may process now (`../region.ts`'s rule, in its SQL). */
async function eligibleAmong(db: Queryable, userIds: readonly string[]): Promise<Set<string>> {
  const rows = await db<{ id: string }[]>`
    select person.id
    from jsonb_array_elements_text(${db.json([...userIds])}) as person(id)
    where exists (
        select 1 from reputation_settings s
        where s.eu_eea_enabled
          and s.art27_representative_appointed_at is not null
          and s.dpia_closed_at is not null)
      or exists (
        select 1 from reputation_subjects r where r.user_id = person.id and r.outside_eea)`;
  return new Set(rows.map((row) => row.id));
}

/** The people whose ledger cannot move whole. */
function heldBack(
  rows: readonly MovedRow[],
  accounts: ReadonlySet<string>,
  eligible: ReadonlySet<string>,
): Set<string> {
  const held = new Set<string>();
  for (const row of rows) {
    if (peopleOfRow(row, accounts).some((id) => !eligible.has(id))) held.add(row.user_id);
  }
  const owner = new Map(rows.map((row) => [row.id, row.user_id]));
  const stays = (userId: string) => !eligible.has(userId) || held.has(userId);
  for (let changed = true; changed; ) {
    changed = false;
    for (const row of rows) {
      const original =
        row.reversed_transaction_id === null ? undefined : owner.get(row.reversed_transaction_id);
      if (original === undefined || stays(original) === stays(row.user_id)) continue;
      held.add(stays(original) ? row.user_id : original);
      changed = true;
    }
  }
  return held;
}

function partOf(
  exported: Export,
  accounts: ReadonlySet<string>,
  moved: ReadonlySet<string>,
): Export {
  const all = (people: readonly string[]) => people.every((id) => moved.has(id));
  const rows = exported.rows.filter((row) => moved.has(row.user_id));
  const verified = exported.verified.filter((id) => moved.has(id));
  const balances = exported.balances.filter((row) => moved.has(row.user_id));
  const bindings = exported.conduct.bindings.filter((row) => all(bindingPeople(row)));
  const effects = exported.conduct.effects.filter((row) => all(effectPeople(row)));
  const vouches = exported.civic.vouches.filter((row) => all(vouchPeople(row)));
  const history = exported.civic.history.filter((row) => all(historyPeople(row, accounts)));
  const byRule: Record<string, number> = {};
  for (const row of rows) byRule[row.rule_id] = (byRule[row.rule_id] ?? 0) + 1;
  return {
    manifest: {
      ...exported.manifest,
      counts: {
        transactions: rows.length,
        verifiedSubjects: verified.length,
        balances: balances.length,
        subjects: new Set(rows.map((row) => row.user_id)).size,
        bindings: bindings.length,
        effects: effects.length,
        vouches: vouches.length,
        civicHistory: history.length,
      },
      pointsSumCenti: rows.reduce((sum, row) => sum + toCenti(Number(row.points)), 0),
      byRule,
      // When every row moves, the export's own digest stays the thing to match:
      // one recomputed from the same rows would only be compared with itself.
      canonicalDigest:
        rows.length === exported.rows.length
          ? exported.manifest.canonicalDigest
          : digestOfRows(rows),
      bindingsDigest: digestOfDocuments(bindings),
      effectsDigest: digestOfDocuments(effects),
      vouchesDigest: digestOfDocuments(vouches),
      civicHistoryDigest: digestOfDocuments(history),
    },
    rows,
    verified,
    balances,
    conduct: { ...exported.conduct, bindings, effects },
    civic: { ...exported.civic, vouches, history },
  };
}

/**
 * What of `exported` may move now. `only` narrows it to people an import just
 * moved; it never widens it, so the region is asked again every time.
 */
export async function selectMovable(
  db: Queryable,
  exported: Export,
  only?: ReadonlySet<string>,
): Promise<Selection> {
  const accounts = accountsOf(exported);
  const named = peopleNamed(exported, accounts);
  const eligible = await eligibleAmong(db, [...new Set([...named, ...accounts])]);
  const held = heldBack(exported.rows, accounts, eligible);
  const moved = new Set(
    [...eligible].filter((id) => !held.has(id) && (only === undefined || only.has(id))),
  );
  const part = partOf(exported, accounts, moved);
  return {
    exported: part,
    moved,
    counts: {
      peopleMoved: [...named].filter((id) => moved.has(id)).length,
      notRegionEligible: [...named].filter((id) => !eligible.has(id)).length,
      heldForRegion: [...held].filter((id) => eligible.has(id)).length,
      rowsMoved: part.rows.length,
      rowsLeft: exported.rows.length - part.rows.length,
      ledgerDigest: part.manifest.canonicalDigest,
    },
  };
}

/** Whether an export names somebody who may not be processed and nobody who can move. */
export function nothingMayMove(counts: RegionCounts): boolean {
  return counts.peopleMoved === 0 && counts.notRegionEligible > 0;
}

/**
 * The same question inside the writing transaction, holding the answer still: the
 * residency rows of everybody about to be written about are share-locked until it
 * ends, so a person who has since moved into the EEA rolls the import back.
 */
export async function holdEligibility(tx: Queryable, part: Export): Promise<void> {
  const open = await tx`
    select 1 from reputation_settings
    where eu_eea_enabled
      and art27_representative_appointed_at is not null
      and dpia_closed_at is not null
    for share`;
  if (open.length > 0) return;
  const named = [...peopleNamed(part, accountsOf(part))];
  const locked = await tx`
    select user_id from reputation_subjects
    where outside_eea and user_id = any(${named})
    for share`;
  if (locked.length !== named.length) {
    throw new Error(
      'The region of somebody this import writes about changed while it ran; rolled back.',
    );
  }
}
