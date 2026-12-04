import { ApiError } from '../../http/apiError';
import {
  setJurorIdentityReaderForTests,
  type JurorIdentity,
} from '../../modules/identity/jurorIdentity';

/**
 * What Oxy says about each test person (`modules/identity/jurorIdentity.ts`).
 * Everybody is a verified real adult unless a test says otherwise; `'down'` is an
 * unreachable Oxy.
 */
export const oxyJurorIdentities = new Map<string, JurorIdentity | 'down'>();

export const ADULT_JUROR: JurorIdentity = { realPerson: true, ageBand: 'adult' };

export function installJurorIdentities(): void {
  setJurorIdentityReaderForTests({
    async read(oxyUserId) {
      const answer = oxyJurorIdentities.get(oxyUserId) ?? ADULT_JUROR;
      if (answer === 'down') {
        throw new ApiError('service_unavailable', 'Oxy could not confirm who may review.');
      }
      return answer;
    },
  });
}
