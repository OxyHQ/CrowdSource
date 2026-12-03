import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type postgres from 'postgres';

import { deriveBalance, type LedgerLine } from '../balance';
import { toCenti } from '../points';
import { BASELINE_CATALOG, LEGACY_CATALOG_VERSION } from '../catalog';
import { deriveConduct, type StrikeLine } from '../conduct/standing';
import {
  conductDifferences,
  effectDocument,
  importConduct,
  inspectConduct,
  mappingMismatches,
  readSourceConduct,
  rollbackConduct,
  type ConductExport,
  type SourceFacts,
} from './conduct';
import {
  civicDifferences,
  importCivic,
  inspectCivic,
  readSourceCivic,
  rollbackCivic,
  type CivicExport,
} from './civic';
import { digestOfDocuments, type Document } from './documents';
import { holdEligibility, nothingMayMove, selectMovable, type RegionCounts } from './region';
import {
  canonicalLine,
  digestOfRows,
  opaque,
  sha256OfText,
  utcMicros,
  type MovedRow,
} from './rows';

/**
 * The reputation cutover: Oxy Trust's ledger into this service, losslessly and
 * reversibly (`docs/runbooks/reputation-cutover.md`).
 *
 * Freeze, export, import, reconcile, per the repository's rule for any data
 * move, never an in-place guess:
 *
 *  - **export** reads Oxy Trust in one read-only `REPEATABLE READ` transaction, so
 *    the files are one consistent snapshot, and writes a manifest of counts and
 *    SHA-256 digests.
 *  - **import** verifies the files against the manifest, maps each application,
 *    writes every row under its own id with its own timestamps, recomputes the
 *    balances, and then RE-READS what it wrote and compares it to the manifest
 *    BEFORE committing. A mismatch rolls the whole import back. While the EU/EEA
 *    is closed it moves only what is about people known to live outside it, and
 *    reconcile compares exactly that part (`region.ts`).
 *  - **reconcile** is the same comparison against a committed target, plus a
 *    check that this service's balance derivation reproduces Oxy's own balances
 *    from the same rows.
 *  - **rollback** removes exactly what an import added, by its batch.
 *
 * It is idempotent: a row is inserted `ON CONFLICT (id) DO NOTHING`, an existing
 * row is compared rather than trusted, and running the import twice, or again
 * later for a delta, changes nothing it already moved.
 *
 * Nothing here prints an Oxy account id, a database URL or a row's content: the
 * output is counts, digests, ledger row ids and shortened hashes.
 */

type Sql = postgres.Sql;
/** Either the connection or a transaction on it: every read and write below works on both. */
type Queryable = postgres.Sql | postgres.TransactionSql;

const FORMAT = 'crowdsource.reputation-cutover/3';
const TRANSACTIONS_FILE = 'reputation_transactions.ndjson';
const VERIFIED_FILE = 'verified_subjects.ndjson';
const BALANCES_FILE = 'reputation_balances.ndjson';
const BINDINGS_FILE = 'identity_bindings.ndjson';
const EFFECTS_FILE = 'moderation_effects.ndjson';
const SOURCE_FILE = 'conduct_source.json';
const VOUCHES_FILE = 'personhood_vouches.ndjson';
const CIVIC_HISTORY_FILE = 'civic_history.ndjson';
const CIVIC_SOURCE_FILE = 'civic_source.json';
const MANIFEST_FILE = 'manifest.json';
const CHUNK = 500;
/** A mismatch report lists at most this many ids, so one bad run is not a wall of text. */
const REPORT_LIMIT = 20;

/** What Oxy's own balance said about one person, for the derivation check. */
interface SourceBalance {
  readonly user_id: string;
  readonly total: string;
  readonly positive: string;
  readonly negative: string;
  readonly breakdown_content: string;
  readonly breakdown_social: string;
  readonly breakdown_trust: string;
  readonly breakdown_moderation: string;
  readonly breakdown_physical: string;
  readonly breakdown_penalties: string;
  readonly trust_tier: string;
  readonly conduct_active_risk: string;
}

export interface Manifest {
  readonly format: typeof FORMAT;
  readonly exportedAt: string;
  readonly counts: {
    readonly transactions: number;
    readonly verifiedSubjects: number;
    readonly balances: number;
    readonly subjects: number;
    readonly bindings: number;
    readonly effects: number;
    readonly vouches: number;
    readonly civicHistory: number;
  };
  readonly vouchesDigest: string;
  readonly civicHistoryDigest: string;
  /** Digests over the moved bindings and effects, as PostgreSQL renders them. */
  readonly bindingsDigest: string;
  readonly effectsDigest: string;
  /** Sum of every row's points, in hundredths: a second, independent total. */
  readonly pointsSumCenti: number;
  readonly byRule: Readonly<Record<string, number>>;
  /** Digest over the canonical lines (see `rows.ts`). What import and reconcile compare to. */
  readonly canonicalDigest: string;
  /** Digests of the files' bytes, so a file altered in transit is caught before it is read. */
  readonly files: Readonly<Record<string, string>>;
}

/* -------------------------------------------------------------------------- */
/*  export                                                                    */
/* -------------------------------------------------------------------------- */

const SOURCE_ROWS = (sql: Queryable) => sql<MovedRow[]>`
  select
    id, user_id, points::text as points, action_type as rule_id, category,
    application_id, credential_id, source_action_id as source_event_id, source_action_type,
    target_entity_id, target_entity_type, status, reversed_transaction_id, reason,
    metadata::text as metadata, created_by_user_id, reviewed_by_user_id,
    ${sql.unsafe(utcMicros('reviewed_at'))} as reviewed_at, caused_by, depth,
    ${sql.unsafe(utcMicros('created_at'))} as created_at,
    ${sql.unsafe(utcMicros('updated_at'))} as updated_at
  from reputation_transactions
  order by id`;

