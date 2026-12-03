import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { ReviewerState, TaxonomyFamily } from '@crowdsource.you/contracts';

import { TRAINING_MODULES } from '../../modules/reviewer/calibration';
import { personhoodConfidence } from '../../modules/reviewer/personhood';
import {
  reviewerProfiles,
  type ReviewerPrincipalLink,
  type ReviewerProfileDocument,
} from '../../modules/reviewer/reviewer.collection';

/**
 * Support for the reviewer and sortition integration tests.
 *
 * ## Reviewer profiles are GLOBAL, and that shapes every test here
 *
 * A case belongs to one tenant; a reviewer belongs to none. So a reviewer this
 * file creates is a candidate for every case in the database, including the ones
 * other test files are running concurrently against the same replica set. A
 * panel that quietly drew somebody else's reviewers would make two suites fail
 * each other in ways that look like a broken selector.
 *
 * The isolation is the pair §8.2 checks: a reviewer is eligible only for a case
 * whose every alleged FAMILY they accept and whose LANGUAGE they hold. A file
 * whose reviewers sit in a `(family, language)` cell no other file uses can
 * therefore neither draw somebody else's jury nor be drawn into one. That is the
 * same mechanism the product uses, which is the point: the test isolation is the
 * feature, not a fixture trick. Both axes are needed — there are eleven families
 * and more blocks wanting an exclusive pool than that.
 *
 * ## Where the cells are assigned — NOT here, and no longer by convention
 *
 * `reviewerAxes.ts` in this directory owns the whole assignment, and
 * `reviewerAxes.test.ts` fails the build if two files claim one cell or if a file
 * that seeds reviewers claims none. Read the cell for a suite through
 * `reviewerAxesFor(import.meta.url)`; never write a family or a language literal
 * into a test file.
 *
 * This used to be a rule stated here and restated, per file, in each suite's own
 * header — and it did not hold. `reviewerAppContract.integration.test.ts` and
 * `appeals.integration.test.ts` both took `(harassment, ast)`, each with a
 * comment asserting the pair was unique, and the suite stayed green only for as
 * long as the execution order made it not matter. Nobody was careless: the
 * information needed to notice was spread across eleven files, so no reader had
 * it. That is what the registry changes.
 */

/**
 * Stands in for `createOptionalOxyAuth` in the integration tests.
 *
 * It replaces exactly one thing: the network call that asks Oxy whether a bearer
 * token is a real session. Everything downstream is the real code — the missing
 * session still produces this service's own `401` through `requireReviewerSession`,
 * and the profile is still created and resolved by `ensureReviewerProfile`. So
 * the AUTHORISATION rules this phase owns are exercised for real, and only the
 * AUTHENTICATION that belongs to `@oxy.so/core` is stubbed. What Oxy says about
 * the person is faked alongside it (`jurorIdentity.ts`), imported here lazily so
 * this module pulls in nothing before a suite's `mock.module`.
 */
export function stubOxySession(): RequestHandler {
  return (request, _response, next) => {
    const userId = request.get('x-test-oxy-user');
    if (userId) {
      Reflect.set(request, 'userId', userId);
      const languages = request.get('x-test-oxy-languages');
      Reflect.set(request, 'user', {
        id: userId,
        ...(languages === undefined ? {} : { languages: languages.split(',') }),
      });
    }
    import('./jurorIdentity').then(({ installJurorIdentities }) => {
      installJurorIdentities();
      next();
    }, next);
  };
}

export interface ReviewerFixture {
  readonly reviewerId: string;
  readonly oxyUserId: string;
}

export interface CreateReviewerOptions {
  /** Half of the isolation cell. Comes from `reviewerAxes.ts` — see above. */
  readonly family: TaxonomyFamily;
  readonly state?: ReviewerState;
  readonly reliability?: number;
  readonly completedReviewCount?: number;
  readonly languages?: readonly string[];
  readonly specialistCategories?: readonly TaxonomyFamily[];
  readonly riskClusterId?: string | null;
  readonly communityLocale?: string | null;
  readonly principalLinks?: readonly ReviewerPrincipalLink[];
  readonly declaredConflictApplications?: readonly string[];
  readonly available?: boolean;
  readonly maxSensitivityRank?: number;
  readonly consentedSensitiveCategories?: readonly TaxonomyFamily[];
  readonly samplingKey?: number;
}

