import { describe, expect, it } from 'bun:test';

import { countryOf } from '../modules/reviewer/community';
import {
  panelSpecFor,
  PREFERRED_JURORS_PER_COUNTRY,
  type SlotType,
} from '../modules/sortition/panelSpec';
import { SEED_BYTES } from '../modules/sortition/seededRandom';
import {
  drawPanel,
  type PanelDrawInput,
  type SeatedReviewer,
  type WeightedCandidate,
} from '../modules/sortition/weightedSampling';

/**
 * Juries spread across countries: one juror per country while the pool allows,
 * the preference relaxed one step at a time instead of a refusal, and never at
 * the cost of the slot's class, the reliability floor or the community limit.
 *
 * The country is the region of the locale the juror chose for their Oxy account
 * (`reviewer/community.ts`): nothing new is collected.
 */

const ALL_SLOTS: readonly SlotType[] = [
  'reliable_general',
  'category_specialist',
  'intermediate',
  'calibrated_newcomer',
];

let counter = 0;
function candidate(community: string | null, overrides: Partial<WeightedCandidate> = {}) {
  counter += 1;
  return {
    reviewerId: `rvw_${String(counter).padStart(5, '0')}`,
    selectionWeight: 1,
    reliability: 0.9,
    riskClusterId: null,
    community,
    eligibleSlots: ALL_SLOTS,
    ...overrides,
  } satisfies WeightedCandidate;
}

/** `count` candidates of each locale, so a country is plentiful or scarce on purpose. */
function poolOf(shape: Readonly<Record<string, number>>): WeightedCandidate[] {
  return Object.entries(shape).flatMap(([community, count]) =>
    Array.from({ length: count }, () => candidate(community === 'none' ? null : community)),
  );
}

function draw(round: number, candidates: WeightedCandidate[], seed: number, extra = {}) {
  const spec = panelSpecFor('community', round);
  const input: PanelDrawInput = {
    spec,
    candidates,
    seed: Buffer.alloc(SEED_BYTES, seed),
    slots: spec.slots,
    incumbents: [],
    affinityBlocked: new Map(),
    ...extra,
  };
  const outcome = drawPanel(input);
  if (!outcome.ok) throw new Error(`Expected a panel, got a refusal: ${outcome.reason}`);
  return outcome.seats;
}

function perCountry(seats: readonly { readonly community: string | null }[]): number[] {
  const counts = new Map<string, number>();
  for (const seat of seats) {
    const country = countryOf(seat.community) ?? 'none';
    counts.set(country, (counts.get(country) ?? 0) + 1);
  }
  return [...counts.values()].sort();
}

const SEEDS = Array.from({ length: 40 }, (_unused, index) => index + 1);

describe('the country of an account', () => {
  it('is the region of the locale, in capitals', () => {
    expect(countryOf('es-AR')).toBe('AR');
    expect(countryOf('pt-BR')).toBe('BR');
    expect(countryOf('zh-TW')).toBe('TW');
  });

  it('is null when the locale names none, or there is no locale', () => {
    expect(countryOf('es')).toBeNull();
    expect(countryOf(null)).toBeNull();
    expect(countryOf(undefined)).toBeNull();
    expect(countryOf('not a locale')).toBeNull();
  });

  it('prefers one juror per country', () => {
    expect(PREFERRED_JURORS_PER_COUNTRY).toBe(1);
  });
});

