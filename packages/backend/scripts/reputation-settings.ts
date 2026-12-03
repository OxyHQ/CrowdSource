import { createDatabase } from '@oxy.so/db';

import {
  readReputationSettings,
  writeReputationSettings,
} from '../src/db/postgres/repositories/reputationSettings';
import * as schema from '../src/db/postgres/schema';

/**
 * Read or change the reputation switches (`docs/runbooks/reputation-cutover.md`).
 *
 *   show
 *   set --ledger=on|off --by=<oxy user id> --target-database=<name>
 *
 * Uses the application role's `DATABASE_URL`, which the serving task already holds,
 * and imports no application configuration. A change names who made it.
 */

function flag(argv: readonly string[], name: string): string | undefined {
  return argv.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function main(): Promise<void> {
  const [command, ...argv] = process.argv.slice(2);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set.');
  if (command !== 'show' && command !== 'set') {
    throw new Error('Usage: reputation-settings <show|set> [flags]');
  }
  const { db, client } = createDatabase({ databaseUrl, schema, client: { max: 1 } });
  try {
    if (command === 'set') {
      const ledger = flag(argv, 'ledger');
      const by = flag(argv, 'by');
      const expected = flag(argv, 'target-database');
      if ((ledger !== 'on' && ledger !== 'off') || !by || !expected) {
        throw new Error(
          'set needs --ledger=on|off, --by=<oxy user id> and --target-database=<name>.',
        );
      }
      const [row] = await client<{ name: string }[]>`select current_database() as name`;
      if (row?.name !== expected) {
        throw new Error(
          '--target-database does not match the connected database; refusing to write.',
        );
      }
      await writeReputationSettings(db, { ledgerEnabled: ledger === 'on', updatedBy: by });
    }
    console.log(JSON.stringify(await readReputationSettings(db)));
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Failed.');
  process.exit(1);
});
