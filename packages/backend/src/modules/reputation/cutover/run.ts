import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type postgres from 'postgres';

import {
  exportFromSource,
  importExport,
  inspectExport,
  readExport,
  reconcile,
  rollbackBatch,
  type ImportReport,
  type Manifest,
  type ReconcileReport,
} from './cutover';
import { nothingMayMove } from './region';

/**
 * The cutover as ONE process, for the one-off task the `Reputation cutover`
 * workflow launches (`docs/runbooks/reputation-cutover.md`).
 *
 * The separate `export`, `import` and `reconcile` commands share files, and two
 * ECS tasks share no disk, so a run here exports into a directory of its own,
 * does every step the mode asks for, and removes the directory before it exits,
 * whatever happened. Nothing of the export outlives the task.
 *
 * It writes two streams, and the difference is the point. `publish` goes to a
 * PUBLIC job summary (this repository is public), so it carries counts, digests,
 * rule ids and outcomes: never a row id, a hash of a person, or an error's text.
 * `detail` stays in the task's private log and carries the full reports an
 * operator needs to act on a refusal.
 */

type Sql = postgres.Sql;

export const RUN_MODES = [
  'rehearse',
  'import',
  'reconcile',
  'rollback-preview',
  'rollback',
] as const;
export type RunMode = (typeof RUN_MODES)[number];

/** The modes that read Oxy Trust, and so need a source connection. */
export function readsSource(mode: RunMode): boolean {
  return mode === 'rehearse' || mode === 'import' || mode === 'reconcile';
}

/**
 * Every table of Oxy Trust the export reads: the whole of what its read-only
 * login is granted (`users` only needs `id` and `verified`).
 */
export const SOURCE_TABLES = [
  'users',
  'reputation_transactions',
  'reputation_balances',
  'identity_bindings',
  'moderation_effects',
  'conduct_strikes',
  'moderation_policies',
  'moderation_policy_severity_rules',
  'moderation_policy_standing_thresholds',
  'reporter_reputation_profiles',
  'reviewer_reputation_profiles',
  'application_moderation_trust',
  'personhood_vouches',
  'validation_requests',
  'validation_request_validators',
  'validation_votes',
  'validator_affinities',
] as const;

export interface RunOptions {
  readonly mode: RunMode;
  readonly batch: string;
  /** When given, the source connection must be on exactly this database. */
  readonly sourceDatabase?: string;
  readonly allowUnmappedApplications: boolean;
}

export interface RunDependencies {
  readonly source?: Sql;
  readonly target: Sql;
  readonly publish: (entry: Record<string, unknown>) => void;
  readonly detail: (message: string) => void;
  /** Where the export directory is made. */
  readonly temporaryRoot?: string;
}

/** `0` did what the mode asked; `2` refused or did not reconcile; `1` failed. */
export type RunExitCode = 0 | 1 | 2;

/**
 * Refuse a source login that could change anything it is about to read.
 *
 * The export already opens a read-only transaction. This is the other half: the
 * credential itself must be unable to write, so pointing the task at Oxy's own
 * application URL stops here instead of working.
 */
export async function assertReadOnlySource(source: Sql, expectedDatabase?: string): Promise<void> {
  const [database] = await source<{ name: string }[]>`select current_database() as name`;
  if (expectedDatabase !== undefined && database?.name !== expectedDatabase) {
    throw new Error(`The source connection is not on the database ${expectedDatabase}.`);
  }
  const writable = await source<{ name: string }[]>`
    select name from unnest(${[...SOURCE_TABLES]}::text[]) as name
    where has_any_column_privilege(current_user, name, 'INSERT')
       or has_any_column_privilege(current_user, name, 'UPDATE')
       or has_table_privilege(current_user, name, 'DELETE')
       or has_table_privilege(current_user, name, 'TRUNCATE')`;
  if (writable.length > 0) {
    throw new Error(
      `The source login can write ${writable.length} of the tables it reads. Use a read-only login.`,
    );
  }
}

export function publicManifest(manifest: Manifest): Record<string, unknown> {
  return {
    format: manifest.format,
    exportedAt: manifest.exportedAt,
    counts: manifest.counts,
    pointsSumCenti: manifest.pointsSumCenti,
    byRule: manifest.byRule,
    digests: {
      ledger: manifest.canonicalDigest,
      bindings: manifest.bindingsDigest,
      effects: manifest.effectsDigest,
      vouches: manifest.vouchesDigest,
      civicHistory: manifest.civicHistoryDigest,
    },
  };
}