function ndjson(rows: readonly unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length > 0 ? '\n' : '');
}

/**
 * Write the export. `source` must be a connection to Oxy Trust's database; it is
 * only ever read from, inside a `READ ONLY` transaction.
 */
export async function exportFromSource(
  source: Sql,
  outDir: string,
  now: Date = new Date(),
): Promise<Manifest> {
  const { rows, verified, balances, conduct, civic } = await source.begin(
    'isolation level repeatable read read only',
    async (tx) => {
      // First: it pins the session to UTC, which the documents are rendered in.
      const conductRows = await readSourceConduct(tx);
      const civicRows = await readSourceCivic(tx);
      const ledger = await SOURCE_ROWS(tx);
      const people = [...new Set(ledger.map((row) => row.user_id))];
      // Verification is Oxy's statement about the account, and the tier's second
      // clause. Only for people the ledger or a balance names; nobody else is relevant.
      const verifiedRows =
        people.length === 0
          ? []
          : await tx<{ user_id: string }[]>`
            select id as user_id from users where verified = true and id = any(${people})
            order by id`;
      const balanceRows = await tx<SourceBalance[]>`
      select user_id, total::text, positive::text, negative::text, breakdown_content::text,
             breakdown_social::text, breakdown_trust::text, breakdown_moderation::text,
             breakdown_physical::text, breakdown_penalties::text, trust_tier,
             conduct_active_risk::text
      from reputation_balances order by user_id`;
      return {
        rows: ledger,
        verified: verifiedRows,
        balances: balanceRows,
        conduct: conductRows,
        civic: civicRows,
      };
    },
  );

  await mkdir(outDir, { recursive: true, mode: 0o700 });
  const bodies = {
    [TRANSACTIONS_FILE]: ndjson(rows),
    [VERIFIED_FILE]: ndjson(verified),
    [BALANCES_FILE]: ndjson(balances),
    [BINDINGS_FILE]: ndjson(conduct.bindings),
    [EFFECTS_FILE]: ndjson(conduct.effects),
    [SOURCE_FILE]: `${JSON.stringify(conduct.source)}\n`,
    [VOUCHES_FILE]: ndjson(civic.vouches),
    [CIVIC_HISTORY_FILE]: ndjson(civic.history),
    [CIVIC_SOURCE_FILE]: `${JSON.stringify({ openValidationRequests: civic.openValidationRequests })}\n`,
  };
  for (const [name, body] of Object.entries(bodies)) {
    await writeFile(path.join(outDir, name), body, { mode: 0o600 });
  }

  const byRule: Record<string, number> = {};
  let pointsSumCenti = 0;
  for (const row of rows) {
    byRule[row.rule_id] = (byRule[row.rule_id] ?? 0) + 1;
    pointsSumCenti += toCenti(Number(row.points));
  }
  const manifest: Manifest = {
    format: FORMAT,
    exportedAt: now.toISOString(),
    counts: {
      transactions: rows.length,
      verifiedSubjects: verified.length,
      balances: balances.length,
      subjects: new Set(rows.map((row) => row.user_id)).size,
      bindings: conduct.bindings.length,
      effects: conduct.effects.length,
      vouches: civic.vouches.length,
      civicHistory: civic.history.length,
    },
    vouchesDigest: digestOfDocuments(civic.vouches),
    civicHistoryDigest: digestOfDocuments(civic.history),
    bindingsDigest: digestOfDocuments(conduct.bindings),
    effectsDigest: digestOfDocuments(conduct.effects),
    pointsSumCenti,
    byRule,
    canonicalDigest: digestOfRows(rows),
    files: Object.fromEntries(
      Object.entries(bodies).map(([name, body]) => [name, sha256OfText(body)]),
    ),
  };
  await writeFile(path.join(outDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
  });
  return manifest;
}

/* -------------------------------------------------------------------------- */
/*  reading an export                                                         */
/* -------------------------------------------------------------------------- */

export interface Export {
  readonly manifest: Manifest;
  readonly rows: readonly MovedRow[];
  readonly verified: readonly string[];
  readonly balances: readonly SourceBalance[];
  readonly conduct: ConductExport;
  readonly civic: CivicExport;
}

async function readLines<T>(directory: string, name: string): Promise<T[]> {
  const text = await readFile(path.join(directory, name), 'utf8');
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T);
}

/**
 * Read an export and refuse it unless it is exactly what its manifest says: every
 * file's bytes, every count, the points sum and the canonical digest. An export
 * that was truncated, edited or mixed with another run never reaches a database.
 */
