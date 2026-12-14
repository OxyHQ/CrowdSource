import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import {
  AidAppealRequestSchema,
  AidAssignmentPackageSchema,
  AidConsentRequestSchema,
  AidReviewMaterialSchema,
  AidReviewRequestSchema,
  AidVoteSubmissionSchema,
} from '../aid-reviews.js';

/**
 * What a jury can be shown about somebody asking for aid is a closed shape:
 * nothing about who they are, and no figure about their standing, has anywhere
 * to go.
 */
const request = {
  externalReviewId: 'aid_1',
  consentId: 'consent_1',
  language: 'es',
  denial: { reason: 'The household income was above the limit.' },
  criteria: [{ ruleId: 'income_limit', text: 'Monthly income under the limit.' }],
  activity: [{ activityId: 'a1', description: 'Lost the job in March.', occurredOn: '2026-03-02' }],
};

/** Every profile, identity and Ethos field the contract must have no room for. */
const FORBIDDEN = [
  'name',
  'displayName',
  'fullName',
  'handle',
  'username',
  'bio',
  'description_of_applicant',
  'photo',
  'avatar',
  'picture',
  'profile',
  'applicantUserId',
  'oxyUserId',
  'email',
  'phone',
  'address',
  'dateOfBirth',
  'ethos',
  'ethosScore',
  // Its name before the rename: still a figure, still refused.
  'reputation',
  'reputationScore',
  'trustTier',
  'trustLevel',
  'score',
  'points',
  'karma',
  'metadata',
];

const places: [string, (extra: Record<string, unknown>) => unknown][] = [
  ['the request', (extra) => ({ ...request, ...extra })],
  ['the denial', (extra) => ({ ...request, denial: { ...request.denial, ...extra } })],
  ['a criterion', (extra) => ({ ...request, criteria: [{ ...request.criteria[0], ...extra }] })],
  [
    'an activity entry',
    (extra) => ({ ...request, activity: [{ ...request.activity[0], ...extra }] }),
  ],
];

describe('the aid review request', () => {
  it('accepts the minimum', () => {
    expect(AidReviewRequestSchema.safeParse(request).success).toBe(true);
    expect(AidReviewRequestSchema.safeParse({ ...request, activity: [] }).success).toBe(true);
  });

  it.each(places)('refuses any profile or Ethos field on %s', (_where, withExtra) => {
    for (const field of FORBIDDEN) {
      expect(AidReviewRequestSchema.safeParse(withExtra({ [field]: 'x' })).success, field).toBe(
        false,
      );
    }
  });

  it('has no number anywhere, so a figure has nowhere to travel', () => {
    for (const schema of [
      AidReviewMaterialSchema,
      AidReviewRequestSchema,
      AidAssignmentPackageSchema,
      AidAppealRequestSchema,
      AidConsentRequestSchema,
      AidVoteSubmissionSchema,
    ]) {
      const json = JSON.stringify(z.toJSONSchema(schema, { io: 'input' }));
      expect(json).not.toMatch(/"type":"(number|integer)"/);
      // Nor an open object: every object names its properties and takes no other.
      expect(json).not.toMatch(/"additionalProperties":(true|\{)/);
    }
  });

  it('refuses a repeated criterion or activity key', () => {
    expect(
      AidReviewRequestSchema.safeParse({
        ...request,
        criteria: [request.criteria[0], request.criteria[0]],
      }).success,
    ).toBe(false);
    expect(
      AidReviewRequestSchema.safeParse({
        ...request,
        activity: [request.activity[0], request.activity[0]],
      }).success,
    ).toBe(false);
  });

  it('requires the consent the applicant actually gave', () => {
    const { consentId: _consentId, ...without } = request;
    expect(AidReviewRequestSchema.safeParse(without).success).toBe(false);
    expect(AidConsentRequestSchema.safeParse({ consentVersion: '1', accepted: true }).success).toBe(
      true,
    );
    expect(
      AidConsentRequestSchema.safeParse({ consentVersion: '1', accepted: false }).success,
    ).toBe(false);
  });
});
