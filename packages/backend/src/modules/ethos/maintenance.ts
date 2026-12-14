import { getPostgresDatabase } from '../../db/postgres/database';
import { readEthosSettings } from '../../db/postgres/repositories/ethosSettings';
import { claimEthosJob, finishEthosJob } from '../../db/postgres/repositories/ethosTrust';
import { logger } from '../../utils/logger';
import { recomputeSourceWeights, sweepReciprocity } from './integrity.service';

/**
 * The scheduled Ethos jobs, run by the service itself: the monthly source-weight
 * recompute and the daily collusion check. Every task ticks; the job row's lease and
 * last-run time decide that one of them runs it, once per period. A DOES-NOTHING tick
 * while scoring is not active, so deploying this changes nothing.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const TICK_MS = HOUR_MS;
const LEASE_MS = HOUR_MS;

export const ETHOS_JOBS = [
  {
    job: 'source_weights',
    everyMs: 30 * DAY_MS,
    run: async (now: Date) => ({ weightsWritten: await recomputeSourceWeights(now) }),
  },
  { job: 'reciprocity_sweep', everyMs: DAY_MS, run: (now: Date) => sweepReciprocity(now) },
] as const;

/** One pass. Returns the jobs it ran. */
export async function runDueEthosJobs(now: Date = new Date()): Promise<string[]> {
  const db = getPostgresDatabase();
  if (!(await readEthosSettings(db)).active) return [];
  const ran: string[] = [];
  for (const { job, everyMs, run } of ETHOS_JOBS) {
    if (!(await claimEthosJob(db, job, now, everyMs, LEASE_MS))) continue;
    try {
      const counts = await run(now);
      await finishEthosJob(db, job, now);
      logger.info({ job, counts }, 'Ethos job finished');
      ran.push(job);
    } catch {
      // The lease expires and a later tick retries; only the job's name is logged.
      logger.error({ job, classification: 'ethos_job_failed' }, 'Ethos job failed');
    }
  }
  return ran;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startEthosMaintenance(intervalMs = TICK_MS): void {
  if (timer) return;
  timer = setInterval(() => {
    void runDueEthosJobs().catch(() => {
      logger.error({ classification: 'ethos_maintenance_failed' }, 'Ethos maintenance failed');
    });
  }, intervalMs);
  timer.unref?.();
}

export function stopEthosMaintenance(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
