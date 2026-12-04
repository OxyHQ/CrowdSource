import { randomUUID } from 'node:crypto';
import { TaxonomyCodeSchema, type TaxonomyCode } from '@crowdsource.you/contracts';
import { z } from 'zod';

import { getPostgresDatabase } from '../../db/postgres/database';
import {
  insertControlItem,
  listControlItems,
  retireControlItem,
  type ControlItemRow,
  type ControlItemUsage,
} from '../../db/postgres/repositories/controls';
import { CONTROL_OUTCOMES } from '../../domain/closedValues';
import { ApiError } from '../../http/apiError';
import { isOrdinaryCommunityCode } from '../triage/triage';

/**
 * The control bank, written by Trust & Safety (`console/trustSafety.routes.ts`).
 *
 * An item is immutable: a wrong one is retired and written again, so an answer a
 * juror was measured against can never change afterwards. Only ordinary
 * community material is accepted, because a control reaches jurors who consented
 * to nothing sensitive. The material is synthetic; a real case is never copied
 * here.
 */
export const ControlItemInputSchema = z.strictObject({
  /** The language of the material, as reviewers declare theirs. */
  language: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2}|-[0-9]{3})?$/),
  allegationCode: TaxonomyCodeSchema.refine(
    (code) => isOrdinaryCommunityCode(code as TaxonomyCode),
    {
      message: 'A control must be ordinary community material.',
    },
  ),
  material: z.string().trim().min(1).max(4_000),
  context: z.string().trim().min(1).max(4_000).optional(),
  expectedOutcome: z.enum(CONTROL_OUTCOMES),
});
export type ControlItemInput = z.infer<typeof ControlItemInputSchema>;

export function createControlItem(
  input: ControlItemInput,
  createdByOxyUserId: string,
): Promise<ControlItemRow> {
  return insertControlItem(getPostgresDatabase(), {
    itemId: `ctl_${randomUUID().replace(/-/g, '')}`,
    language: input.language,
    allegationCode: input.allegationCode,
    material: input.material,
    context: input.context ?? null,
    expectedOutcome: input.expectedOutcome,
    status: 'active',
    createdByOxyUserId,
    retiredByOxyUserId: null,
  });
}

export function controlItemsWithUsage(): Promise<ControlItemUsage[]> {
  return listControlItems(getPostgresDatabase());
}

export async function retireItem(itemId: string, byOxyUserId: string): Promise<ControlItemRow> {
  const retired = await retireControlItem(getPostgresDatabase(), itemId, byOxyUserId);
  if (!retired) throw new ApiError('not_found', 'No such active control item.');
  return retired;
}

/** What the staff surface returns about one item, answer included. */
export function controlItemView(item: ControlItemRow | ControlItemUsage) {
  return {
    itemId: item.itemId,
    language: item.language,
    allegationCode: item.allegationCode,
    material: item.material,
    context: item.context,
    expectedOutcome: item.expectedOutcome,
    status: item.status,
    createdAt: item.createdAt.toISOString(),
    ...('issued' in item
      ? { issued: item.issued, graded: item.graded, correct: item.correct }
      : { issued: 0, graded: 0, correct: 0 }),
  };
}
