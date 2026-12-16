/**
 * `date` plus whole calendar months, in UTC.
 *
 * A calendar month is not a fixed number of days, so a deadline a published text
 * states in months ("at least six months", Terms §9.1) is computed here and never
 * as `days * DAY_MS`. A day that does not exist in the target month rolls into the
 * next one (31 August plus six months is 3 March, not 28 February): the result is
 * never EARLIER than the stated number of months, which is the direction a
 * person's right to appeal must err in.
 */
export function monthsAfter(date: Date, months: number): Date {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}
