/**
 * Aid reviews: a person asks a jury to look again at a denial of aid.
 *
 * A case type of its own, opened by the applicant (an Oxy service acting for
 * them on its declared first-party authority, oxy ADR 0066) and never by an
 * application on its own. A new jury of five decides it by three of five, the
 * applicant may appeal to another new jury, and every outcome carries a
 * statement of reasons.
 *
 * ## What cannot be sent, structurally
 *
 * The jury receives the denial reason, the need criteria that were applied and
 * the activity the applicant chose to submit. Nothing else. Every object here is
 * strict and none has an open bag, so there is no field a name, a handle, a bio,
 * a photo or any profile could travel in, and there is no number anywhere, so
 * there is nowhere to put an Ethos figure. Nothing in aid reviews reads
 * Ethos, and no outcome writes any.
 *
 * Free text is the one thing a schema cannot police: whoever composes a request
 * must not write a person's name into the denial reason or the activity.
 */

import { z } from 'zod';

import { ExternalIdSchema, LanguageTagSchema, TimestampSchema } from './primitives.js';

/** The consent the applicant gives. A changed text is a new version. */
export const AID_CONSENT_VERSION = '1';

export const AID_PANEL_SIZE = 5;
/** Votes for one position that decide an aid review, and only an aid review. */
export const AID_DECIDING_VOTES = 3;
/**
 * Calendar months after a decision in which the applicant may appeal it: at
 * least six, never fewer (Oxy Terms §9.1; DSA art. 20(1)). Replaces the 30-day
 * `AID_APPEAL_WINDOW_DAYS`. This is the right to appeal, not how long the
 * review's content is kept (retention).
 */
export const AID_APPEAL_WINDOW_MONTHS = 6;

export const AID_TEXT_MAX_LENGTH = 4_000;
export const AID_CRITERIA_MAX = 30;
export const AID_ACTIVITY_MAX = 30;

const aidText = z.string().trim().min(1).max(AID_TEXT_MAX_LENGTH);
/** The caller's own key for a criterion or an activity entry: a token, never prose. */
const aidKey = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/);
const idempotencyId = z.string().min(1).max(128);

export const AID_REVIEW_STATUSES = ['in_review', 'decided'] as const;
export const AidReviewStatusSchema = z.enum(AID_REVIEW_STATUSES);
export type AidReviewStatus = z.infer<typeof AidReviewStatusSchema>;

/**
 * `inconclusive` is its own outcome: five people who did not agree have not
 * upheld the denial, and a caller must not read it as though they had.
 */
export const AID_OUTCOMES = [
  'denial_upheld',
  'denial_overturned',
  'insufficient_information',
  'inconclusive',
] as const;
export const AidOutcomeSchema = z.enum(AID_OUTCOMES);
export type AidOutcome = z.infer<typeof AidOutcomeSchema>;

export const AID_POSITIONS = [
  'uphold_denial',
  'overturn_denial',
  'insufficient_information',
] as const;
export const AidPositionSchema = z.enum(AID_POSITIONS);
export type AidPosition = z.infer<typeof AidPositionSchema>;

export const AID_CRITERION_FINDINGS = ['met', 'not_met', 'unclear'] as const;
export const AidCriterionFindingSchema = z.enum(AID_CRITERION_FINDINGS);
export type AidCriterionFinding = z.infer<typeof AidCriterionFindingSchema>;

// --- the application API ------------------------------------------------------

/** `POST /v1/aid-reviews/consents`: the applicant's consent, before any case exists. */
export const AidConsentRequestSchema = z.strictObject({
  consentVersion: z.literal(AID_CONSENT_VERSION),
  accepted: z.literal(true),
});
export type AidConsentRequest = z.infer<typeof AidConsentRequestSchema>;

export const AidConsentSchema = z.looseObject({
  consentId: idempotencyId,
  consentVersion: z.string(),
  acceptedAt: TimestampSchema,
});
export type AidConsent = z.infer<typeof AidConsentSchema>;

export const AidCriterionSchema = z.strictObject({
  ruleId: aidKey,
  /** The need criterion as it was applied to the applicant. */
  text: aidText,
});
export type AidCriterion = z.infer<typeof AidCriterionSchema>;

export const AidActivitySchema = z.strictObject({
  activityId: aidKey,
  description: aidText,
  occurredOn: z.iso.date().optional(),
});
export type AidActivity = z.infer<typeof AidActivitySchema>;

function uniqueBy<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

