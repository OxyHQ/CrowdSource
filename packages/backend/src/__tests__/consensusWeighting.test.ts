import { describe, expect, it } from 'bun:test';

import {
  CONSENSUS_RISKS,
  evaluateConsensus,
  headcountFloor,
  requiredAgreeingVotes,
  tallyPositions,
  type Ballot,
  type ConsensusRisk,
} from '../modules/consensus/consensus';
import {
  VOTE_WEIGHT_CAP,
  VOTE_WEIGHT_FLOOR,
  VOTE_WEIGHT_SATURATION,
  VOTE_WEIGHT_UNIT,
  voteWeightOf,
  weightUnitsOf,
} from '../modules/consensus/voteWeight';
import { MAX_PANEL_ROUND } from '../modules/sortition/panelSpec';

/**
 * Ethos-weighted jury votes, at the level they are stated: a bounded, log-scaled
 * weight (`voteWeight.ts`) and a weighted supermajority with headcount floors
 * (`consensus.ts`).
 *
 * No database. Four properties carry the change and each has its own block:
 *
 *   1. the weight is 1.0 at Ethos 0, never below, capped, and monotonic;
 *   2. equal weights decide exactly as the headcount rule did, for EVERY round,
 *      risk and panel size: this is what "inert while scoring is off" rests on;
 *   3. weights can only help a position a headcount-passing panel already has, and
 *      never admit one with fewer people than the ladder asked for;
 *   4. the bound holds in the arithmetic, whatever a caller passes.
 */

const SEATS_BY_ROUND: Readonly<Record<number, number>> = { 1: 3, 2: 5, 3: 7 };

interface PanelShape {
  /** People who took the leading position. */
  readonly agreeing: number;
  readonly size: number;
  readonly agreeingWeight?: number;
  readonly dissentWeight?: number;
}

function ballotOf(reviewerId: string, agrees: boolean, weight?: number): Ballot {
  return {
    reviewerId,
    outcome: agrees ? 'violation' : 'no_violation',
    contextSufficiency: 'sufficient',
    findings: agrees
      ? [
          {
            code: 'harassment.targeted_abuse',
            resourceIds: ['res_post'],
            severity: 'medium',
            confidence: 0.9,
          },
        ]
      : [],
    recommendedActions: [],
    // Every structural requirement of §9.4 is met, so only the arithmetic differs.
    reviewerState: 'trusted',
    isSpecialist: true,
    ...(weight === undefined ? {} : { weight }),
  };
}

function panel(shape: PanelShape): Ballot[] {
  return Array.from({ length: shape.size }, (_unused, index) =>
    index < shape.agreeing
      ? ballotOf(`rvw_${index}`, true, shape.agreeingWeight)
      : ballotOf(`rvw_${index}`, false, shape.dissentWeight),
  );
}

function verdictOf(ballots: readonly Ballot[], round: number, risk: ConsensusRisk = 'low') {
  return evaluateConsensus({ ballots, round, risk, finalRound: MAX_PANEL_ROUND });
}

describe('the weight of one juror', () => {
  it('is exactly 1.0 at Ethos 0', () => {
    expect(voteWeightOf(0)).toBe(1);
  });

  it('is never below 1.0: a negative balance is not made to count for less', () => {
    for (const balance of [-0.01, -1, -50, -10_000, Number.NEGATIVE_INFINITY]) {
      expect(voteWeightOf(balance)).toBe(VOTE_WEIGHT_FLOOR);
    }
    expect(voteWeightOf(Number.NaN)).toBe(VOTE_WEIGHT_FLOOR);
  });

  it('rises with the balance and flattens: log-scaled, first points matter most', () => {
    const curve = [1, 10, 50, 100, 250, 400].map(voteWeightOf);
    for (let index = 1; index < curve.length; index += 1) {
      expect(curve[index]).toBeGreaterThan(curve[index - 1]);
    }
    // Concave: the step from 0 to 100 is bigger than the one from 100 to 200.
    expect(voteWeightOf(100) - voteWeightOf(0)).toBeGreaterThan(
      voteWeightOf(200) - voteWeightOf(100),
    );
    expect(voteWeightOf(100)).toBeCloseTo(1.1934, 4);
  });

  it('reaches the cap at the high_trust minimum and never passes it', () => {
    expect(VOTE_WEIGHT_CAP).toBe(1.5);
    expect(voteWeightOf(VOTE_WEIGHT_SATURATION)).toBe(VOTE_WEIGHT_CAP);
    for (const balance of [501, 5_000, 1e9, Number.POSITIVE_INFINITY]) {
      expect(voteWeightOf(balance)).toBeLessThanOrEqual(VOTE_WEIGHT_CAP);
    }
  });

  it('is stable to four places, so a recorded tally replays identically', () => {
    const weight = voteWeightOf(37.123456);
    expect(weight).toBe(Math.round(weight * VOTE_WEIGHT_UNIT) / VOTE_WEIGHT_UNIT);
  });

  it('is clamped again where the arithmetic is, whatever a caller passes', () => {
    expect(weightUnitsOf(undefined)).toBe(VOTE_WEIGHT_UNIT);
    expect(weightUnitsOf(Number.NaN)).toBe(VOTE_WEIGHT_UNIT);
    expect(weightUnitsOf(-3)).toBe(VOTE_WEIGHT_UNIT);
    expect(weightUnitsOf(0)).toBe(VOTE_WEIGHT_UNIT);
    expect(weightUnitsOf(40)).toBe(VOTE_WEIGHT_CAP * VOTE_WEIGHT_UNIT);
    expect(weightUnitsOf(Number.POSITIVE_INFINITY)).toBe(VOTE_WEIGHT_UNIT);
  });
});