/**
 * A reviewer who is eligible by default.
 *
 * Written straight to the collection rather than driven through the onboarding
 * routes, because the tests that USE this are about the draw. The onboarding
 * path — applicant to calibrating to community, and the personhood score that
 * gate depends on — is exercised end to end by `reviewerOnboarding.integration.test.ts`,
 * and `personhoodConfidence` is called here rather than hard-coded so a fixture
 * cannot claim an eligibility the real rules would not grant.
 */
export async function createReviewer(options: CreateReviewerOptions): Promise<ReviewerFixture> {
  // A draw asks Oxy about whoever it picks; the fake answers for fixtures.
  (await import('./jurorIdentity')).installJurorIdentities();
  const now = new Date();
  const reviewerId = `rvw_${randomUUID().replace(/-/g, '')}`;
  const oxyUserId = `oxy_${randomUUID().replace(/-/g, '')}`;

  const document: ReviewerProfileDocument = {
    reviewerId,
    oxyUserId,
    state: options.state ?? 'community',
    accountActive: true,
    oxyRealPerson: true,
    oxyAgeBand: 'adult',
    identityCheckedAt: now,
    suspectedSockPuppet: false,
    riskClusterId: options.riskClusterId ?? null,
    communityLocale: options.communityLocale ?? null,
    languages: [...(options.languages ?? ['es'])],
    categories: [options.family],
    specialistCategories: [...(options.specialistCategories ?? [])],
    maxSensitivityRank: options.maxSensitivityRank ?? 0,
    consentedSensitiveCategories: [...(options.consentedSensitiveCategories ?? [])],
    declaredConflictApplications: [...(options.declaredConflictApplications ?? [])],
    /**
     * §13.7's acceptance, set because a real reviewer at any drawable state has
     * given it — `openCalibrationIfReady` will not open the gate without it and
     * `eligibilityRejection` refuses a profile that lacks it. A fixture that
     * omitted it would be a reviewer the draw refuses, which is not what any test
     * using this helper is about.
     */
    rulesAcceptedAt: now,
    available: options.available ?? true,
    dailyReviewLimit: 20,
    trainingCompletedModules: TRAINING_MODULES.map((module) => module.moduleId),
    trainingCompletedAt: now,
    calibrationPassedAt: now,
    calibrationScore: 0.9,
    calibrationAttempts: 1,
    lastCalibrationAt: now,
    reliabilityByCategory: { [options.family]: options.reliability ?? 0.9 },
    completedReviewCount: options.completedReviewCount ?? 0,
    // Derived, never asserted: a fixture that hard-coded this could grant itself
    // an eligibility the real rules refuse.
    personhoodConfidence: personhoodConfidence({
      accountActive: true,
      oxyRealPerson: true,
      trainingCompletedAt: now,
      calibrationPassedAt: now,
      suspectedSockPuppet: false,
    }),
    samplingKey: options.samplingKey ?? Math.random(),
    principalLinks: [...(options.principalLinks ?? [])],
    suspendedUntil: null,
    createdAt: now,
    updatedAt: now,
  };

  await reviewerProfiles.insertOne(document);
  return { reviewerId, oxyUserId };
}

/**
 * A pool big enough for a round-1 panel with room to spare.
 *
 * Two thirds are reliable and experienced, one third are calibrated newcomers,
 * so §8.3's slots all have somebody to draw from and a panel that ignored slots
 * would be visible.
 */
export async function createReviewerPool(
  family: TaxonomyFamily,
  size: number,
  languages?: readonly string[],
): Promise<ReviewerFixture[]> {
  const created: ReviewerFixture[] = [];
  for (let index = 0; index < size; index += 1) {
    created.push(
      await createReviewer({
        family,
        ...(languages === undefined ? {} : { languages }),
        reliability: index % 3 === 2 ? 0.4 : 0.9,
        completedReviewCount: index % 3 === 2 ? 0 : 40,
      }),
    );
  }
  return created;
}
