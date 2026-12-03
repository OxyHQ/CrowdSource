import { closePostgresDatabase } from '../src/db/postgres/database';
import {
  recomputeSourceWeights,
  sweepReciprocity,
} from '../src/modules/reputation/integrity.service';

/**
 * The two scheduled reputation jobs (`docs/reputation/red-team.md`):
 *
 *   recompute-weights   monthly: every source's weight, per category.
 *   sweep-reciprocity   daily: the collusion check.
 *
 * Runs with the serving task's own configuration (`DATABASE_URL`). Both are
 * idempotent and print counts only.
 */
async function main(): Promise<void> {
  const [command] = process.argv.slice(2);
  try {
    if (command === 'recompute-weights') {
      console.log(JSON.stringify({ weightsWritten: await recomputeSourceWeights() }));
    } else if (command === 'sweep-reciprocity') {
      console.log(JSON.stringify(await sweepReciprocity()));
    } else {
      throw new Error('Usage: reputation-maintenance <recompute-weights|sweep-reciprocity>');
    }
  } finally {
    await closePostgresDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Failed.');
  process.exit(1);
});