/** The whole of what a jury is shown. */
export const AidReviewMaterialSchema = z.strictObject({
  denial: z.strictObject({ reason: aidText }),
  criteria: z
    .array(AidCriterionSchema)
    .min(1)
    .max(AID_CRITERIA_MAX)
    .refine((items) => uniqueBy(items, (item) => item.ruleId), 'ruleId must be unique'),
  /** Only what the applicant chose to submit. May be empty. */
  activity: z
    .array(AidActivitySchema)
    .max(AID_ACTIVITY_MAX)
    .refine((items) => uniqueBy(items, (item) => item.activityId), 'activityId must be unique'),
});
export type AidReviewMaterial = z.infer<typeof AidReviewMaterialSchema>;

/** `POST /v1/aid-reviews`. */
export const AidReviewRequestSchema = AidReviewMaterialSchema.extend({
  /** The caller's own id for this review: a retry with it returns the same review. */
  externalReviewId: ExternalIdSchema,
  consentId: idempotencyId,
  /** The language of the texts; jurors who read it are drawn. */
  language: LanguageTagSchema,
});
export type AidReviewRequest = z.infer<typeof AidReviewRequestSchema>;

/** `POST /v1/aid-reviews/{aidReviewId}/appeal`. */
export const AidAppealRequestSchema = z.strictObject({
  /** What the applicant wants the new jury to consider, in their words. */
  statement: aidText.optional(),
});
export type AidAppealRequest = z.infer<typeof AidAppealRequestSchema>;

/**
 * Why the outcome is what it is. Composed by CrowdSource from the votes: counts
 * and, per criterion, what the deciding jurors found. No juror writes free text,
 * so a statement can carry nothing about anybody.
 */
export const AidStatementSchema = z.looseObject({
  summary: z.string(),
  panelSize: z.number().int(),
  agreeingVotes: z.number().int(),
  criteria: z.array(z.looseObject({ ruleId: z.string(), finding: AidCriterionFindingSchema })),
});
export type AidStatement = z.infer<typeof AidStatementSchema>;

export const AidDecisionSchema = z.looseObject({
  /** 1 for the first jury, 2 for the appeal jury. */
  revision: z.number().int().positive(),
  outcome: AidOutcomeSchema,
  statement: AidStatementSchema,
  publishedAt: TimestampSchema,
});
export type AidDecision = z.infer<typeof AidDecisionSchema>;

export const AidReviewSchema = z.looseObject({
  aidReviewId: idempotencyId,
  externalReviewId: ExternalIdSchema,
  status: AidReviewStatusSchema,
  revision: z.number().int().positive(),
  openedAt: TimestampSchema,
  /** The decision in force; absent while a jury is reviewing. */
  decision: AidDecisionSchema.optional(),
  /** Until when the decision in force may be appealed; absent when it may not. */
  appealableUntil: TimestampSchema.optional(),
});
export type AidReview = z.infer<typeof AidReviewSchema>;

// --- the reviewer API -----------------------------------------------------------

/**
 * One aid assignment as a juror sees it. Strict, and without the applicant, the
 * application, the revision or the review's id: the assignment is the only handle.
 */
export const AidAssignmentPackageSchema = z.strictObject({
  assignmentId: idempotencyId,
  expiresAt: TimestampSchema,
  language: LanguageTagSchema,
  denial: AidReviewMaterialSchema.shape.denial,
  criteria: z.array(AidCriterionSchema),
  activity: z.array(AidActivitySchema),
  /** The applicant's own words when contesting an earlier decision, unverified. */
  applicantStatement: z.string().optional(),
  watermark: z.string().min(1).max(64),
});
export type AidAssignmentPackage = z.infer<typeof AidAssignmentPackageSchema>;

export const IssuedAidAssignmentPackageSchema = AidAssignmentPackageSchema.extend({
  token: z.string().min(1).max(128),
});
export type IssuedAidAssignmentPackage = z.infer<typeof IssuedAidAssignmentPackageSchema>;

/** `POST /v1/reviewer/aid-assignments/{assignmentId}/votes`. */
export const AidVoteSubmissionSchema = z.strictObject({
  position: AidPositionSchema,
  /** One finding for every criterion of the package. */
  criteria: z
    .array(z.strictObject({ ruleId: aidKey, finding: AidCriterionFindingSchema }))
    .min(1)
    .max(AID_CRITERIA_MAX)
    .refine((items) => uniqueBy(items, (item) => item.ruleId), 'ruleId must be unique'),
});
export type AidVoteSubmission = z.infer<typeof AidVoteSubmissionSchema>;
