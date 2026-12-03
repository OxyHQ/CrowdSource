import { getPostgresDatabase } from '../../db/postgres/database';
import { readReputationSettings } from '../../db/postgres/repositories/reputationSettings';
import {
  claimReputationJob,
  finishReputationJob,
} from '../../db/postgres/repositories/reputationTrust';
import { logger } from '../../utils/logger';
import { recomputeSourceWeights, sweepReciprocity } from './integrity.service';

/**
 * The scheduled reputation jobs, run by the service itself: the monthly source-weight
 * recompute and the daily collusion check. Every task ticks; the job row's lease and
 * last-run time decide that one of them runs it, once per period. A DOES-NOTHING tick
 * while scoring is not active, so deploying this changes nothing.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const TICK_MS = HOUR_MS;
const LEASE_MS = HOUR_MS;

export const REPUTATION_JOBS = [
  {
    job: 'source_weights',
    everyMs: 30 * DAY_MS,
    run: async (now: Date) => ({ weightsWritten: await recomputeSourceWeights(now) }),
  },
  { job: 'reciprocity_sweep', everyMs: DAY_MS, run: (now: Date) => sweepReciprocity(now) },
] as const;

/** One pass. Returns the jobs it ran. */
export async function runDueReputationJobs(now: Date = new Date()): Promise<string[]> {
  const db = getPostgresDatabase();
  if (!(await readReputationSettings(db)).active) return [];
  const ran: string[] = [];
  for (const { job, everyMs, run } of REPUTATION_JOBS) {
    if (!(await claimReputationJob(db, job, now, everyMs, LEASE_MS))) continue;
    try {
      const counts = await run(now);
      await finishReputationJob(db, job, now);
      logger.info({ job, counts }, 'Reputation job finished');
      ran.push(job);
    } catch {
      // The lease expires and a later tick retries; only the job's name is logged.
      logger.error({ job, classification: 'reputation_job_failed' }, 'Reputation job failed');
    }
  }
  return ran;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startReputationMaintenance(intervalMs = TICK_MS): void {
  if (timer) return;
  timer = setInterval(() => {
    void runDueReputationJobs().catch(() => {
      logger.error(
        { classification: 'reputation_maintenance_failed' },
        'Reputation maintenance failed',
      );
    });
  }, intervalMs);
  timer.unref?.();
}

export function stopReputationMaintenance(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
