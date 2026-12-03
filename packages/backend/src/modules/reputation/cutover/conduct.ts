import type postgres from 'postgres';

import { CONDUCT_POLICY } from '../conduct/policy';
import { sha256OfText } from './rows';

/**
 * Oxy Trust's identity bindings and consequences, moved in the same snapshot and
 * batch as the ledger.
 *
 * Each Oxy row travels as the JSON PostgreSQL itself renders (`to_jsonb`, in UTC)
 * and is stored VERBATIM beside the mapped columns, so "nothing was lost" is a
 * comparison of two documents, and the mapped columns are checked against the
 * document they came from.
 */

type Queryable = postgres.Sql | postgres.TransactionSql;

/** One source row: its id and the whole row as JSON text. */
export interface Document {
  readonly id: string;
  readonly doc: string;
}

export interface ConductExport {
  readonly bindings: readonly Document[];
  /** `{ "effect": moderation_effects row, "strike": conduct_strikes row or null }`. */
  readonly effects: readonly Document[];
  /** What the source holds that is checked or reported, and not moved. */
  readonly source: SourceFacts;
}

export interface SourcePolicy {
  readonly policy_version: string;
  readonly repetition_multipliers: readonly number[];
  readonly repetition_window_days: number;
  readonly multi_finding_secondary_share: number;
  readonly multi_finding_cap: number;
  readonly severity_rules: readonly {
    severity: string;
    risk_points: number;
    risk_expiry_days: number | null;
  }[];
  readonly thresholds: readonly { standing: string; min_risk: number }[];
}

export interface SourceFacts {
  readonly policies: readonly SourcePolicy[];
  readonly orphanStrikes: number;
  readonly reporterProfiles: number;
  readonly reviewerProfiles: number;
  readonly applicationsAllowedGlobalEffects: number;
}

export async function readSourceConduct(tx: Queryable): Promise<ConductExport> {
  await tx`set local timezone = 'UTC'`;
  const bindings = await tx<Document[]>`
    select id, to_jsonb(b)::text as doc from identity_bindings b order by id`;
  const effects = await tx<Document[]>`
    select e.id, jsonb_build_object('effect', to_jsonb(e), 'strike', to_jsonb(s))::text as doc
    from moderation_effects e left join conduct_strikes s on s.id = e.strike_id
    order by e.id`;
  const policies = await tx<SourcePolicy[]>`
    select p.policy_version, p.repetition_multipliers, p.repetition_window_days,
      p.multi_finding_secondary_share, p.multi_finding_cap,
      (select coalesce(json_agg(json_build_object('severity', r.severity,
         'risk_points', r.risk_points, 'risk_expiry_days', r.risk_expiry_days)), '[]')
       from moderation_policy_severity_rules r where r.policy_id = p.id) as severity_rules,
      (select coalesce(json_agg(json_build_object('standing', t.standing, 'min_risk', t.min_risk)), '[]')
       from moderation_policy_standing_thresholds t where t.policy_id = p.id) as thresholds
    from moderation_policies p order by p.policy_version`;
  const [counts] = await tx<Omit<SourceFacts, 'policies'>[]>`
    select
      (select count(*)::int from conduct_strikes s
        where not exists (select 1 from moderation_effects e where e.strike_id = s.id)) as "orphanStrikes",
      (select count(*)::int from reporter_reputation_profiles) as "reporterProfiles",
      (select count(*)::int from reviewer_reputation_profiles) as "reviewerProfiles",
      (select count(*)::int from application_moderation_trust
        where global_reputation_effects_allowed) as "applicationsAllowedGlobalEffects"`;
  /* v8 ignore next -- a select of scalar subqueries always returns one row. */
  if (!counts) throw new Error('The source returned no conduct counts.');
  return { bindings, effects, source: { policies, ...counts } };
}

/** SHA-256 of the documents in id order, as PostgreSQL normalises them. */
export function digestOfDocuments(documents: readonly Document[]): string {
  return sha256OfText(
    [...documents]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((row) => `${row.id}\t${row.doc}\n`)
      .join(''),
  );
}

type Json = Record<string, unknown>;
const parse = (doc: string): Json => JSON.parse(doc) as Json;

export interface EffectDocument {
  readonly effect: Json;
  readonly strike: Json | null;
}
export const effectDocument = (row: Document): EffectDocument =>
  parse(row.doc) as unknown as EffectDocument;