export async function readExport(directory: string): Promise<Export> {
  const manifest = JSON.parse(
    await readFile(path.join(directory, MANIFEST_FILE), 'utf8'),
  ) as Manifest;
  if (manifest.format !== FORMAT) throw new Error('This is not a reputation cutover export.');

  for (const [name, expected] of Object.entries(manifest.files)) {
    const actual = sha256OfText(await readFile(path.join(directory, name), 'utf8'));
    if (actual !== expected) throw new Error(`${name} does not match the manifest's digest.`);
  }
  const rows = await readLines<MovedRow>(directory, TRANSACTIONS_FILE);
  const verified = (await readLines<{ user_id: string }>(directory, VERIFIED_FILE)).map(
    (row) => row.user_id,
  );
  const balances = await readLines<SourceBalance>(directory, BALANCES_FILE);
  const conduct: ConductExport = {
    bindings: await readLines<Document>(directory, BINDINGS_FILE),
    effects: await readLines<Document>(directory, EFFECTS_FILE),
    source: JSON.parse(await readFile(path.join(directory, SOURCE_FILE), 'utf8')) as SourceFacts,
  };

  const civicSource = JSON.parse(
    await readFile(path.join(directory, CIVIC_SOURCE_FILE), 'utf8'),
  ) as { openValidationRequests: number };
  const civic: CivicExport = {
    vouches: await readLines<Document>(directory, VOUCHES_FILE),
    history: await readLines<Document>(directory, CIVIC_HISTORY_FILE),
    openValidationRequests: civicSource.openValidationRequests,
  };

  const problems: string[] = [];
  if (rows.length !== manifest.counts.transactions) problems.push('transaction count');
  if (verified.length !== manifest.counts.verifiedSubjects) problems.push('verified count');
  if (balances.length !== manifest.counts.balances) problems.push('balance count');
  if (rows.reduce((sum, row) => sum + toCenti(Number(row.points)), 0) !== manifest.pointsSumCenti) {
    problems.push('points sum');
  }
  if (digestOfRows(rows) !== manifest.canonicalDigest) problems.push('canonical digest');
  if (conduct.bindings.length !== manifest.counts.bindings) problems.push('binding count');
  if (conduct.effects.length !== manifest.counts.effects) problems.push('effect count');
  if (digestOfDocuments(conduct.bindings) !== manifest.bindingsDigest) {
    problems.push('binding digest');
  }
  if (digestOfDocuments(conduct.effects) !== manifest.effectsDigest) problems.push('effect digest');
  if (
    civic.vouches.length !== manifest.counts.vouches ||
    digestOfDocuments(civic.vouches) !== manifest.vouchesDigest
  ) {
    problems.push('vouches');
  }
  if (
    civic.history.length !== manifest.counts.civicHistory ||
    digestOfDocuments(civic.history) !== manifest.civicHistoryDigest
  ) {
    problems.push('civic history');
  }
  if (problems.length > 0) {
    throw new Error(`The export disagrees with its manifest: ${problems.join(', ')}.`);
  }
  return { manifest, rows, verified, balances, conduct, civic };
}

/* -------------------------------------------------------------------------- */
/*  the target                                                                */
/* -------------------------------------------------------------------------- */

/** `--target-database` must name the database the connection is actually on. */
export async function assertTargetDatabase(target: Sql, expected: string): Promise<void> {
  const [row] = await target<{ name: string }[]>`select current_database() as name`;
  if (row?.name !== expected) {
    throw new Error(
      `--target-database=${expected} does not match the connected database; refusing to write.`,
    );
  }
}

/** Oxy application id to this service's, for every application bound to one. */
async function applicationMap(target: Queryable): Promise<ReadonlyMap<string, string>> {
  const rows = await target<{ oxy: string; mine: string }[]>`
    select oxy_application_id as oxy, application_id as mine
    from applications where oxy_application_id is not null`;
  return new Map(rows.map((row) => [row.oxy, row.mine]));
}

/** The target's rows for these ids, projected into Oxy's terms. */
async function targetRows(target: Queryable, ids: readonly string[]): Promise<MovedRow[]> {
  const found: MovedRow[] = [];
  for (let from = 0; from < ids.length; from += 5_000) {
    const slice = ids.slice(from, from + 5_000);
    found.push(
      ...(await target<MovedRow[]>`
        select
          id, user_id, points::text as points, rule_id, category,
          coalesce(legacy_application_id, application_id) as application_id,
          coalesce(legacy_credential_id, credential_id) as credential_id,
          source_event_id, source_action_type, target_entity_id, target_entity_type, status,
          reversed_transaction_id, reason, metadata::text as metadata, created_by_user_id,
          reviewed_by_user_id, ${target.unsafe(utcMicros('reviewed_at'))} as reviewed_at,
          caused_by, depth, ${target.unsafe(utcMicros('created_at'))} as created_at,
          ${target.unsafe(utcMicros('updated_at'))} as updated_at
        from reputation_transactions where id = any(${slice})`),
    );
  }
  return found;
}

/* -------------------------------------------------------------------------- */
/*  checking an export before it is written                                   */
/* -------------------------------------------------------------------------- */

export interface Findings {
  /** Rows the target cannot hold as they are. Any one of these stops the import. */
  readonly blocking: readonly string[];
  /** Facts worth knowing. They stop nothing and are reported. */
  readonly info: Readonly<Record<string, number | string[]>>;
  /** Source application ids with no bound application here, and how many rows use each (shortened). */
  readonly unmappedApplications: Readonly<Record<string, number>>;
}

const CATEGORIES = new Set([
  'content',
  'social',
  'trust',
  'moderation',
  'physical',
  'penalty',
  'other',
]);
const STATUSES = new Set(['active', 'reversed']);

export function inspectExport(
  exported: Export,
  applications: ReadonlyMap<string, string>,
): Findings {
  const blocking: string[] = [];
  const unmapped: Record<string, number> = {};
  const catalog = new Map(BASELINE_CATALOG.rules.map((rule) => [rule.ruleId, rule]));
  let pointsDifferFromCatalog = 0;
  const unpricedRules = new Set<string>();
  let reversals = 0;
  let legacyDeductions = 0;

  const ids = new Set(exported.rows.map((row) => row.id));
  for (const row of exported.rows) {
    const where = `row ${row.id}`;
    const points = Number(row.points);
    if (!Number.isInteger(points)) blocking.push(`${where}: points are not whole`);
    if (!CATEGORIES.has(row.category)) blocking.push(`${where}: unknown category`);
    if (!STATUSES.has(row.status)) blocking.push(`${where}: unknown status`);
    if (row.reason === null || row.reason === '') blocking.push(`${where}: no reason`);
    if (row.reversed_transaction_id !== null) {
      reversals += 1;
      if (row.reversed_transaction_id === row.id) blocking.push(`${where}: reverses itself`);
      if (!ids.has(row.reversed_transaction_id))
        blocking.push(`${where}: reverses a row not in the export`);
    }
    if (points < 0) legacyDeductions += 1;
    const rule = catalog.get(row.rule_id);
    if (!rule) unpricedRules.add(row.rule_id);
    else if (rule.points !== points && row.reversed_transaction_id === null)
      pointsDifferFromCatalog += 1;
    if (row.application_id !== null && !applications.has(row.application_id)) {
      const key = opaque(row.application_id);
      unmapped[key] = (unmapped[key] ?? 0) + 1;
    }
  }
  const conduct = inspectConduct(exported.conduct, ids);
  const civic = inspectCivic(exported.civic);
  return {
    blocking: [...blocking, ...conduct.blocking, ...civic.blocking],
    unmappedApplications: unmapped,
    info: {
      ...conduct.info,
      ...civic.info,
      reversals,
      /** Deductions Oxy wrote before the jury rule: moved as they are, never re-judged. */
      legacyDeductions,
      /** Moved rows whose figure differs from catalog v4's. Their own points stand. */
      pointsDifferFromCatalog,
      unpricedRules: [...unpricedRules].sort(),
    },
  };
}

