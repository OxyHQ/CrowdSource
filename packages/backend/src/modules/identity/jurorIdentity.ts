import { OxyApiError } from '@oxy.so/core';
import { z } from 'zod';

import { OXY_AGE_BANDS, type OxyAgeBand } from '../../domain/closedValues';
import { ApiError } from '../../http/apiError';
import { logger } from '../../utils/logger';
import { oxyServiceServer } from './oxyService';

/**
 * What Oxy says about a person who wants to sit on a jury, and nothing else:
 * whether Oxy's civic personhood holds them to be a real person (one person, one
 * account), and which age band their account is in.
 *
 * Both come from `GET /civic/service/eligibility` (oxy ADR 0070): this service
 * acting for the account on its declared first-party authority (oxy ADR 0066,
 * receiver `oxy:civic`), through the shared SDK's acting-for client. It needs
 * nobody signed in, so a draw asks it too. Neither fact is ever taken from a
 * request body, and neither has a self-attested form. Only the band is answered,
 * never the date of birth. `@oxy.so/core` 7.75 names the same call
 * `civic.eligibility`.
 *
 * Anything short of a clear yes is not eligible: no band is unknown, which is
 * not adult, and an account Oxy will not answer for (supervised, closed, not a
 * person) is refused outright.
 */

export interface JurorIdentity {
  /** Oxy civic personhood's `isRealPerson`. */
  readonly realPerson: boolean;
  /** Null when Oxy holds no date of birth, or would not say. Never an adult. */
  readonly ageBand: OxyAgeBand | null;
}

export interface JurorIdentityReader {
  read(oxyUserId: string): Promise<JurorIdentity>;
}

const EligibilitySchema = z.object({
  accountId: z.string(),
  isRealPerson: z.boolean(),
  ageBand: z.enum(OXY_AGE_BANDS).optional(),
});

const NOT_ELIGIBLE: JurorIdentity = { realPerson: false, ageBand: null };

const oxyJurorIdentityReader: JurorIdentityReader = {
  async read(oxyUserId) {
    try {
      const answer = EligibilitySchema.parse(
        await oxyServiceServer()
          .actingFor({ accountId: oxyUserId })
          // Never cached: a juror is asked about, not remembered.
          .request('GET', '/civic/service/eligibility', undefined, { cache: false }),
      );
      if (answer.accountId !== oxyUserId) throw new Error('Oxy answered about another account.');
      return { realPerson: answer.isRealPerson, ageBand: answer.ageBand ?? null };
    } catch (error: unknown) {
      if (error instanceof OxyApiError && error.status === 403) return NOT_ELIGIBLE;
      if (error instanceof ApiError) throw error;
      logger.warn({ classification: 'juror_identity_unavailable' }, 'Reading Oxy identity failed');
      throw new ApiError(
        'service_unavailable',
        'Oxy could not confirm who may review right now. Try again shortly.',
      );
    }
  },
};

let reader: JurorIdentityReader = oxyJurorIdentityReader;

export function readJurorIdentity(oxyUserId: string): Promise<JurorIdentity> {
  return reader.read(oxyUserId);
}

/** Test seam, as `setOxyFilesClientForTests`: `null` restores Oxy. */
export function setJurorIdentityReaderForTests(next: JurorIdentityReader | null): void {
  reader = next ?? oxyJurorIdentityReader;
}
