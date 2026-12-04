import {
  AidAppealRequestSchema,
  AidConsentRequestSchema,
  AidReviewRequestSchema,
} from '@crowdsource.you/contracts';
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

import { ApiError } from '../../http/apiError';
import { parseOrThrow } from '../../http/parseBody';
import { isPublicId } from '../../utils/identifiers';
import { requestApplicant, requireApplicant } from './aidAuthority';
import {
  appealAidReview,
  openAidReview,
  readAidReview,
  recordAidConsent,
} from './aidReview.service';

/** The applicant's routes (`docs/architecture/aid-reviews.md`). */
export const aidRouter: Router = Router();

/**
 * A coarse limit per address before any token is looked at, so a caller who
 * cannot authenticate cannot hammer the guard, which asks Oxy. Far above any
 * legitimate caller: aid reviews are opened by one person at a time.
 */
const REQUESTS_PER_MINUTE = 600;
aidRouter.use(
  '/aid-reviews',
  rateLimit({
    windowMs: 60_000,
    limit: REQUESTS_PER_MINUTE,
    keyGenerator: (request) => ipKeyGenerator(request.ip ?? ''),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_request, _response, next) =>
      next(new ApiError('rate_limited', 'Too many requests. Retry shortly.')),
  }),
);

function aidReviewIdOf(value: unknown): string {
  if (typeof value !== 'string' || !isPublicId('aidReview', value)) {
    throw new ApiError('not_found', 'No such aid review.');
  }
  return value;
}

aidRouter.post('/aid-reviews/consents', requireApplicant(), async (request, response) => {
  const body = parseOrThrow(AidConsentRequestSchema, request.body, 'The consent is not valid.');
  response.status(201).json(await recordAidConsent(requestApplicant(request), body));
});

aidRouter.post('/aid-reviews', requireApplicant(), async (request, response) => {
  const body = parseOrThrow(AidReviewRequestSchema, request.body, 'The aid review is not valid.');
  const { review, created } = await openAidReview(requestApplicant(request), body);
  response.status(created ? 201 : 200).json(review);
});

aidRouter.get('/aid-reviews/:aidReviewId', requireApplicant(), async (request, response) => {
  response
    .status(200)
    .json(
      await readAidReview(requestApplicant(request), aidReviewIdOf(request.params.aidReviewId)),
    );
});

aidRouter.post(
  '/aid-reviews/:aidReviewId/appeal',
  requireApplicant(),
  async (request, response) => {
    const aidReviewId = aidReviewIdOf(request.params.aidReviewId);
    const body = parseOrThrow(AidAppealRequestSchema, request.body, 'The appeal is not valid.');
    response.status(200).json(await appealAidReview(requestApplicant(request), aidReviewId, body));
  },
);
