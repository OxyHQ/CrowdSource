import { ApiError } from '../../http/apiError';
import type { ServiceCredentialCaller } from '../tenancy/credential.service';

/**
 * Who may read whose reputation.
 *
 * Three answers, and only one of them is "anybody":
 *
 *  - **The person themselves** reads their own balance in full over an Oxy
 *    session (`/v1/me/reputation`). The person is the session's, never a path.
 *  - **A first-party Oxy service** reads a person's SUMMARY (`total` and
 *    `trustTier`) over its service identity. It follows the same catalog as every
 *    other application and gets no weight boost for being Oxy's.
 *  - **A third party** reads a person's summary only with THAT PERSON'S consent for
 *    THAT TENANT. There is no consent record yet, so today a third party is
 *    refused: closing the door first and opening it with the consent grant is the
 *    safe order. The refusal is `forbidden`, with a stable `reason` an integrator
 *    can branch on.
 *
 * There is no anonymous read. Oxy served a balance to anyone without a token, which
 * published the sanction marker (`restricted`) of any account to anyone who asked;
 * that is the behaviour this replaces, not one to carry over.
 *
 * This function is the seam the consent grant plugs into: it takes the caller and
 * the subject, so a grant lookup keyed by (tenant, person) slots in where the third
 * party is refused, and no route has to change.
 */
export function requireSummaryReadAuthority(
  caller: ServiceCredentialCaller,
  _subjectUserId: string,
): void {
  if (caller.authority === 'first_party') return;
  throw new ApiError(
    'forbidden',
    'Reading a person’s reputation needs that person’s consent for this application.',
    { reason: 'consent_required' },
  );
}
