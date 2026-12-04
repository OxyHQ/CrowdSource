import type { Request, RequestHandler } from 'express';

import { ApiError } from '../../http/apiError';
import {
  authenticateOxyServiceToken,
  looksLikeOxyServiceToken,
  verifyOxyApplication,
} from '../tenancy/oxyApplicationAuth';
import type { Applicant } from './aidReview.service';

/**
 * Who may touch an aid review: one of Oxy's own services, acting for the
 * applicant on the authority its registry entry declares (oxy ADR 0066).
 *
 * `@oxy.so/core/server` asks Oxy, live, whether the calling workload may act for
 * the account `X-Oxy-User-Id` names, and only then is that account on the
 * request. So an application alone opens nothing, a third party opens nothing
 * (an Oxy customer key and a CrowdSource service key are both refused), and the
 * applicant is never a value the caller can simply write into a body.
 */

const applicants = new WeakMap<Request, Applicant>();

type DelegatedRequest = Request & {
  serviceActingAs?: { userId: string; authority?: string; requesterId?: string };
};

const refused = () =>
  new ApiError(
    'forbidden',
    'An aid review is opened and read by an Oxy service acting for the applicant.',
  );

const BEARER = /^Bearer\s+(\S+)$/i;

export function requireApplicant(): RequestHandler {
  return (request, response, next) => {
    const token = BEARER.exec(request.get('authorization')?.trim() ?? '')?.[1];
    if (!token)
      return next(new ApiError('unauthorized', 'This endpoint requires a service token.'));
    if (!looksLikeOxyServiceToken(token)) return next(refused());

    verifyOxyApplication(request, response, (error) => {
      if (error) return next(error);
      void (async () => {
        const caller = await authenticateOxyServiceToken(request);
        const actingAs = (request as DelegatedRequest).serviceActingAs;
        if (
          caller.authority !== 'first_party' ||
          actingAs?.authority !== 'first_party' ||
          // Somebody operating another account is not that applicant.
          (actingAs.requesterId !== undefined && actingAs.requesterId !== actingAs.userId)
        ) {
          throw refused();
        }
        applicants.set(request, { context: caller.tenant, applicantUserId: actingAs.userId });
        next();
      })().catch(next);
    });
  };
}

/** The applicant this request acts for. Throws when not behind `requireApplicant`. */
export function requestApplicant(request: Request): Applicant {
  const applicant = applicants.get(request);
  if (!applicant) {
    throw new Error('This route read an applicant but is not mounted behind requireApplicant.');
  }
  return applicant;
}
