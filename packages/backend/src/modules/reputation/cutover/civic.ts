import type postgres from 'postgres';

import {
  documentDifferences,
  insertDocumentRows,
  parseDocument,
  type Document,
  type DocumentTarget,
  type Json,
  type Queryable,
} from './documents';

/**
 * Oxy's civic data that moves here, in the same snapshot and batch as the ledger:
 * the vouch graph (which this service's cascade walks) and the history of Oxy's
 * retired civic jury (kept verbatim; nothing computes from it).
 *
 * An OPEN validation request blocks the move: there is no live jury to hand it to,
 * so it has to close or lapse in Oxy first.
 */

export interface CivicExport {
  readonly vouches: readonly Document[];
  /** `{ "kind", "userIds", "body" }` per retired jury request or affinity. */
  readonly history: readonly Document[];
  readonly openValidationRequests: number;
}

export async function readSourceCivic(tx: Queryable): Promise<CivicExport> {
  await tx`set local timezone = 'UTC'`;
  const vouches = await tx<Document[]>`
    select id, to_jsonb(v)::text as doc from personhood_vouches v order by id`;
  const history = await tx<Document[]>`
    select r.id, jsonb_build_object(
      'kind', 'validation_request',
      'userIds', (
        select coalesce(jsonb_agg(distinct u), '[]'::jsonb) from (
          select r.subject_user_id as u
          union select user_id from validation_request_validators where request_id = r.id
          union select validator_user_id from validation_votes where request_id = r.id
          union select c->>'userId' from jsonb_array_elements(r.candidate_snapshot) c
        ) people
      ),
      'body', jsonb_build_object(
        'request', to_jsonb(r),
        'validators', (select coalesce(jsonb_agg(to_jsonb(s) order by s.position), '[]'::jsonb)
          from validation_request_validators s where s.request_id = r.id),
        'votes', (select coalesce(jsonb_agg(to_jsonb(v) order by v.id), '[]'::jsonb)
          from validation_votes v where v.request_id = r.id)
      )
    )::text as doc
    from validation_requests r
    union all
    select 'aff_' || md5(a.validator_a || '|' || a.validator_b), jsonb_build_object(
      'kind', 'validator_affinity',
      'userIds', jsonb_build_array(a.validator_a, a.validator_b),
      'body', to_jsonb(a)
    )::text
    from validator_affinities a
    order by 1`;
  const [open] = await tx<{ total: number }[]>`
    select count(*)::int as total from validation_requests
    where status in ('pending', 'quorum_met')`;
  return { vouches, history, openValidationRequests: open?.total ?? 0 };
}

export function inspectCivic(exported: CivicExport): {
  blocking: string[];
  info: Record<string, number>;
} {
  return {
    blocking:
      exported.openValidationRequests > 0
        ? [`${exported.openValidationRequests} civic validation requests are still open in Oxy`]
        : [],
    info: { vouches: exported.vouches.length, civicHistory: exported.history.length },
  };
}

const TARGETS: Record<'vouches' | 'history', DocumentTarget> = {
  vouches: { table: 'reputation_vouches', idColumn: 'vouch_id', docColumn: 'legacy' },
  history: { table: 'reputation_civic_history', idColumn: 'id', docColumn: 'doc' },
};

function vouchRow(row: Document, batch: string): Json {
  const source = parseDocument(row);
  return {
    vouch_id: row.id,
    voucher_user_id: source.voucher_user_id,
    subject_user_id: source.subject_user_id,
    stake: source.stake_amount,
    status: source.status,
    vouched_at: source.created_at,
    // Oxy records when a vouch stopped counting only as its last change.
    ended_at: source.status === 'active' ? null : source.updated_at,
    origin: 'oxy_import',
    import_batch: batch,
    legacy: source,
    created_at: source.created_at,
    updated_at: source.updated_at,
  };
}

function historyRow(row: Document, batch: string): Json {
  const document = parseDocument(row) as { kind: string; userIds: string[] };
  return {
    id: row.id,
    kind: document.kind,
    user_ids: document.userIds,
    doc: document,
    import_batch: batch,
  };
}

export async function civicDifferences(
  db: Queryable,
  exported: CivicExport,
): Promise<{ missing: string[]; divergent: string[] }> {
  const vouches = await documentDifferences(db, TARGETS.vouches, exported.vouches);
  const history = await documentDifferences(db, TARGETS.history, exported.history);
  return {
    missing: [...vouches.missing, ...history.missing],
    divergent: [...vouches.divergent, ...history.divergent],
  };
}

export async function importCivic(
  tx: postgres.TransactionSql,
  exported: CivicExport,
  batch: string,
): Promise<{ vouches: number; history: number }> {
  return {
    vouches: await insertDocumentRows(
      tx,
      TARGETS.vouches,
      exported.vouches.map((row) => vouchRow(row, batch)),
    ),
    history: await insertDocumentRows(
      tx,
      TARGETS.history,
      exported.history.map((row) => historyRow(row, batch)),
    ),
  };
}

export async function rollbackCivic(
  db: Queryable,
  batch: string,
  confirm: boolean,
): Promise<{ vouches: number; civicHistory: number }> {
  if (!confirm) {
    const [counts] = await db<{ vouches: number; history: number }[]>`
      select
        (select count(*)::int from reputation_vouches where import_batch = ${batch}) as vouches,
        (select count(*)::int from reputation_civic_history where import_batch = ${batch}) as history`;
    return { vouches: counts?.vouches ?? 0, civicHistory: counts?.history ?? 0 };
  }
  const vouches =
    await db`delete from reputation_vouches where import_batch = ${batch} returning vouch_id`;
  const history =
    await db`delete from reputation_civic_history where import_batch = ${batch} returning id`;
  return { vouches: vouches.length, civicHistory: history.length };
}
