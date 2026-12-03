import { effectDocument, type ConductExport } from './conduct';
import type { CivicExport } from './civic';
import { parseDocument, type Queryable } from './documents';
import type { MovedRow } from './rows';

/**
 * The region gate (`../region.ts`) for the one writer that does not go through the
 * ledger service. An import moves the export whole or not at all (its counts and
 * digests must reconcile), so a person who may not be processed refuses all of it
 * rather than being left out.
 */

interface People {
  readonly rows: readonly MovedRow[];
  readonly verified: readonly string[];
  readonly conduct: ConductExport;
  readonly civic: CivicExport;
}

/** Every person an export would write something about. */
function peopleNamed(exported: People): string[] {
  const named: unknown[] = [
    ...exported.rows.flatMap((row) => [
      row.user_id,
      row.created_by_user_id,
      row.reviewed_by_user_id,
    ]),
    ...exported.verified,
    ...exported.conduct.bindings.map((row) => parseDocument(row).user_id),
    ...exported.conduct.effects.map((row) => effectDocument(row).effect.principal_id),
    ...exported.civic.vouches.flatMap((row) => {
      const vouch = parseDocument(row);
      return [vouch.voucher_user_id, vouch.subject_user_id];
    }),
    ...exported.civic.history.flatMap((row) => parseDocument(row).userIds as unknown[]),
  ];
  return [...new Set(named.filter((id): id is string => typeof id === 'string'))];
}

/** How many of them the target may not process now. A count, never an id. */
export async function countNotRegionEligible(db: Queryable, exported: People): Promise<number> {
  const [row] = await db<{ total: number }[]>`
    select count(*)::int as total
    from jsonb_array_elements_text(${db.json(peopleNamed(exported))}) as person(id)
    where not exists (
        select 1 from reputation_settings s
        where s.eu_eea_enabled
          and s.art27_representative_appointed_at is not null
          and s.dpia_closed_at is not null)
      and not exists (
        select 1 from reputation_subjects r where r.user_id = person.id and r.outside_eea)`;
  /* v8 ignore next -- a count always returns one row. */
  return row?.total ?? 0;
}
