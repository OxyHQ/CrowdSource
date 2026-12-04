import {
  AidVoteSubmissionSchema,
  ASSIGNMENT_TOKEN_HEADER,
  RecusalSubmissionSchema,
  type IssuedAidAssignmentPackage,
} from '@crowdsource.you/contracts';
import { Router, type Request } from 'express';

import { ApiError } from '../../http/apiError';
import { parseOrThrow } from '../../http/parseBody';
import { isPublicId } from '../../utils/identifiers';
import { requireJuror } from '../reviewer/jurorGate';
import { requestReviewer, requireReviewerSession } from '../reviewer/reviewerAuth';
import {
  aidPackage,
  authorizeAidAssignment,
  nextAidAssignment,
  recuseAidAssignment,
  submitAidVote,
} from './aidJury.service';

/**
 * The juror's routes for aid reviews, addressed by assignment like every other
 * case: `next` takes no parameter, and there is no way to ask for a review.
 */
export const aidJuryRouter: Router = Router();

function assignmentIdOf(value: unknown): string {
  if (typeof value !== 'string' || !isPublicId('aidAssignment', value)) {
    throw new ApiError('not_found', 'No such assignment.');
  }
  return value;
}

async function seatOf(request: Request) {
  const reviewer = requestReviewer(request);
  await requireJuror(reviewer);
  return authorizeAidAssignment(
    reviewer.reviewerId,
    assignmentIdOf(request.params.assignmentId),
    request.get(ASSIGNMENT_TOKEN_HEADER)?.trim() || null,
  );
}

aidJuryRouter.post(
  '/reviewer/aid-assignments/next',
  ...requireReviewerSession(),
  async (request, response) => {
    const reviewer = requestReviewer(request);
    await requireJuror(reviewer);
    const issued = await nextAidAssignment(reviewer.reviewerId);
    if (!issued) {
      response.status(204).end();
      return;
    }
    const body: IssuedAidAssignmentPackage = {
      ...(await aidPackage(issued.seat)),
      token: issued.token,
    };
    response.status(200).json(body);
  },
);

aidJuryRouter.get(
  '/reviewer/aid-assignments/:assignmentId',
  ...requireReviewerSession(),
  async (request, response) => {
    response.status(200).json(await aidPackage(await seatOf(request)));
  },
);

aidJuryRouter.post(
  '/reviewer/aid-assignments/:assignmentId/votes',
  ...requireReviewerSession(),
  async (request, response) => {
    const seat = await seatOf(request);
    const vote = parseOrThrow(AidVoteSubmissionSchema, request.body, 'The vote is not valid.');
    await submitAidVote(seat, vote);
    // Nothing about the panel or the tally: a juror learns neither.
    response.status(204).end();
  },
);

aidJuryRouter.post(
  '/reviewer/aid-assignments/:assignmentId/recuse',
  ...requireReviewerSession(),
  async (request, response) => {
    const seat = await seatOf(request);
    const recusal = parseOrThrow(
      RecusalSubmissionSchema,
      request.body,
      'The recusal is not valid.',
    );
    await recuseAidAssignment(seat, recusal.reason);
    response.status(204).end();
  },
);