/* -------------------------------------------------------------------------- */
/*  import                                                                    */
/* -------------------------------------------------------------------------- */

export interface ImportOptions {
  readonly batch: string;
  readonly dryRun: boolean;
  /** Move rows whose application has no binding here, keeping Oxy's id in `legacy_application_id`. */
  readonly allowUnmappedApplications: boolean;
  readonly now?: Date;
}

export interface ImportReport {
  readonly dryRun: boolean;
  readonly batch: string;
  readonly total: number;
  readonly inserted: number;
  readonly alreadyPresent: number;
  /** What the region gate let this run move, and what it left in Oxy. */
  readonly region: RegionCounts;
  /** Who it covered, to scope the reconcile that follows. A `Set` serialises empty. */
  readonly moved: ReadonlySet<string>;
  /** Rows already present whose content DIFFERS from the export: never overwritten, always reported. */
  readonly divergent: readonly string[];
  readonly verifiedSubjects: number;
  readonly balancesRecomputed: number;
  /** Bindings and effects this run inserted. */
  readonly conduct: { readonly bindings: number; readonly effects: number };
  readonly civic: { readonly vouches: number; readonly history: number };
  readonly findings: Findings;
  readonly verification: { readonly digestMatches: boolean; readonly countMatches: boolean };
}

