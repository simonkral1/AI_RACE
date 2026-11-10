import { describe, expect, it } from 'vitest';
import { median, summarizeBatch, winnersOf, isPinned } from '../../src/sim/metrics.js';
import type { GameRecord } from '../../src/sim/runGame.js';

const IDS = ['a', 'b'];
const rec = (over: Partial<GameRecord>): GameRecord => ({
  seed: 1,
  outcome: 'safe_agi',
  turns: 20,
  maxCapability: 90,
  maxCapabilityAt8: 40,
  saturatedAt8: false,
  finalGlobalSafety: 80,
  rejectedActions: 0,
  plannedActions: 0,
  agiUnlockTurns: {},
  launchTurns: {},
  leadChanges: 0,
  series: [
    { turn: 0, capability: { a: 10, b: 20 }, safety: { a: 50, b: 60 } },
    { turn: 1, capability: { a: 20, b: 40 }, safety: { a: 52, b: 62 } },
  ],
  finalResources: { a: { capital: 50 }, b: { capital: 50 } },
  finalScores: { a: { capability: 1, safety: 1 }, b: { capability: 1, safety: 1 } },
  ...over,
});

describe('metrics', () => {
  it('computes medians', () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('counts a co-winner as a win for that faction', () => {
    expect(winnersOf({ winnerId: 'a', coWinnerId: 'b' })).toEqual(['a', 'b']);
    expect(winnersOf({ winnerId: 'a', coWinnerId: 'a' })).toEqual(['a']);
    expect(winnersOf({})).toEqual([]);
  });

  it('flags resources at 99.5 or above as pinned', () => {
    expect(isPinned({ capital: 99.5, trust: 10 })).toBe(true);
    expect(isPinned({ capital: 99.4 })).toBe(false);
  });

  it('summarizes endings, winners, catastrophes, lead changes, pinned share and series', () => {
    const records = [
      rec({ outcome: 'safe_agi', winnerId: 'a', coWinnerId: 'b', turns: 20, leadChanges: 2, agiUnlockTurns: { a: 18 }, finalResources: { a: { capital: 100 }, b: { capital: 10 } } }),
      rec({ outcome: 'catastrophe', turns: 24, leadChanges: 4 }),
      rec({ outcome: 'stalemate', turns: 32, leadChanges: 0, agiUnlockTurns: { a: 22 }, series: [{ turn: 0, capability: { a: 30, b: 0 }, safety: { a: 0, b: 0 } }] }),
    ];
    const m = summarizeBatch(records, IDS);
    expect(m.games).toBe(3);
    expect(m.endingCounts).toEqual({ safe_agi: 1, catastrophe: 1, stalemate: 1 });
    expect(m.winnerCounts).toEqual({ a: 1, b: 1 });
    expect(m.noWinnerRate).toBeCloseTo(2 / 3);
    expect(m.catastropheRate).toBeCloseTo(1 / 3);
    expect(m.medianTurns).toBe(24);
    expect(m.meanLeadChanges).toBeCloseTo(2);
    expect(m.pinnedShare).toBeCloseTo(1 / 6);
    expect(m.medianAgiUnlockTurn).toEqual({ a: 20, b: null });
    expect(m.agiUnlockRate.a).toBeCloseTo(2 / 3);
    expect(m.series).toHaveLength(2);
    expect(m.series[0].games).toBe(3);
    expect(m.series[0].capability.a).toBeCloseTo((10 + 10 + 30) / 3);
    expect(m.series[1].games).toBe(2);
    expect(m.series[1].capability.b).toBeCloseTo(40);
  });
});