describe('one juror per country while the pool allows', () => {
  it('seats every juror of a seven-seat panel from a different country when eight are on offer', () => {
    const countries = ['ES', 'AR', 'MX', 'CO', 'CL', 'PE', 'UY', 'EC'];
    for (const seed of SEEDS) {
      const pool = countries.flatMap((country) =>
        Array.from({ length: 6 }, () => candidate(`es-${country}`)),
      );
      const seats = draw(3, pool, seed);
      expect(seats).toHaveLength(7);
      expect(perCountry(seats)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    }
  });

  it('finds the two minority countries in a lopsided pool, every time', () => {
    // 28 Spanish locales against one Argentine and one Mexican: without the
    // preference a panel of three is almost always all Spain.
    for (const seed of SEEDS) {
      const seats = draw(1, poolOf({ 'es-ES': 28, 'es-AR': 1, 'es-MX': 1 }), seed);
      expect(perCountry(seats)).toEqual([1, 1, 1]);
    }
  });
});

describe('relaxing the cap rather than failing', () => {
  it('goes to two a country, and no further, when three countries must fill five seats', () => {
    for (const seed of SEEDS) {
      const seats = draw(2, poolOf({ 'es-ES': 10, 'es-AR': 10, 'es-MX': 10 }), seed);
      expect(seats).toHaveLength(5);
      expect(perCountry(seats)).toEqual([1, 2, 2]);
    }
  });

  it('seats a whole panel from one country when that is all there is', () => {
    for (const seed of SEEDS) {
      const seats = draw(3, poolOf({ 'es-ES': 30 }), seed);
      expect(seats).toHaveLength(7);
    }
  });

  it('relaxes only as far as the seat needs: a scarce country is used once, then the rest spread', () => {
    // Two countries, 5 seats: 3 + 2 is the flattest panel there is.
    for (const seed of SEEDS) {
      const seats = draw(2, poolOf({ 'es-ES': 20, 'es-AR': 20 }), seed);
      expect(perCountry(seats)).toEqual([2, 3]);
    }
  });

  it('never holds back a juror whose locale names no country', () => {
    for (const seed of SEEDS) {
      const seats = draw(3, poolOf({ es: 30 }), seed);
      expect(seats).toHaveLength(7);
    }
  });

  it('counts the incumbents of a replacement draw', () => {
    const incumbents: SeatedReviewer[] = [0, 1].map((index) => ({
      reviewerId: `rvw_in_${index}`,
      slotType: 'reliable_general' as const,
      filledAs: 'reliable_general' as const,
      reliability: 0.9,
      riskClusterId: null,
      community: 'es-AR',
    }));
    for (const seed of SEEDS) {
      const seats = draw(1, poolOf({ 'es-AR': 20, 'es-MX': 1 }), seed, {
        slots: ['calibrated_newcomer'] satisfies SlotType[],
        incumbents,
      });
      // The incumbents are two Argentines; the one seat goes to the Mexican.
      expect(seats.at(-1)?.community).toBe('es-MX');
    }
  });
});

describe('what the preference never does', () => {
  it('never lowers the slot: a specialist seat is filled by a specialist of a seated country', () => {
    const specialist = candidate('es-ES', {
      eligibleSlots: ['category_specialist', 'reliable_general'],
    });
    const generals = Array.from({ length: 10 }, () =>
      candidate('es-FR', { eligibleSlots: ['reliable_general'] }),
    );
    const incumbents: SeatedReviewer[] = [
      {
        reviewerId: 'rvw_in_0',
        slotType: 'reliable_general',
        filledAs: 'reliable_general',
        reliability: 0.9,
        riskClusterId: null,
        community: 'es-ES',
      },
    ];
    for (const seed of SEEDS) {
      const spec = panelSpecFor('community', 1);
      const outcome = drawPanel({
        spec,
        candidates: [specialist, ...generals],
        seed: Buffer.alloc(SEED_BYTES, seed),
        slots: ['category_specialist'],
        incumbents,
        affinityBlocked: new Map(),
      });
      if (!outcome.ok) throw new Error('expected a panel');
      const seat = outcome.seats.at(-1);
      expect(seat?.reviewerId).toBe(specialist.reviewerId);
      expect(seat?.filledAs).toBe('category_specialist');
    }
  });

  it('keeps the community limit: two locales of one country are still limited', () => {
    // Spain's two locales are one country AND two communities; the limit of two
    // per community still binds when the country preference cannot spread them.
    for (const seed of SEEDS) {
      const seats = draw(1, poolOf({ 'es-ES': 25, 'ca-ES': 5 }), seed);
      expect(seats.filter((seat) => seat.community === 'es-ES').length).toBeLessThanOrEqual(2);
    }
  });

  it('keeps the reliability floor: a fresh country does not outrank a reliable juror it needs', () => {
    const reliable = Array.from({ length: 10 }, () => candidate('es-ES', { reliability: 0.9 }));
    const unreliable = [
      candidate('es-AR', { reliability: 0.3 }),
      candidate('es-MX', { reliability: 0.3 }),
    ];
    for (const seed of SEEDS) {
      const spec = panelSpecFor('community', 1);
      const outcome = drawPanel({
        spec,
        candidates: [...reliable, ...unreliable],
        seed: Buffer.alloc(SEED_BYTES, seed),
        slots: spec.slots,
        incumbents: [],
        affinityBlocked: new Map(),
      });
      if (!outcome.ok) throw new Error('expected a panel');
      // §8.3: two of three must clear the reliability minimum.
      expect(outcome.seats.filter((seat) => seat.reliability >= 0.7).length).toBeGreaterThanOrEqual(
        2,
      );
    }
  });

  it('is reproducible: the same seed draws the same panel', () => {
    const pool = poolOf({ 'es-ES': 10, 'es-AR': 10, 'es-MX': 10 });
    const first = draw(2, pool, 9).map((seat) => seat.reviewerId);
    const second = draw(2, pool, 9).map((seat) => seat.reviewerId);
    expect(second).toEqual(first);
  });
});
