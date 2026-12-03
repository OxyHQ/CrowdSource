import postgres from 'postgres';

import {
  assertTargetDatabase,
  exportFromSource,
  importExport,
  readExport,
  reconcile,
  rollbackBatch,
} from '../src/modules/reputation/cutover/cutover';
import {
  readsSource,
  RUN_MODES,
  runCutover,
  type RunMode,
} from '../src/modules/reputation/cutover/run';

/**
 * The reputation cutover entrypoint: a process around
 * `src/modules/reputation/cutover/cutover.ts` and nothing else
 * (`docs/runbooks/reputation-cutover.md`).
 *
 *   export     --out=<dir>
 *   import     --in=<dir> --batch=<id> --target-database=<name> [--dry-run]
 *                         [--allow-unmapped-applications]
 *   reconcile  --in=<dir> --target-database=<name>
 *   rollback   --batch=<id> --target-database=<name> [--confirm]
 *   run        --mode=<rehearse|import|reconcile|rollback-preview|rollback>
 *                         --batch=<id> --target-database=<name> [--source-database=<name>]
 *                         [--allow-unmapped-applications]
 *
 * `run` is the one the `Reputation cutover` workflow uses: the steps of one mode
 * in one process (`src/modules/reputation/cutover/run.ts`).
 *
 * Two connections, each from its own variable and neither ever printed:
 *
 *   `OXY_SOURCE_DATABASE_URL`  Oxy Trust's database. Only `export` uses it, and only
 *                              ever reads from it, in a read-only transaction. Give
 *                              it a read-only role.
 *   `DATABASE_URL`             THIS service's application role: the credential the
 *                              serving task already holds. The migrator's credential
 *                              is deliberately not used here, because moving rows
 *                              is a data operation and not a schema one, and a
 *                              process that can alter the schema should not be the
 *                              one moving a ledger.
 *
 * Like `migrate.ts` it imports no application configuration (`src/config` demands
 * a webhook key and an Oxy URL a data move has no use for), and it prints counts,
 * digests, ledger row ids and shortened hashes only: never an account id, a row's
 * content or a URL.
 */

const COMMANDS = ['export', 'import', 'reconcile', 'rollback', 'run'] as const;
type Command = (typeof COMMANDS)[number];

function flags(argv: readonly string[]): Map<string, string | true> {
  const parsed = new Map<string, string | true>();
  for (const argument of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(argument);
    if (!match?.[1]) throw new Error(`Unrecognised argument: ${argument.slice(0, 40)}`);
    parsed.set(match[1], match[2] ?? true);
  }
  return parsed;
}

function required(parsed: Map<string, string | true>, name: string): string {
  const value = parsed.get(name);
  if (typeof value !== 'string' || value.length === 0) throw new Error(`--${name} is required.`);
  return value;
}

function url(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

/** A batch names a run in a column and a runbook, so it is kept to a plain token. */
function batchOf(parsed: Map<string, string | true>): string {
  const batch = required(parsed, 'batch');
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(batch)) {
    throw new Error('--batch must be 3 to 64 characters of a-z, 0-9, dot, underscore or hyphen.');
  }
  return batch;
}

/** What the workflow copies into its public summary; every other line stays in the task log. */
const REPORT_MARKER = 'CUTOVER-REPORT ';

async function run(parsed: Map<string, string | true>): Promise<void> {
  const mode = required(parsed, 'mode') as RunMode;
  if (!RUN_MODES.includes(mode)) throw new Error(`--mode must be one of ${RUN_MODES.join(', ')}.`);
  const batch = batchOf(parsed);
  const targetDatabase = required(parsed, 'target-database');
  const sourceDatabase = parsed.has('source-database')
    ? required(parsed, 'source-database')
    : undefined;

  const options = { max: 1, onnotice: () => {} };
  const source = readsSource(mode) ? postgres(url('OXY_SOURCE_DATABASE_URL'), options) : undefined;
  const target = postgres(url('DATABASE_URL'), options);
  try {
    await assertTargetDatabase(target, targetDatabase);
    process.exitCode = await runCutover(
      {
        source,
        target,
        publish: (entry) => console.log(`${REPORT_MARKER}${JSON.stringify(entry)}`),
        detail: (message) => console.error(message),
      },
      {
        mode,
        batch,
        sourceDatabase,
        allowUnmappedApplications: parsed.has('allow-unmapped-applications'),
      },
    );
  } finally {
    await source?.end();
    await target.end();
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!COMMANDS.includes(command as Command)) {
    throw new Error(`Usage: reputation-cutover <${COMMANDS.join('|')}> [flags]`);
  }
  const parsed = flags(rest);

  if (command === 'run') {
    await run(parsed);
    return;
  }

  if (command === 'export') {
    const source = postgres(url('OXY_SOURCE_DATABASE_URL'), { max: 1, onnotice: () => {} });
    try {
      console.log(JSON.stringify(await exportFromSource(source, required(parsed, 'out')), null, 2));
    } finally {
      await source.end();
    }
    return;
  }

  const target = postgres(url('DATABASE_URL'), { max: 1, onnotice: () => {} });
  try {
    await assertTargetDatabase(target, required(parsed, 'target-database'));
    if (command === 'import') {
      const report = await importExport(target, await readExport(required(parsed, 'in')), {
        batch: batchOf(parsed),
        dryRun: parsed.has('dry-run'),
        allowUnmappedApplications: parsed.has('allow-unmapped-applications'),
      });
      console.log(JSON.stringify(report, null, 2));
    } else if (command === 'reconcile') {
      const report = await reconcile(target, await readExport(required(parsed, 'in')));
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 2;
    } else {
      const report = await rollbackBatch(target, batchOf(parsed), parsed.has('confirm'));
      console.log(JSON.stringify(report, null, 2));
    }
  } finally {
    await target.end();
  }
}

main().catch((error: unknown) => {
  // The message is ours (counts and ids) except from the driver, so print only
  // what a person needs: it never quotes a connection string.
  console.error(error instanceof Error ? error.message : 'The cutover failed.');
  process.exit(1);
});
