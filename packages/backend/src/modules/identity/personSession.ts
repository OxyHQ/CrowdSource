import { getOxyUserId } from '@oxy.so/core/server';
import type { Request, RequestHandler } from 'express';

import { ApiError } from '../../http/apiError';
import { verifyOxySession } from './oxySession';

/**
 * The PERSON caller class: an Oxy session and nothing else.
 *
 * A reviewer needs a profile, a developer a membership and Trust & Safety a staff
 * role, and each of those is a further authorization on top of the same verified
 * session. A person reading their own standing needs none of them, and must not
 * be given one as a side effect: `requireReviewerSession` creates a reviewer
 * profile on first sight, which is the wrong thing to do to somebody who only
 * asked how many points they have.
 *
 * The identity is the SESSION's. There is no path or query parameter that names a
 * person on a route behind this guard, which is what makes "a person reads only
 * their own" a property of the routing table rather than a check somebody
 * remembers at each handler.
 */
export function requirePersonSession(): RequestHandler[] {
  const requireIdentity: RequestHandler = (request, _response, next) => {
    if (!getOxyUserId(request)) {
      next(new ApiError('unauthorized', 'This endpoint requires an Oxy session.'));
      return;
    }
    next();
  };
  return [verifyOxySession(), requireIdentity];
}

/** The authenticated person. Throws when the route is not behind `requirePersonSession`. */
export function requestPerson(request: Request): string {
  const userId = getOxyUserId(request);
  if (!userId) {
    throw new Error('This route read a person but is not mounted behind requirePersonSession.');
  }
  return userId;
}
