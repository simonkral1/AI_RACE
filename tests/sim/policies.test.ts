import { describe, expect, it } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { getActionIssue } from '../../src/core/actionRules.js';
import { ACTION_POINTS_PER_TURN } from '../../src/core/constants.js';
import { mulberry32 } from '../../src/core/utils.js';
import { POLICIES, POLICY_NAMES, enumerateLegalActions } from '../../src/sim/policies.js';
import { runGame } from '../../src/sim/runGame.js';
import { compareHeadToHead, evaluateTargets } from '../../src/sim/balance.js';
import { summarizeBatch } from '../../src/sim/metrics.js';

describe('scripted policies', () => {
  it('passive plays no moves', async () => {
    const state = createInitialState();
    for (const id of Object.keys(state.factions)) expect((await POLICIES.passive(state, id, mulberry32(1))).actions).toEqual([]);
  });

  it('every policy returns only legal actions within the action-point limit on the opening state', async () => {
    for (const name of POLICY_NAMES) {
      const state = createInitialState();
      for (const id of Object.keys(state.factions)) {
        const { actions, posture } = await POLICIES[name](state, id, mulberry32(7));
        expect(actions.length).toBeLessThanOrEqual(ACTION_POINTS_PER_TURN);
        for (const choice of actions) expect(getActionIssue(state, id, choice, state.turn + 1), `${name}/${id}/${choice.actionId}`).toBeNull();
        if (posture) expect(posture.capability + posture.safety + posture.products).toBe(100);
      }
    }
  });

  it('randomLegal is deterministic per rng and draws from the legal set', async () => {
    // The policy also starts research projects, which changes the state, so each call gets a fresh one.
    const state = createInitialState();
    const a = await POLICIES.randomLegal(state, 'us_lab_a', mulberry32(3));
    const b = await POLICIES.randomLegal(createInitialState(), 'us_lab_a', mulberry32(3));
    expect(a).toEqual(b);
    const legal = enumerateLegalActions(state, 'us_lab_a');
    expect(legal.length).toBeGreaterThan(5);
    expect(legal.some((c) => c.actionId === 'deploy_agi')).toBe(false);
  });

  it('rush and safetyFirst differ in their opening posture and first move', async () => {
    const state = createInitialState();
    const rush = await POLICIES.rush(state, 'us_lab_a', mulberry32(1));
    const safe = await POLICIES.safetyFirst(state, 'us_lab_a', mulberry32(1));
    expect(rush.posture!.capability).toBeGreaterThan(safe.posture!.capability);
    expect(rush.actions[0].actionId).toBe('research_capabilities');
    expect(safe.posture!.safety).toBeGreaterThan(rush.posture!.safety);
  });

  it('safetyFirst invests in safety more than rush over a short game', async () => {
    const count = async (policy: keyof typeof POLICIES): Promise<number> => {
      const state = createInitialState();
      let n = 0;
      for (let t = 0; t < 8; t += 1) {
        const plan = await POLICIES[policy](state, 'cn_lab', mulberry32(1));
        n += plan.actions.filter((a) => a.actionId === 'research_safety').length;
        state.turn += 1;
      }
      return n;
    };
    expect(await count('safetyFirst')).toBeGreaterThan(await count('rush'));
  });
});

describe('runGame', () => {
  it('is deterministic for a seed and policy set', async () => {
    const a = await runGame({ seed: 5, turns: 6, policies: { us_lab_a: POLICIES.balanced } });
    const b = await runGame({ seed: 5, turns: 6, policies: { us_lab_a: POLICIES.balanced } });
    expect(a.series).toEqual(b.series);
    expect(a.outcome).toBe(b.outcome);
  });

  it('records a series with one entry per turn plus the initial state', async () => {
    const r = await runGame({ seed: 2, turns: 4, keepState: false });
    expect(r.state).toBeUndefined();
    expect(r.series.length).toBe(r.turns + 1);
    expect(r.series[0].turn).toBe(0);
    expect(Object.keys(r.series[0].capability)).toHaveLength(5);
  });

  it('a passive seat does not win a short game', async () => {
    const r = await runGame({ seed: 3, turns: 10, policies: { us_lab_a: POLICIES.passive } });
    expect(r.winnerId).not.toBe('us_lab_a');
  });
});

describe('balance helpers', () => {
  it('evaluates every spec target and fails an empty baseline', async () => {
    const records = [await runGame({ seed: 1, turns: 3, keepState: false })];
    const baseline = summarizeBatch(records);
    const targets = evaluateTargets(baseline, [], []);
    expect(targets.map((t) => t.id)).toEqual([
      'passive_win', 'max_winner', 'min_lab', 'gov_combined', 'catastrophe', 'ending_types', 'median_turns', 'lead_changes', 'pinned', 'balanced_vs_random',
    ]);
    expect(targets.find((t) => t.id === 'catastrophe')!.pass).toBe(false);
  });

  it('head to head counts ties as half', async () => {
    const a = [await runGame({ seed: 1, turns: 3, keepState: false })];
    const h = compareHeadToHead(a, a, 'us_lab_a');
    expect(h.ties).toBe(1);
    expect(h.balancedBeatRate).toBe(0.5);
  });
});