function samePolicy(stored: SourcePolicy): boolean {
  const rules = CONDUCT_POLICY.severityRisk.every((mine) =>
    stored.severity_rules.some(
      (theirs) =>
        theirs.severity === mine.severity &&
        Number(theirs.risk_points) === mine.riskPoints &&
        theirs.risk_expiry_days === mine.riskExpiryDays,
    ),
  );
  const thresholds = CONDUCT_POLICY.standingThresholds.every((mine) =>
    stored.thresholds.some(
      (theirs) => theirs.standing === mine.standing && Number(theirs.min_risk) === mine.minRisk,
    ),
  );
  return (
    rules &&
    thresholds &&
    stored.severity_rules.length === CONDUCT_POLICY.severityRisk.length &&
    stored.thresholds.length === CONDUCT_POLICY.standingThresholds.length &&
    JSON.stringify(stored.repetition_multipliers.map(Number)) ===
      JSON.stringify(CONDUCT_POLICY.repetitionMultipliers) &&
    stored.repetition_window_days === CONDUCT_POLICY.repetitionWindowDays &&
    Number(stored.multi_finding_secondary_share) === CONDUCT_POLICY.multiFindingSecondaryShare &&
    Number(stored.multi_finding_cap) === CONDUCT_POLICY.multiFindingCap
  );
}

export interface ConductFindings {
  readonly blocking: readonly string[];
  readonly info: Readonly<Record<string, number>>;
}

/** What stops the move, given the ledger ids the same export carries. */
export function inspectConduct(
  exported: ConductExport,
  ledgerIds: ReadonlySet<string>,
): ConductFindings {
  const blocking: string[] = [];
  const { source } = exported;
  for (const policy of source.policies) {
    if (policy.policy_version !== CONDUCT_POLICY.version || !samePolicy(policy)) {
      blocking.push(
        `policy ${policy.policy_version}: differs from the policy this service applies`,
      );
    }
  }
  if (source.orphanStrikes > 0) {
    blocking.push(`${source.orphanStrikes} strikes belong to no effect`);
  }
  if (source.reporterProfiles > 0 || source.reviewerProfiles > 0) {
    blocking.push(
      'reporter or reviewer reputation profiles hold rows, and nothing here takes them',
    );
  }
  for (const row of exported.effects) {
    const { effect, strike } = effectDocument(row);
    const where = `effect ${row.id}`;
    if (!ledgerIds.has(String(effect.transaction_id))) {
      blocking.push(`${where}: its ledger row is not in the export`);
    }
    const reversal = effect.reversal_transaction_id;
    if (reversal !== null && !ledgerIds.has(String(reversal))) {
      blocking.push(`${where}: its reversal row is not in the export`);
    }
    if (effect.policy_version_oxy_conduct !== CONDUCT_POLICY.version) {
      blocking.push(`${where}: decided under another conduct policy`);
    }
    if (
      strike !== null &&
      (strike.user_id !== effect.principal_id ||
        strike.incident_id !== effect.incident_id ||
        Number(strike.risk_points) !== Number(effect.active_risk))
    ) {
      blocking.push(`${where}: disagrees with its strike`);
    }
  }
  return {
    blocking,
    info: {
      bindings: exported.bindings.length,
      effects: exported.effects.length,
      /** Not moved: this service's application standing decides, set by Trust & Safety. */
      applicationsAllowedGlobalEffectsInSource: source.applicationsAllowedGlobalEffects,
    },
  };
}

const CHUNK = 500;

/** The mapped target row for one source binding. */
function bindingRow(row: Document, batch: string, applications: ReadonlyMap<string, string>) {
  const source = parse(row.doc);
  return {
    id: row.id,
    application_id: applications.get(String(source.application_id)) ?? null,
    user_id: source.user_id,
    binding_type: source.binding_type,
    status: source.status,
    verified_at: source.verified_at,
    revoked_at: source.revoked_at,
    origin: 'oxy_import',
    import_batch: batch,
    legacy: source,
    created_at: source.created_at,
    updated_at: source.updated_at,
  };
}

function effectRow(row: Document, batch: string, applications: ReadonlyMap<string, string>) {
  const document = effectDocument(row);
  const { effect, strike } = document;
  return {
    id: row.id,
    incident_id: effect.incident_id,
    case_id: effect.case_id,
    decision_id: effect.decision_id,
    decision_revision: effect.decision_revision,
    user_id: effect.principal_id,
    application_id: applications.get(String(effect.application_id)) ?? null,
    effect_type: effect.effect_type,
    status: effect.status,
    points: effect.points,
    active_risk: effect.active_risk,
    severity: effect.severity,
    family: effect.family,
    repetition_multiplier: effect.repetition_multiplier,
    multi_finding_multiplier: effect.multi_finding_multiplier,
    policy_version: effect.policy_version_oxy_conduct,
    transaction_id: effect.transaction_id,
    reversal_transaction_id: effect.reversal_transaction_id,
    reversal_reason: effect.reversal_reason,
    applied_at: effect.applied_at,
    reversed_at: effect.reversed_at,
    strike_status: strike?.status ?? null,
    risk_expires_at: strike?.expires_at ?? null,
    strike_resolved_at: strike?.resolved_at ?? null,
    origin: 'oxy_import',
    import_batch: batch,
    legacy: document,
    created_at: effect.created_at,
    updated_at: effect.updated_at,
  };
}