describe('equal weights decide exactly as one person, one vote did', () => {
  /**
   * The reference IS the pre-weighting rule, restated: the leader needs
   * `requiredAgreeingVotes` people and must not be tied.
   */
  function reference(agreeing: number, size: number, round: number, risk: ConsensusRisk) {
    const leading = Math.max(agreeing, size - agreeing);
    const tied = agreeing > 0 && size - agreeing > 0 && agreeing === size - agreeing;
    const met = leading >= requiredAgreeingVotes(round, risk) && !tied;
    if (met) return 'consensus';
    return round < MAX_PANEL_ROUND ? 'expand' : 'exhausted';
  }

  it('over every round, risk, panel size and split, with no weights and with explicit 1.0', () => {
    let compared = 0;
    for (const round of [1, 2, 3]) {
      for (const risk of CONSENSUS_RISKS) {
        for (let size = 1; size <= 9; size += 1) {
          for (let agreeing = 0; agreeing <= size; agreeing += 1) {
            const expected = reference(agreeing, size, round, risk);
            const bare = verdictOf(panel({ agreeing, size }), round, risk);
            const explicit = verdictOf(
              panel({ agreeing, size, agreeingWeight: 1, dissentWeight: 1 }),
              round,
              risk,
            );
            expect(bare.status, `${round}/${risk}/${agreeing} of ${size}`).toBe(expected);
            expect(explicit).toEqual(bare);
            expect(bare.weights.weighted).toBe(false);
            compared += 1;
          }
        }
      }
    }
    // The vacuity floor: a loop that compared nothing proves nothing.
    expect(compared).toBeGreaterThan(500);
  });

  it('orders tallies as before: by headcount, then lowest reviewer id', () => {
    const tallies = tallyPositions(panel({ agreeing: 2, size: 5 }));
    expect(tallies.map((tally) => tally.votes)).toEqual([3, 2]);
  });
});

describe('a weighted supermajority', () => {
  it('lets a heavy dissenter block a 4-of-5 that equal weights would have passed', () => {
    const equal = verdictOf(panel({ agreeing: 4, size: 5 }), 2);
    expect(equal.status).toBe('consensus');

    // 4 / (4 + 1.5) = 0.727 < 4/5.
    const heavyDissent = verdictOf(panel({ agreeing: 4, size: 5, dissentWeight: 1.5 }), 2);
    expect(heavyDissent.status).toBe('expand');
    if (heavyDissent.status !== 'expand') throw new Error('expected an expansion');
    expect(heavyDissent.reason).toBe('below_threshold');
    expect(heavyDissent.leadingVotes).toBe(4);
    expect(heavyDissent.weights.weighted).toBe(true);
    expect(heavyDissent.weights.leading).toBeCloseTo(4, 10);
    expect(heavyDissent.weights.total).toBeCloseTo(5.5, 10);
    expect(heavyDissent.weights.requiredShare).toBeCloseTo(0.8, 10);
  });

  it('does the same on the last rung: 5-of-7 against two heavy dissenters is not enough', () => {
    expect(verdictOf(panel({ agreeing: 5, size: 7 }), 3).status).toBe('consensus');

    // 5 / (5 + 3) = 0.625 < 5/7.
    const blocked = verdictOf(panel({ agreeing: 5, size: 7, dissentWeight: 1.5 }), 3);
    expect(blocked.status).toBe('exhausted');
    if (blocked.status !== 'exhausted') throw new Error('expected an exhausted ladder');
    // Not a verdict about the material: the ladder ran out without enough agreement.
    expect(blocked.outcome).toBe('inconclusive');
    expect(blocked.reason).toBe('below_threshold');
  });

  it('keeps a heavy majority passing, with the weighted share it rested on', () => {
    const verdict = verdictOf(panel({ agreeing: 4, size: 5, agreeingWeight: 1.5 }), 2);
    expect(verdict.status).toBe('consensus');
    expect(verdict.weights.leading).toBeCloseTo(6, 10);
    expect(verdict.weights.total).toBeCloseTo(7, 10);
  });

  it('keeps a unanimous panel unanimous at any weights', () => {
    for (const weight of [1, 1.2, 1.5]) {
      expect(verdictOf(panel({ agreeing: 3, size: 3, agreeingWeight: weight }), 1).status).toBe(
        'consensus',
      );
    }
  });

  it('reports a tie by weight as a tie, never resolved', () => {
    // Two heavier jurors (3.0) against three at 1.0 (3.0): a tie in weight.
    const ballots = [
      ...[0, 1].map((index) => ballotOf(`a${index}`, true, 1.5)),
      ...[0, 1, 2].map((index) => ballotOf(`b${index}`, false, 1)),
    ];
    const verdict = verdictOf(ballots, 3);
    expect(verdict.status).toBe('exhausted');
    if (verdict.status !== 'exhausted') throw new Error('expected an exhausted ladder');
    expect(verdict.reason).toBe('tie');
  });

  it('still needs §9.4’s composition: a weighted share does not buy a missing specialist', () => {
    const ballots = panel({ agreeing: 5, size: 5, agreeingWeight: 1.5 }).map((ballot) => ({
      ...ballot,
      isSpecialist: false,
    }));
    const verdict = verdictOf(ballots, 2, 'high');
    expect(verdict.status).toBe('expand');
    if (verdict.status !== 'expand') throw new Error('expected an expansion');
    expect(verdict.reason).toBe('requirements_unmet');
    expect(verdict.unmet).toEqual(['specialist_present']);
  });
});