function insertable(
  row: MovedRow,
  batch: string,
  applications: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const mapped =
    row.application_id === null ? null : (applications.get(row.application_id) ?? null);
  return {
    id: row.id,
    user_id: row.user_id,
    points: Number(row.points),
    rule_id: row.rule_id,
    rules_version: LEGACY_CATALOG_VERSION,
    category: row.category,
    application_id: mapped,
    // A credential of Oxy's is not one this service issued: kept as provenance only.
    credential_id: null,
    source_event_id: row.source_event_id,
    source_action_type: row.source_action_type,
    target_entity_id: row.target_entity_id,
    target_entity_type: row.target_entity_type,
    status: row.status,
    reversed_transaction_id: row.reversed_transaction_id,
    reason: row.reason,
    // Parsed, so it lands as a jsonb OBJECT and not as a jsonb string holding JSON.
    metadata: row.metadata === null ? null : (JSON.parse(row.metadata) as unknown),
    created_by_user_id: row.created_by_user_id,
    reviewed_by_user_id: row.reviewed_by_user_id,
    reviewed_at: row.reviewed_at,
    caused_by: row.caused_by,
    depth: row.depth,
    origin: 'oxy_import',
    import_batch: batch,
    legacy_application_id: row.application_id,
    legacy_credential_id: row.credential_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const INSERT_COLUMNS = [
  'id',
  'user_id',
  'points',
  'rule_id',
  'rules_version',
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
  'origin',
  'import_batch',
  'legacy_application_id',
  'legacy_credential_id',
  'created_at',
  'updated_at',
] as const;

/**
 * Recompute and write the balances of `userIds` from the target's own ledger.
 * The SAME `deriveBalance` the service uses, so the balance a cutover leaves is
 * the one the service would have written.
 */
export async function recomputeBalances(
  tx: Queryable,
  userIds: readonly string[],
  now: Date,
): Promise<number> {
  let written = 0;
  for (let from = 0; from < userIds.length; from += CHUNK) {
    const slice = userIds.slice(from, from + CHUNK);
    const lines = await tx<
      (Omit<LedgerLine, 'createdAt'> & { user_id: string; created_at: Date })[]
    >`
      select id, user_id, points::float8 as points, rule_id as "ruleId", category, status,
             source_action_type as "sourceActionType",
             reversed_transaction_id as "reversedTransactionId", created_at,
             expires_at as "expiresAt"
      from reputation_transactions where user_id = any(${slice})`;
    const verified = new Set(
      (
        await tx<{ user_id: string }[]>`
          select user_id from reputation_subjects where verified and user_id = any(${slice})`
      ).map((row) => row.user_id),
    );
    const strikes = await tx<(StrikeLine & { user_id: string })[]>`
      select user_id, strike_status as "strikeStatus", active_risk as "activeRisk",
             risk_expires_at as "riskExpiresAt"
      from reputation_conduct_effects where user_id = any(${slice})`;
    const byUser = new Map<string, LedgerLine[]>();
    for (const line of lines) {
      const list = byUser.get(line.user_id) ?? [];
      list.push({ ...line, createdAt: line.created_at });
      byUser.set(line.user_id, list);
    }
    for (const userId of slice) {
      const snapshot = deriveBalance(
        byUser.get(userId) ?? [],
        verified.has(userId),
        now,
        strikes.filter((strike) => strike.user_id === userId),
      );
      await tx`
        insert into reputation_balances (
          user_id, total, positive, negative, breakdown_content, breakdown_social,
          breakdown_trust, breakdown_moderation, breakdown_physical, breakdown_penalties,
          trust_tier, influence_default_weight, influence_report_weight,
          influence_moderation_weight, influence_ranking_feedback_weight,
          reliability_accurate_reports, reliability_rejected_reports,
          reliability_report_accuracy_score, reliability_abuse_score, last_transaction_id,
          next_expiry_at, recalculated_at, conduct_standing, conduct_active_risk,
          conduct_active_strikes, conduct_next_expiry_at
        ) values (
          ${userId}, ${snapshot.total}, ${snapshot.positive}, ${snapshot.negative},
          ${snapshot.breakdownContent}, ${snapshot.breakdownSocial}, ${snapshot.breakdownTrust},
          ${snapshot.breakdownModeration}, ${snapshot.breakdownPhysical},
          ${snapshot.breakdownPenalties}, ${snapshot.trustTier}, ${snapshot.influenceDefaultWeight},
          ${snapshot.influenceReportWeight}, ${snapshot.influenceModerationWeight},
          ${snapshot.influenceRankingFeedbackWeight}, ${snapshot.reliabilityAccurateReports},
          ${snapshot.reliabilityRejectedReports}, ${snapshot.reliabilityReportAccuracyScore},
          ${snapshot.reliabilityAbuseScore}, ${snapshot.lastTransactionId}, ${snapshot.nextExpiryAt},
          ${snapshot.recalculatedAt}, ${snapshot.conductStanding}, ${snapshot.conductActiveRisk},
          ${snapshot.conductActiveStrikes}, ${snapshot.conductNextExpiryAt}
        )
        on conflict (user_id) do update set
          total = excluded.total, positive = excluded.positive, negative = excluded.negative,
          breakdown_content = excluded.breakdown_content, breakdown_social = excluded.breakdown_social,
          breakdown_trust = excluded.breakdown_trust, breakdown_moderation = excluded.breakdown_moderation,
          breakdown_physical = excluded.breakdown_physical, breakdown_penalties = excluded.breakdown_penalties,
          trust_tier = excluded.trust_tier,
          influence_default_weight = excluded.influence_default_weight,
          influence_report_weight = excluded.influence_report_weight,
          influence_moderation_weight = excluded.influence_moderation_weight,
          influence_ranking_feedback_weight = excluded.influence_ranking_feedback_weight,
          reliability_accurate_reports = excluded.reliability_accurate_reports,
          reliability_rejected_reports = excluded.reliability_rejected_reports,
          reliability_report_accuracy_score = excluded.reliability_report_accuracy_score,
          reliability_abuse_score = excluded.reliability_abuse_score,
          last_transaction_id = excluded.last_transaction_id,
          next_expiry_at = excluded.next_expiry_at,
          conduct_standing = excluded.conduct_standing,
          conduct_active_risk = excluded.conduct_active_risk,
          conduct_active_strikes = excluded.conduct_active_strikes,
          conduct_next_expiry_at = excluded.conduct_next_expiry_at,
          recalculated_at = excluded.recalculated_at, updated_at = now()`;
      written += 1;
    }
  }
  return written;
}

/**
 * Move an export into the target. With `dryRun` it reads and reports and writes
 * nothing. Otherwise everything happens in ONE transaction that verifies itself
 * before it commits.
 */
export async function importExport(
  target: Sql,
  whole: Export,
  options: ImportOptions,
): Promise<ImportReport> {
  const applications = await applicationMap(target);
  // Blocking is judged on the whole export; everything written, on the movable part.
  const everything = inspectExport(whole, applications);
  const { exported, counts: region, moved } = await selectMovable(target, whole);
  const findings: Findings = {
    ...everything,
    unmappedApplications: inspectExport(exported, applications).unmappedApplications,
  };
  const now = options.now ?? new Date();
  const ids = exported.rows.map((row) => row.id);

  const refuse = (reason: string): never => {
    throw new Error(`The import was refused: ${reason}`);
  };
  if (findings.blocking.length > 0) {
    refuse(
      `${findings.blocking.length} rows cannot be moved as they are (${findings.blocking.slice(0, REPORT_LIMIT).join('; ')}).`,
    );
  }
  const unmappedCount = Object.keys(findings.unmappedApplications).length;
  if (unmappedCount > 0 && !options.allowUnmappedApplications && !options.dryRun) {
    refuse(
      `${unmappedCount} Oxy applications have no application bound here. Bind them first, or pass --allow-unmapped-applications to keep Oxy's id in legacy_application_id with no application.`,
    );
  }

  // What is already there, compared rather than trusted.
  const existing = new Map((await targetRows(target, ids)).map((row) => [row.id, row]));
  const divergent = exported.rows
    .filter((row) => {
      const present = existing.get(row.id);
      return present !== undefined && canonicalLine(present) !== canonicalLine(row);
    })
    .map((row) => row.id);
  if (divergent.length > 0) {
    refuse(
      `${divergent.length} rows already in the target differ from the export (${divergent.slice(0, REPORT_LIMIT).join(', ')}). Nothing was written.`,
    );
  }
  const fresh = exported.rows.filter((row) => !existing.has(row.id));
  const conductBefore = await conductDifferences(target, exported.conduct);
  const civicBefore = await civicDifferences(target, exported.civic);
  if (civicBefore.divergent.length > 0) {
    refuse(
      `${civicBefore.divergent.length} civic rows already in the target differ from the export (${civicBefore.divergent.slice(0, REPORT_LIMIT).join(', ')}). Nothing was written.`,
    );
  }
  if (conductBefore.divergent.length > 0) {
    refuse(
      `${conductBefore.divergent.length} bindings or effects already in the target differ from the export (${conductBefore.divergent.slice(0, REPORT_LIMIT).join(', ')}). Nothing was written.`,
    );
  }

  if (nothingMayMove(region) && !options.dryRun) {
    refuse(
      `nothing in this export may move: ${region.notRegionEligible} people are not known to live outside the EEA, and the EU/EEA is not enabled. Nothing was written.`,
    );
  }

  if (options.dryRun) {
    return {
      region,
      moved,
      dryRun: true,
      batch: options.batch,
      total: exported.rows.length,
      inserted: 0,
      alreadyPresent: existing.size,
      divergent,
      verifiedSubjects: 0,
      balancesRecomputed: 0,
      conduct: { bindings: 0, effects: 0 },
      civic: { vouches: 0, history: 0 },
      findings,
      verification: { digestMatches: true, countMatches: true },
    };
  }

  return target.begin(async (tx) => {
    await holdEligibility(tx, exported);
    // Originals first: a reversal's foreign key names a row that must already exist.
    const ordered = [
      ...fresh.filter((row) => row.reversed_transaction_id === null),
      ...fresh.filter((row) => row.reversed_transaction_id !== null),
    ];
    let inserted = 0;
    for (let from = 0; from < ordered.length; from += CHUNK) {
      const slice = ordered
        .slice(from, from + CHUNK)
        .map((row) => insertable(row, options.batch, applications));
      // As ONE JSON document, populated by the server. A timestamp passed as a
      // driver parameter becomes a JavaScript Date on the way and loses its last
      // three digits; read out of JSON text by PostgreSQL itself, it keeps them.
      // The verification below is what proved this and would catch its return.
      const columns = INSERT_COLUMNS.join(', ');
      const written = await tx`
        insert into reputation_transactions (${tx.unsafe(columns)})
        select ${tx.unsafe(columns)}
        from jsonb_populate_recordset(null::reputation_transactions, ${tx.json(slice as never)})
        on conflict (id) do nothing returning id`;
      inserted += written.length;
    }

    let verifiedSubjects = 0;
    for (let from = 0; from < exported.verified.length; from += CHUNK) {
      const slice = exported.verified.slice(from, from + CHUNK).map((user_id) => ({
        user_id,
        verified: true,
        verified_source: 'oxy_import',
        import_batch: options.batch,
      }));
      const written = await tx`
        insert into reputation_subjects ${tx(slice, 'user_id', 'verified', 'verified_source', 'import_batch')}
        on conflict (user_id) do update set
          verified = true, verified_source = excluded.verified_source,
          import_batch = excluded.import_batch, updated_at = now()
        where reputation_subjects.verified = false
        returning user_id`;
      verifiedSubjects += written.length;
    }

    // After the ledger (effects reference it), before the balances (they read strikes).
    const conduct = await importConduct(tx, exported.conduct, options.batch, applications);
    const conductAfter = await conductDifferences(tx, exported.conduct);
    const unmappedColumns = await mappingMismatches(tx, exported.conduct);
    const wrong = [...conductAfter.missing, ...conductAfter.divergent, ...unmappedColumns];
    if (wrong.length > 0) {
      throw new Error(
        `The import did not reproduce the bindings and effects (${wrong.slice(0, REPORT_LIMIT).join(', ')}); rolled back.`,
      );
    }

    const civic = await importCivic(tx, exported.civic, options.batch);
    const civicAfter = await civicDifferences(tx, exported.civic);
    const civicWrong = [...civicAfter.missing, ...civicAfter.divergent];
    if (civicWrong.length > 0) {
      throw new Error(
        `The import did not reproduce the civic rows (${civicWrong.slice(0, REPORT_LIMIT).join(', ')}); rolled back.`,
      );
    }

    const people = [...new Set(exported.rows.map((row) => row.user_id))];
    const balancesRecomputed = await recomputeBalances(tx, people, now);

    // Verify BEFORE committing: what is in the target now, for every id the
    // export names, must be exactly the export. A mismatch throws and the whole
    // import rolls back, so a bad import never becomes a committed one.
    const after = await targetRows(tx, ids);
    const countMatches = after.length === exported.rows.length;
    const digestMatches = digestOfRows(after) === exported.manifest.canonicalDigest;
    if (!countMatches || !digestMatches) {
      const written = new Map(after.map((row) => [row.id, row]));
      const differing = exported.rows
        .filter((row) => {
          const found = written.get(row.id);
          return found === undefined || canonicalLine(found) !== canonicalLine(row);
        })
        .map((row) => row.id)
        .slice(0, REPORT_LIMIT);
      throw new Error(
        `The import did not reproduce the export (counts ${countMatches ? 'match' : 'differ'}, digest ${digestMatches ? 'matches' : 'differs'}; rows: ${differing.join(', ') || 'none'}); rolled back.`,
      );
    }

    return {
      region,
      moved,
      dryRun: false,
      batch: options.batch,
      total: exported.rows.length,
      inserted,
      alreadyPresent: existing.size,
      divergent,
      verifiedSubjects,
      balancesRecomputed,
      conduct,
      civic,
      findings,
      verification: { digestMatches, countMatches },
    };
  });
}

/* -------------------------------------------------------------------------- */
/*  reconcile                                                                 */
/* -------------------------------------------------------------------------- */

export interface ReconcileReport {
  readonly ok: boolean;
  /** Everything below is about the part this counts; the rest stays in Oxy. */
  readonly region: RegionCounts;
  readonly ledger: {
    readonly expected: number;
    readonly found: number;
    readonly digestMatches: boolean;
    readonly mismatchedRowIds: readonly string[];
  };
  /** The service's derivation, applied to Oxy's rows, against the balances Oxy itself stored. */
  readonly derivation: {
    readonly people: number;
    readonly hardMismatches: readonly string[];
    readonly tierDifferences: number;
    /** People whose active risk differs from Oxy's snapshot (a lapse since it was written). */
    readonly conductRiskDifferences: number;
  };
  /** Bindings and effects: nothing missing, changed or mapped wrong. */
  readonly conduct: { readonly expected: number; readonly mismatchedIds: readonly string[] };
  readonly civic: { readonly expected: number; readonly mismatchedIds: readonly string[] };
  /** The target's committed balances, for people with no row this service wrote since. */
  readonly target: { readonly compared: number; readonly mismatches: readonly string[] };
  readonly verifiedSubjects: { readonly expected: number; readonly found: number };
}

function money(value: string): number {
  return toCenti(Number(value));
}

interface Figures {
  readonly total: string;
  readonly positive: string;
  readonly negative: string;
}

const NO_BALANCE: Figures = { total: '0', positive: '0', negative: '0' };

/**
 * Compare a committed target to an export. The ledger comparison is a hard
 * requirement and so is the derivation check (it is what proves the balance a
 * person will see is the balance Oxy had); a tier or active risk that differs is
 * REPORTED rather than failed, because Oxy's snapshot can predate a strike's lapse.
 */
export async function reconcile(
  target: Sql,
  whole: Export,
  options: { readonly only?: ReadonlySet<string> } = {},
): Promise<ReconcileReport> {
  const { exported, counts: region } = await selectMovable(target, whole, options.only);
  const ids = exported.rows.map((row) => row.id);
  const found = await targetRows(target, ids);
  const foundById = new Map(found.map((row) => [row.id, row]));
  const mismatchedRowIds = exported.rows
    .filter((row) => {
      const present = foundById.get(row.id);
      return present === undefined || canonicalLine(present) !== canonicalLine(row);
    })
    .map((row) => row.id);
  const digestMatches = digestOfRows(found) === exported.manifest.canonicalDigest;

  // Derivation: Oxy's rows through this service's function against Oxy's own balances.
  const verified = new Set(exported.verified);
  const rowsByUser = new Map<string, LedgerLine[]>();
  for (const row of exported.rows) {
    const list = rowsByUser.get(row.user_id) ?? [];
    list.push({
      id: row.id,
      points: Number(row.points),
      ruleId: row.rule_id,
      category: row.category,
      status: row.status,
      sourceActionType: row.source_action_type,
      reversedTransactionId: row.reversed_transaction_id,
      createdAt: new Date(row.created_at),
    });
    rowsByUser.set(row.user_id, list);
  }
  const strikesByUser = new Map<string, StrikeLine[]>();
  for (const row of exported.conduct.effects) {
    const { effect, strike } = effectDocument(row);
    const userId = String(effect.principal_id);
    const list = strikesByUser.get(userId) ?? [];
    list.push({
      strikeStatus: strike === null ? null : String(strike.status),
      activeRisk: Number(effect.active_risk),
      riskExpiresAt: strike?.expires_at ? new Date(String(strike.expires_at)) : null,
    });
    strikesByUser.set(userId, list);
  }
  const exportedAt = new Date(exported.manifest.exportedAt);
  const hardMismatches: string[] = [];
  let tierDifferences = 0;
  let conductRiskDifferences = 0;
  for (const stored of exported.balances) {
    const mine = deriveBalance(
      rowsByUser.get(stored.user_id) ?? [],
      verified.has(stored.user_id),
      new Date(0),
    );
    const strikes = strikesByUser.get(stored.user_id) ?? [];
    const conductNow = deriveConduct(strikes, exportedAt);
    if (Number(stored.conduct_active_risk) !== conductNow.activeRisk) conductRiskDifferences += 1;
    const same =
      money(stored.total) === toCenti(mine.total) &&
      money(stored.positive) === toCenti(mine.positive) &&
      money(stored.negative) === toCenti(mine.negative) &&
      money(stored.breakdown_content) === toCenti(mine.breakdownContent) &&
      money(stored.breakdown_social) === toCenti(mine.breakdownSocial) &&
      money(stored.breakdown_trust) === toCenti(mine.breakdownTrust) &&
      money(stored.breakdown_moderation) === toCenti(mine.breakdownModeration) &&
      money(stored.breakdown_physical) === toCenti(mine.breakdownPhysical) &&
      money(stored.breakdown_penalties) === toCenti(mine.breakdownPenalties);
    if (!same) hardMismatches.push(opaque(stored.user_id));
    const tier = conductNow.standing === 'restricted' ? 'restricted' : mine.trustTier;
    if (stored.trust_tier !== tier) tierDifferences += 1;
  }

  // The target's own balances, for people this service has not written to since.
  // Oxy stores a balance for accounts its ledger never named, so this walks the
  // balances, not the rows, and asks in batches.
  const withRows = new Set(exported.rows.map((row) => row.user_id));
  const people = [...new Set([...withRows, ...exported.balances.map((row) => row.user_id)])];
  const nativeSince = new Set<string>();
  const committed = new Map<string, Figures>();
  for (let from = 0; from < people.length; from += 5_000) {
    const slice = people.slice(from, from + 5_000);
    for (const row of await target<{ user_id: string }[]>`
      select distinct user_id from reputation_transactions where origin = 'crowdsource' and user_id = any(${slice})`) {
      nativeSince.add(row.user_id);
    }
    for (const row of await target<(Figures & { user_id: string })[]>`
      select user_id, total::text, positive::text, negative::text
      from reputation_balances where user_id = any(${slice})`) {
      committed.set(row.user_id, row);
    }
  }
  const targetMismatches: string[] = [];
  let compared = 0;
  for (const stored of exported.balances) {
    if (nativeSince.has(stored.user_id)) continue;
    // The import writes a balance only for somebody it moved rows for. For anybody
    // else no row is what the service reads as zero; for them it is a loss.
    const mine =
      committed.get(stored.user_id) ?? (withRows.has(stored.user_id) ? undefined : NO_BALANCE);
    compared += 1;
    if (
      !mine ||
      money(mine.total) !== money(stored.total) ||
      money(mine.positive) !== money(stored.positive) ||
      money(mine.negative) !== money(stored.negative)
    ) {
      targetMismatches.push(opaque(stored.user_id));
    }
  }

  const [verifiedFound] = await target<{ total: number }[]>`
    select count(*)::int as total from reputation_subjects
    where verified and user_id = any(${exported.verified as string[]})`;

  const differences = await conductDifferences(target, exported.conduct);
  const conductWrong = [
    ...differences.missing,
    ...differences.divergent,
    ...(await mappingMismatches(target, exported.conduct)),
  ];

  const civicFound = await civicDifferences(target, exported.civic);
  const civicWrong = [...civicFound.missing, ...civicFound.divergent];

  const ok =
    !nothingMayMove(region) &&
    civicWrong.length === 0 &&
    conductWrong.length === 0 &&
    found.length === exported.rows.length &&
    digestMatches &&
    mismatchedRowIds.length === 0 &&
    hardMismatches.length === 0 &&
    targetMismatches.length === 0 &&
    (verifiedFound?.total ?? 0) === exported.verified.length;
  return {
    ok,
    region,
    ledger: {
      expected: exported.rows.length,
      found: found.length,
      digestMatches,
      mismatchedRowIds: mismatchedRowIds.slice(0, REPORT_LIMIT),
    },
    derivation: {
      people: exported.balances.length,
      hardMismatches: hardMismatches.slice(0, REPORT_LIMIT),
      tierDifferences,
      conductRiskDifferences,
    },
    conduct: {
      expected: exported.conduct.bindings.length + exported.conduct.effects.length,
      mismatchedIds: conductWrong.slice(0, REPORT_LIMIT),
    },
    civic: {
      expected: exported.civic.vouches.length + exported.civic.history.length,
      mismatchedIds: civicWrong.slice(0, REPORT_LIMIT),
    },
    target: { compared, mismatches: targetMismatches.slice(0, REPORT_LIMIT) },
    verifiedSubjects: { expected: exported.verified.length, found: verifiedFound?.total ?? 0 },
  };
}

/* -------------------------------------------------------------------------- */
/*  rollback                                                                  */
/* -------------------------------------------------------------------------- */

export interface RollbackReport {
  readonly confirmed: boolean;
  readonly batch: string;
  readonly transactions: number;
  readonly subjects: number;
  readonly balancesRecomputed: number;
  readonly balancesDeleted: number;
  readonly bindings: number;
  readonly effects: number;
  readonly vouches: number;
  readonly civicHistory: number;
}

/**
 * Remove exactly what the batch added. A DRY RUN unless `confirm` is set.
 *
 * Refuses when a row this service wrote itself points into the batch (a native
 * reversal of a moved row): removing the original would orphan or delete a row
 * the cutover did not make. Once the ledger has live writes the way back is not a
 * rollback but a delta export in the other direction (the runbook says so), and
 * this refusal is what keeps that from being forgotten.
 */
export async function rollbackBatch(
  target: Sql,
  batch: string,
  confirm: boolean,
  now: Date = new Date(),
): Promise<RollbackReport> {
  return target.begin(async (tx) => {
    const [counts] = await tx<{ transactions: number; subjects: number }[]>`
      select
        (select count(*)::int from reputation_transactions where import_batch = ${batch}) as transactions,
        (select count(*)::int from reputation_subjects where import_batch = ${batch}) as subjects`;
    const [dependants] = await tx<{ total: number }[]>`
      select count(*)::int as total from reputation_transactions child
      join reputation_transactions parent on parent.id = child.reversed_transaction_id
      where parent.import_batch = ${batch} and child.origin = 'crowdsource'`;
    if ((dependants?.total ?? 0) > 0) {
      throw new Error(
        `${dependants?.total} rows written by this service reverse rows of batch ${batch}; removing the batch would destroy them. Nothing was changed.`,
      );
    }
    const people = (
      await tx<{ user_id: string }[]>`
        select distinct user_id from reputation_transactions where import_batch = ${batch}`
    ).map((row) => row.user_id);

    if (!confirm) {
      return {
        confirmed: false,
        batch,
        transactions: counts?.transactions ?? 0,
        subjects: counts?.subjects ?? 0,
        balancesRecomputed: 0,
        balancesDeleted: 0,
        ...(await rollbackConduct(tx, batch, false)),
        ...(await rollbackCivic(tx, batch, false)),
      };
    }

    const conduct = await rollbackConduct(tx, batch, true);
    const civic = await rollbackCivic(tx, batch, true);
    // Reversals reference originals, and the foreign key cascades, so deleting the
    // batch in one statement removes both halves of a pair.
    await tx`delete from reputation_transactions where import_batch = ${batch}`;
    // A subject row may also hold what Oxy's signals said (residency, age): only a
    // row holding nothing else is removed, the rest only loses the imported flag.
    await tx`
      delete from reputation_subjects
      where import_batch = ${batch} and not outside_eea and not no_deductions`;
    await tx`
      update reputation_subjects
      set verified = false, verified_source = null, import_batch = null, updated_at = now()
      where import_batch = ${batch}`;

    // A person with rows left keeps a balance recomputed from them; a person with
    // none loses theirs, so no balance outlives the ledger it was derived from.
    const remaining = new Set(
      (
        await tx<{ user_id: string }[]>`
          select distinct user_id from reputation_transactions where user_id = any(${people})`
      ).map((row) => row.user_id),
    );
    const keep = people.filter((id) => remaining.has(id));
    const drop = people.filter((id) => !remaining.has(id));
    const balancesRecomputed = await recomputeBalances(tx, keep, now);
    const deleted =
      drop.length === 0
        ? []
        : await tx`delete from reputation_balances where user_id = any(${drop}) returning user_id`;
    return {
      confirmed: true,
      batch,
      transactions: counts?.transactions ?? 0,
      subjects: counts?.subjects ?? 0,
      balancesRecomputed,
      balancesDeleted: deleted.length,
      ...conduct,
      ...civic,
    };
  });
}
