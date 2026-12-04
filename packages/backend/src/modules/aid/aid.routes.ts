import {
  AidAppealRequestSchema,
  AidConsentRequestSchema,
  AidReviewRequestSchema,
} from '@crowdsource.you/contracts';
import { Router } from 'express';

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
