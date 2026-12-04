/**
 * How long case content and jury votes are kept (catalog legal rules §6, privacy
 * notice §7): 30 days after the final decision, or after an appeal is resolved if
 * that is later. A constant, because it is a promise published to people; the
 * envelope's `retentionDays` neither shortens nor extends it.
 */
export const CASE_RETENTION_DAYS = 30;

export function retentionDueAt(from: Date): Date {
  return new Date(from.getTime() + CASE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}