const targetDocuments = {
  bindings: (db: Queryable, ids: readonly string[]) => db<Document[]>`
    select id, legacy::text as doc from reputation_identity_bindings
    where id = any(${ids as string[]}) and legacy is not null`,
  effects: (db: Queryable, ids: readonly string[]) => db<Document[]>`
    select id, legacy::text as doc from reputation_conduct_effects
    where id = any(${ids as string[]}) and legacy is not null`,
};

/** Ids whose stored document is missing or differs from the export's. */
export async function conductDifferences(
  db: Queryable,
  exported: ConductExport,
): Promise<{ missing: string[]; divergent: string[] }> {
  const missing: string[] = [];
  const divergent: string[] = [];
  for (const kind of ['bindings', 'effects'] as const) {
    const documents = exported[kind];
    if (documents.length === 0) continue;
    const stored = new Map(
      (
        await targetDocuments[kind](
          db,
          documents.map((row) => row.id),
        )
      ).map((row) => [row.id, row.doc]),
    );
    for (const row of documents) {
      const found = stored.get(row.id);
      if (found === undefined) missing.push(row.id);
      else if (found !== row.doc) divergent.push(row.id);
    }
  }
  return { missing, divergent };
}

/**
 * Moved rows whose mapped columns do not say what their document says. Compared by
 * the database, so a driver cannot round both sides into agreeing.
 */
export async function mappingMismatches(db: Queryable, exported: ConductExport): Promise<string[]> {
  const effects = await db<{ id: string }[]>`
    select id from reputation_conduct_effects
    where id = any(${exported.effects.map((row) => row.id)}) and (
      user_id is distinct from legacy->'effect'->>'principal_id'
      or points is distinct from (legacy->'effect'->>'points')::numeric(12,2)
      or active_risk is distinct from (legacy->'effect'->>'active_risk')::float8
      or transaction_id is distinct from legacy->'effect'->>'transaction_id'
      or applied_at is distinct from (legacy->'effect'->>'applied_at')::timestamptz
      or (status = 'applied' and strike_status is distinct from legacy->'strike'->>'status')
      or risk_expires_at is distinct from (legacy->'strike'->>'expires_at')::timestamptz)`;
  const bindings = await db<{ id: string }[]>`
    select id from reputation_identity_bindings
    where id = any(${exported.bindings.map((row) => row.id)}) and (
      user_id is distinct from legacy->>'user_id'
      or status is distinct from legacy->>'status'
      or verified_at is distinct from (legacy->>'verified_at')::timestamptz)`;
  return [...effects, ...bindings].map((row) => row.id);
}

/** Insert what is missing. Runs inside the ledger import's transaction, after the ledger. */
export async function importConduct(
  tx: postgres.TransactionSql,
  exported: ConductExport,
  batch: string,
  applications: ReadonlyMap<string, string>,
): Promise<{ bindings: number; effects: number }> {
  const inserted = { bindings: 0, effects: 0 };
  const plan = [
    ['bindings', 'reputation_identity_bindings', bindingRow],
    ['effects', 'reputation_conduct_effects', effectRow],
  ] as const;
  for (const [kind, table, mapped] of plan) {
    for (let from = 0; from < exported[kind].length; from += CHUNK) {
      const rows = exported[kind]
        .slice(from, from + CHUNK)
        .map((row) => mapped(row, batch, applications));
      const columns = Object.keys(rows[0] as object).join(', ');
      // As one JSON document, so timestamps keep their microseconds.
      const written = await tx`
        insert into ${tx(table)} (${tx.unsafe(columns)})
        select ${tx.unsafe(columns)}
        from jsonb_populate_recordset(null::${tx(table)}, ${tx.json(rows as never)})
        on conflict (id) do nothing returning id`;
      inserted[kind] += written.length;
    }
  }
  return inserted;
}

export async function rollbackConduct(
  db: Queryable,
  batch: string,
  confirm: boolean,
): Promise<{ bindings: number; effects: number }> {
  if (!confirm) {
    const [counts] = await db<{ bindings: number; effects: number }[]>`
      select
        (select count(*)::int from reputation_identity_bindings where import_batch = ${batch}) as bindings,
        (select count(*)::int from reputation_conduct_effects where import_batch = ${batch}) as effects`;
    return { bindings: counts?.bindings ?? 0, effects: counts?.effects ?? 0 };
  }
  // Effects first: deleting their ledger rows would cascade them away uncounted.
  const effects =
    await db`delete from reputation_conduct_effects where import_batch = ${batch} returning id`;
  const bindings =
    await db`delete from reputation_identity_bindings where import_batch = ${batch} returning id`;
  return { bindings: bindings.length, effects: effects.length };
}
