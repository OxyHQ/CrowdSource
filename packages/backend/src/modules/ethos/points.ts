/**
 * Points arithmetic in integer hundredths.
 *
 * The ledger stores two decimals (`numeric(12,2)`) because the next catalog pays
 * 0.01 for a published post. Summing those as floats drifts (a thousand 0.01s is
 * 9.999999999999831), and a balance that is off by a hair is a balance nobody can
 * reconcile against the ledger. So every sum is taken over integers and divided
 * once, at the end, which is exact for any two-decimal input.
 */

/** Hundredths of a point, as an integer. Exact for any value with two decimals. */
export function toCenti(points: number): number {
  return Math.round(points * 100);
}

/** The point figure for an integer count of hundredths. */
export function fromCenti(centi: number): number {
  return centi / 100;
}

/** Round to two decimals the way the ledger stores it. */
export function roundPoints(points: number): number {
  return fromCenti(toCenti(points));
}
