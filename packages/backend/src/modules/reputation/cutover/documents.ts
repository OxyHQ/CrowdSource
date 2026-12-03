import type postgres from 'postgres';

import { sha256OfText } from './rows';

/**
 * Rows that move as DOCUMENTS: each source row is the JSON PostgreSQL itself
 * renders (`to_jsonb`, in a session pinned to UTC), stored verbatim beside whatever
 * columns it maps to. "Nothing was lost" is then a comparison of two strings.
 */

export type Queryable = postgres.Sql | postgres.TransactionSql;

/** One source row: its id and the whole row as JSON text. */
export interface Document {
  readonly id: string;
  readonly doc: string;
}

export type Json = Record<string, unknown>;
export const parseDocument = (row: Document): Json => JSON.parse(row.doc) as Json;

/** SHA-256 of the documents in id order. */
export function digestOfDocuments(documents: readonly Document[]): string {
  return sha256OfText(
    [...documents]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((row) => `${row.id}\t${row.doc}\n`)
      .join(''),
  );
}

/** Where one kind of document lands. */
export interface DocumentTarget {
  readonly table: string;
  readonly idColumn: string;
  readonly docColumn: string;
}

/** Ids whose stored document is missing or differs from the export's. */
export async function documentDifferences(
  db: Queryable,
  target: DocumentTarget,
  documents: readonly Document[],
): Promise<{ missing: string[]; divergent: string[] }> {
  const missing: string[] = [];
  const divergent: string[] = [];
  if (documents.length === 0) return { missing, divergent };
  const ids = documents.map((row) => row.id);
  const stored = new Map(
    (
      await db<Document[]>`
        select ${db(target.idColumn)} as id, ${db(target.docColumn)}::text as doc
        from ${db(target.table)}
        where ${db(target.idColumn)} = any(${ids}) and ${db(target.docColumn)} is not null`
    ).map((row) => [row.id, row.doc]),
  );
  for (const row of documents) {
    const found = stored.get(row.id);
    if (found === undefined) missing.push(row.id);
    else if (found !== row.doc) divergent.push(row.id);
  }
  return { missing, divergent };
}

const CHUNK = 500;

/**
 * Insert the mapped rows that are missing, as one JSON document per chunk so the
 * server reads the timestamps itself and keeps their microseconds.
 */
export async function insertDocumentRows(
  tx: postgres.TransactionSql,
  target: DocumentTarget,
  rows: readonly Json[],
): Promise<number> {
  let inserted = 0;
  for (let from = 0; from < rows.length; from += CHUNK) {
    const slice = rows.slice(from, from + CHUNK);
    const columns = Object.keys(slice[0] as Json).join(', ');
    const written = await tx`
      insert into ${tx(target.table)} (${tx.unsafe(columns)})
      select ${tx.unsafe(columns)}
      from jsonb_populate_recordset(null::${tx(target.table)}, ${tx.json(slice as never)})
      on conflict (${tx(target.idColumn)}) do nothing returning 1`;
    inserted += written.length;
  }
  return inserted;
}
