import type { SourceWeightConfig } from './catalog/catalogSchema';

/**
 * Source weight `sw-v1`: a pure function of what the ledger and the reviews say
 * about a SOURCE (one operator, however many applications), per category.
 *
 * `w = clamp(0.5 + 0.6*F + 0.25*U + 0.15*A, 0.5, 1.5)`
 *  - `F = upheld / (reviewed + 20)`: reliability, shrunk toward 0 so a new source
 *    starts at 0.5 and earns its way up by having events survive jury or appeal.
 *  - `U = min(1, log10(1 + verified active Oxy users in 90 days) / 6)`: users Oxy
 *    verified, never a figure the tenant states about itself.
 *  - `A = min(1, log2(1 + months) / log2(37))`: saturates at three years.
 *
 * There is DELIBERATELY no input for payment, plan, Plus, being an Oxy application
 * or any commercial relationship. The parameter type is the whole list of what can
 * move the figure.
 */
export interface SourceMetrics {
  readonly upheld: number;
  readonly reviewed: number;
  readonly verifiedUsers90d: number;
  readonly ageMonths: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function computeSourceWeight(config: SourceWeightConfig, metrics: SourceMetrics): number {
  const reviewed = Math.max(0, metrics.reviewed);
  const upheld = clamp(metrics.upheld, 0, reviewed);
  const f = upheld / (reviewed + config.reliability.priorReviewed);
  const u = Math.min(
    1,
    Math.log10(1 + Math.max(0, metrics.verifiedUsers90d)) / config.users.saturationLog10,
  );
  const a = Math.min(
    1,
    Math.log2(1 + Math.max(0, metrics.ageMonths)) / Math.log2(1 + config.age.saturationMonths),
  );
  return clamp(
    config.intercept +
      config.reliability.coefficient * f +
      config.users.coefficient * u +
      config.age.coefficient * a,
    config.clamp.min,
    config.clamp.max,
  );
}

/** Monthly recompute with smoothing: `smoothing * old + (1 - smoothing) * computed`. */
export function smoothSourceWeight(
  config: SourceWeightConfig,
  previous: number | null,
  computed: number,
): number {
  if (previous === null) return computed;
  return config.smoothing * previous + (1 - config.smoothing) * computed;
}
