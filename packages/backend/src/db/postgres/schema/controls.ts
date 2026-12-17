import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

import { createdAt, inList, timestamptz, updatedAt } from '@oxy.so/db';

import { CONTROL_ITEM_STATUSES, CONTROL_OUTCOMES } from '../../../domain/closedValues';

/**
 * Known-answer control cases (§9.7; `modules/controls/`).
 *
 * The material and its answer live here and nowhere else: this repository is
 * public, so an item committed to it would be an answer key anybody can read.
 * Trust & Safety writes them; no reviewer or application route returns one.
 *
 * Neither table has a tenant. A control belongs to nobody's application, and the
 * case a juror sees is created under the internal control tenant.
 */
export const controlItems = pgTable(
  'control_items',
  {
    itemId: text('item_id').primaryKey(),
    language: text('language').notNull(),
    allegationCode: text('allegation_code').notNull(),
    /** The material a juror judges. Synthetic: never a real case. */
    material: text('material').notNull(),
    /** Optional surrounding context, shown as a context resource. */
    context: text('context'),
    expectedOutcome: text('expected_outcome').notNull(),
    status: text('status').notNull(),
    createdByOxyUserId: text('created_by_oxy_user_id').notNull(),
    retiredByOxyUserId: text('retired_by_oxy_user_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('control_items_status_language_idx').on(table.status, table.language),
    check(
      'control_items_status_check',
      sql`${table.status} in (${sql.raw(inList(CONTROL_ITEM_STATUSES))})`,
    ),
    check(
      'control_items_expected_outcome_check',
      sql`${table.expectedOutcome} in (${sql.raw(inList(CONTROL_OUTCOMES))})`,
    ),
  ],
);

/** One control put in front of one reviewer, and how they answered. */
export const controlAssignments = pgTable(
  'control_assignments',
  {
    assignmentId: text('assignment_id').primaryKey(),
    itemId: text('item_id').notNull(),
    reviewerId: text('reviewer_id').notNull(),
    caseId: text('case_id').notNull(),
    /** The family reliability this answer is measured in. */
    family: text('family').notNull(),
    expectedOutcome: text('expected_outcome').notNull(),
    issuedAt: timestamptz().notNull(),
    gradedAt: timestamptz(),
    correct: boolean('correct'),
    /** When the weekly settlement applied the answer. */
    settledAt: timestamptz(),
    /**
     * When that settlement moved something about the juror: their reliability in the family, or
     * the Ethos point a right answer reports. Null until settled, and for a settled answer that
     * moved nothing. It is the date a control case's 7 months count from
     * (`controlCaseRetentionDueAt`): a graded vote that changes a figure affects that juror.
     */
    figuresChangedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    /** A reviewer never meets the same control twice: they would know it. */
    uniqueIndex('control_assignments_reviewer_item_key').on(table.reviewerId, table.itemId),
    index('control_assignments_item_idx').on(table.itemId),
    check(
      'control_assignments_expected_outcome_check',
      sql`${table.expectedOutcome} in (${sql.raw(inList(CONTROL_OUTCOMES))})`,
    ),
    check(
      'control_assignments_graded_check',
      sql`(${table.gradedAt} is null) = (${table.correct} is null)`,
    ),
  ],
);
