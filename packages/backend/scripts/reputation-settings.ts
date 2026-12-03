import { createDatabase } from '@oxy.so/db';

import {
  readReputationSettings,
  type ReputationSettings,
} from '../src/db/postgres/repositories/reputationSettings';
import * as schema from '../src/db/postgres/schema';
import { changeReputationSettings } from '../src/modules/reputation/settings.service';

/**
 * Read or change the reputation switches and legal-gate records
 * (`docs/reputation/gates.md`).
 *
 *   show
 *   set --by=<oxy user id> --target-database=<name> [flags]
 *       --ledger=on|off  --active=on|off  --eu-eea=on|off
 *       --next-catalog-from=<iso date|none>          --catalog-reviewed-version=<n|none>
 *       --legal-docs-version=<v|none>         --art27-appointed-at=<iso date|none>
 *       --dpia-closed-at=<iso date|none>
 *       --identity-source=<application id|none>
 *
 * Same validation and audit as the Trust & Safety route. Uses the application
 * role's `DATABASE_URL`, which the serving task already holds, and imports no
 * application configuration.
 */

function flag(argv: readonly string[], name: string): string | undefined {
  return argv.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
}

function onOff(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (value !== 'on' && value !== 'off') throw new Error('Use on or off.');
  return value === 'on';
}

function dateOrNone(value: string | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === 'none') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('A date must be ISO 8601, or none.');
  return date;
}

function textOrNone(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  return value === 'none' ? null : value;
}

function changeFrom(argv: readonly string[]): Partial<ReputationSettings> {
  const reviewed = flag(argv, 'catalog-reviewed-version');
  const docs = flag(argv, 'legal-docs-version');
  const entries = {
    ledgerEnabled: onOff(flag(argv, 'ledger')),
    active: onOff(flag(argv, 'active')),
    euEeaEnabled: onOff(flag(argv, 'eu-eea')),
    nextCatalogEffectiveFrom: dateOrNone(flag(argv, 'next-catalog-from')),
    catalogReviewedVersion:
      reviewed === undefined ? undefined : reviewed === 'none' ? null : Number(reviewed),
    legalDocsPublishedVersion: docs === undefined ? undefined : docs === 'none' ? null : docs,
    art27RepresentativeAppointedAt: dateOrNone(flag(argv, 'art27-appointed-at')),
    dpiaClosedAt: dateOrNone(flag(argv, 'dpia-closed-at')),
    identitySourceApplicationId: textOrNone(flag(argv, 'identity-source')),
  };
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));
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
      const by = flag(argv, 'by');
      const expected = flag(argv, 'target-database');
      if (!by || !expected)
        throw new Error('set needs --by=<oxy user id> and --target-database=<name>.');
      const [row] = await client<{ name: string }[]>`select current_database() as name`;
      if (row?.name !== expected) {
        throw new Error(
          '--target-database does not match the connected database; refusing to write.',
        );
      }
      // The operator runs this with database access, not a staff session: no roles claimed.
      await changeReputationSettings(db, changeFrom(argv), { oxyUserId: by, roles: [] });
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
