import type { ConductStanding } from '@crowdsource.you/contracts';

import { conductStandingFor } from './policy';

/** The columns of a conduct effect the standing reads. */
export interface StrikeLine {
  readonly strikeStatus: string | null;
  readonly activeRisk: number;
  readonly riskExpiresAt: Date | null;
}

export interface ConductSnapshot {
  readonly standing: ConductStanding;
  readonly activeRisk: number;
  readonly activeStrikes: number;
  /** When the next strike lapses: past it, a cached snapshot is stale. */
  readonly nextExpiryAt: Date | null;
}

/** Whether a strike still carries its risk at `now`. */
export function strikeIsActive(line: StrikeLine, now: Date): boolean {
  return (
    line.strikeStatus === 'active' &&
    (line.riskExpiresAt === null || line.riskExpiresAt.getTime() > now.getTime())
  );
}

/** The conduct axis from the active strikes and from nothing else. Pure. */
export function deriveConduct(lines: readonly StrikeLine[], now: Date): ConductSnapshot {
  let activeRisk = 0;
  let activeStrikes = 0;
  let nextExpiryAt: Date | null = null;
  for (const line of lines) {
    if (!strikeIsActive(line, now)) continue;
    activeRisk += line.activeRisk;
    activeStrikes += 1;
    if (line.riskExpiresAt && (!nextExpiryAt || line.riskExpiresAt < nextExpiryAt)) {
      nextExpiryAt = line.riskExpiresAt;
    }
  }
  return { standing: conductStandingFor(activeRisk), activeRisk, activeStrikes, nextExpiryAt };
}