/** A finding without the row it names: `row <id>: no reason` counts under `no reason`. */
function reasonsOf(findings: readonly string[]): Record<string, number> {
  const reasons: Record<string, number> = {};
  for (const finding of findings) {
    // No reason holds a ': ', so what follows the last one never holds the id.
    const reason = /^(?:row|effect) /.test(finding)
      ? finding.slice(finding.lastIndexOf(': ') + 2)
      : finding;
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  return reasons;
}

export function publicImport(report: ImportReport): Record<string, unknown> {
  const { findings } = report;
  const unmapped = Object.values(findings.unmappedApplications);
  return {
    batch: report.batch,
    total: report.total,
    inserted: report.inserted,
    alreadyPresent: report.alreadyPresent,
    verifiedSubjects: report.verifiedSubjects,
    balancesRecomputed: report.balancesRecomputed,
    // Counts of people and rows, never who: what the region gate lets move.
    region: report.region,
    conduct: report.conduct,
    civic: report.civic,
    unmappedApplications: {
      applications: unmapped.length,
      rows: unmapped.reduce((sum, rows) => sum + rows, 0),
    },
    info: findings.info,
    ...(report.dryRun ? {} : { verification: report.verification }),
  };
}

/** The mismatch lists are samples, capped by the reconcile itself: only their size is published. */
export function publicReconcile(report: ReconcileReport): Record<string, unknown> {
  return {
    ok: report.ok,
    region: report.region,
    ledger: {
      expected: report.ledger.expected,
      found: report.ledger.found,
      digestMatches: report.ledger.digestMatches,
      mismatchedSample: report.ledger.mismatchedRowIds.length,
    },
    derivation: {
      people: report.derivation.people,
      hardMismatchSample: report.derivation.hardMismatches.length,
      tierDifferences: report.derivation.tierDifferences,
      conductRiskDifferences: report.derivation.conductRiskDifferences,
    },
    conduct: {
      expected: report.conduct.expected,
      mismatchedSample: report.conduct.mismatchedIds.length,
    },
    civic: {
      expected: report.civic.expected,
      mismatchedSample: report.civic.mismatchedIds.length,
    },
    target: {
      compared: report.target.compared,
      mismatchedSample: report.target.mismatches.length,
    },
    verifiedSubjects: report.verifiedSubjects,
  };
}

/** A SQLSTATE or a socket error code says what kind of failure without quoting any data. */
function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
}

interface Progress {
  stage: string;
}

async function exportAndApply(
  dependencies: RunDependencies,
  options: RunOptions,
  directory: string,
  progress: Progress,
): Promise<RunExitCode> {
  const { source, target, publish, detail } = dependencies;
  if (!source) throw new Error(`Mode ${options.mode} needs the source connection.`);

  progress.stage = 'source-check';
  await assertReadOnlySource(source, options.sourceDatabase);

  progress.stage = 'export';
  const manifest = await exportFromSource(source, directory);
  publish({ stage: 'export', ...publicManifest(manifest) });
  // A login pointed at an empty or wrong database would otherwise import nothing
  // and reconcile perfectly.
  if (manifest.counts.transactions === 0) {
    publish({ stage: 'export', refused: 'the source ledger is empty' });
    return 2;
  }
  progress.stage = 'read-export';
  const exported = await readExport(directory);
  let moved: ReadonlySet<string> | undefined;

  if (options.mode !== 'reconcile') {
    const importOptions = {
      batch: options.batch,
      allowUnmappedApplications: options.allowUnmappedApplications,
    };
    progress.stage = 'inspect';
    // `importExport` throws on a blocking row, dry run included, and its message
    // names rows. Inspected first, so the public report can say WHY. Which
    // applications are bound changes nothing about what blocks.
    const { blocking } = inspectExport(exported, new Map());
    if (blocking.length > 0) {
      detail(JSON.stringify({ stage: 'inspect', blocking }));
      publish({
        stage: 'inspect',
        blocking: { count: blocking.length, reasons: reasonsOf(blocking) },
      });
      return 2;
    }
    progress.stage = 'dry-run';
    const dryRun = await importExport(target, exported, { ...importOptions, dryRun: true });
    detail(JSON.stringify({ stage: 'dry-run', ...dryRun }));
    publish({ stage: 'dry-run', ...publicImport(dryRun) });
    const unmapped = Object.keys(dryRun.findings.unmappedApplications).length;
    if (unmapped > 0 && !options.allowUnmappedApplications) return 2;
    // The import would be refused, so a rehearsal says so too.
    if (nothingMayMove(dryRun.region)) return 2;
    if (options.mode === 'rehearse') return 0;

    progress.stage = 'import';
    const imported = await importExport(target, exported, { ...importOptions, dryRun: false });
    detail(JSON.stringify({ stage: 'import', ...imported }));
    publish({ stage: 'import', ...publicImport(imported) });
    moved = imported.moved;
  }

  progress.stage = 'reconcile';
  const report = await reconcile(target, exported, { only: moved });
  detail(JSON.stringify({ stage: 'reconcile', ...report }));
  publish({ stage: 'reconcile', ...publicReconcile(report) });
  return report.ok ? 0 : 2;
}

export async function runCutover(
  dependencies: RunDependencies,
  options: RunOptions,
): Promise<RunExitCode> {
  const { target, publish, detail } = dependencies;
  const progress: Progress = { stage: 'start' };
  let exitCode: RunExitCode = 1;
  try {
    if (readsSource(options.mode)) {
      // `mkdtemp` makes it 0700; the export writes each file 0600.
      const directory = await mkdtemp(
        path.join(dependencies.temporaryRoot ?? tmpdir(), 'reputation-cutover-'),
      );
      const discard = () => {
        rmSync(directory, { recursive: true, force: true });
        process.exit(1);
      };
      process.once('SIGTERM', discard);
      try {
        exitCode = await exportAndApply(dependencies, options, directory, progress);
      } finally {
        process.removeListener('SIGTERM', discard);
        await rm(directory, { recursive: true, force: true });
      }
    } else {
      progress.stage = options.mode;
      const report = await rollbackBatch(target, options.batch, options.mode === 'rollback');
      publish({ stage: options.mode, ...report });
      exitCode = 0;
    }
  } catch (error) {
    detail(error instanceof Error ? error.message : 'The cutover failed.');
    publish({ stage: progress.stage, failed: true, code: errorCode(error) });
    exitCode = 1;
  }
  publish({
    stage: 'done',
    mode: options.mode,
    batch: options.batch,
    outcome: exitCode === 0 ? 'ok' : exitCode === 2 ? 'refused' : 'failed',
  });
  return exitCode;
}
