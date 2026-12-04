/**
 * Bumped whenever the algorithm, the panel table or the constraints change.
 *
 * §8.5 requires it on the record because a decision is only explainable under
 * the rules it was made with. Two draws with the same seed and different rules
 * versions are not expected to agree, and without this field nobody could tell
 * that apart from a bug.
 *
 * Its own module so that anything drawing a panel can name it without importing
 * the moderation draw (`aidReputationBoundary.test.ts`).
 */
export const SORTITION_RULES_VERSION = '2026.2';