describe('weights never replace people', () => {
  /**
   * The strongest weighting the cap allows: every agreeing juror at 1.5, every
   * dissenter at 1.0. If any panel whose WINNING position had fewer people than the
   * ladder asked for cleared the weighted share, a heavier vote would have stood in
   * for a person.
   */
  it('no position with fewer people than the ladder asked for ever decides', () => {
    let panels = 0;
    for (const round of [1, 2, 3]) {
      const size = SEATS_BY_ROUND[round];
      for (const risk of CONSENSUS_RISKS) {
        const required = requiredAgreeingVotes(round, risk);
        for (let agreeing = 0; agreeing <= size; agreeing += 1) {
          for (const [agreeingWeight, dissentWeight] of [
            [VOTE_WEIGHT_CAP, 1],
            [1, VOTE_WEIGHT_CAP],
          ]) {
            const verdict = verdictOf(
              panel({ agreeing, size, agreeingWeight, dissentWeight }),
              round,
              risk,
            );
            if (verdict.status === 'consensus') {
              expect(
                verdict.winningVotes,
                `${round}/${risk}/${agreeing} of ${size} at ${agreeingWeight}/${dissentWeight}`,
              ).toBeGreaterThanOrEqual(required);
            }
            panels += 1;
          }
        }
      }
    }
    expect(panels).toBeGreaterThan(50);
  });

  it('holds for every weight in the allowed range, not only the extremes', () => {
    for (let weight = VOTE_WEIGHT_FLOOR; weight <= VOTE_WEIGHT_CAP; weight += 0.05) {
      // 3 of 5 and 4 of 7 are the nearest misses on the ladder.
      expect(verdictOf(panel({ agreeing: 3, size: 5, agreeingWeight: weight }), 2).status).not.toBe(
        'consensus',
      );
      expect(verdictOf(panel({ agreeing: 4, size: 7, agreeingWeight: weight }), 3).status).not.toBe(
        'consensus',
      );
    }
  });

  it('never needs fewer people than three, three of every five, or §9.4’s risk row', () => {
    expect(headcountFloor(5, 'low', 4, 0)).toBe(3);
    expect(headcountFloor(7, 'low', 5, 0)).toBe(5);
    expect(headcountFloor(3, 'low', 3, 0)).toBe(3);
    expect(headcountFloor(5, 'medium', 4, 0)).toBe(4);
    expect(headcountFloor(5, 'high', 5, 0)).toBe(5);
    expect(headcountFloor(7, 'low', 5, 5)).toBe(5);
  });

  it('never asks for more people than the ladder itself did', () => {
    for (const round of [1, 2, 3]) {
      for (const risk of CONSENSUS_RISKS) {
        for (let size = 1; size <= 9; size += 1) {
          const required = requiredAgreeingVotes(round, risk);
          expect(headcountFloor(size, risk, required, 0)).toBeLessThanOrEqual(required);
        }
      }
    }
  });

  it('keeps an appeal’s higher bar: its count is a floor too', () => {
    const appeal = { requiredAgreeingVotes: 5 };
    const verdict = evaluateConsensus({
      ballots: panel({ agreeing: 4, size: 5, agreeingWeight: VOTE_WEIGHT_CAP }),
      round: 2,
      risk: 'low',
      finalRound: MAX_PANEL_ROUND,
      appeal,
    });
    expect(verdict.status).toBe('expand');
  });
});

describe('the bound holds in the arithmetic', () => {
  it('counts a ballot carrying 40 as 1.5, so one juror cannot decide a case', () => {
    const rigged = panel({ agreeing: 3, size: 5, agreeingWeight: 40 });
    expect(verdictOf(rigged, 2).status).toBe('expand');
    expect(verdictOf(rigged, 2).weights.leading).toBeCloseTo(4.5, 10);
  });

  it('counts NaN, negative and zero weights as 1.0', () => {
    for (const weight of [Number.NaN, -2, 0]) {
      const verdict = verdictOf(panel({ agreeing: 4, size: 5, dissentWeight: weight }), 2);
      expect(verdict.status).toBe('consensus');
      expect(verdict.weights.weighted).toBe(false);
    }
  });
});
