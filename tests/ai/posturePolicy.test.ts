import { describe, expect, it } from 'vitest';
import { choosePosture, explainPosture } from '../../src/ai/posturePolicy.js';
import { BALANCE } from '../../src/core/constants.js';
import { postureShift, setPosture } from '../../src/core/posture.js';
import { createInitialState } from '../../src/core/state.js';
import { makeGenerationComplete } from '../helpers/launch.js';
import { POLICIES } from '../../src/sim/policies.js';
import { runGame } from '../../src/sim/runGame.js';
import { mulberry32 } from '../../src/core/utils.js';

describe('choosePosture', () => {
  it('starts at persona defaults', () => {
    const state = createInitialState();
    state.factions.us_lab_b.resources.capital = 50; // neither short of capital nor rich enough to trim products
    expect(choosePosture(state, 'us_lab_b')).toEqual({ capability: 60, safety: 15, products: 25 });
    state.globalSafety = 80;
    expect(choosePosture(state, 'us_gov')).toEqual({ capability: 20, safety: 45, products: 35 });
    state.globalSafety = 30; // an unsafe world pushes governments toward oversight
    expect(choosePosture(state, 'us_gov').safety).toBeGreaterThan(45);
  });

  it('shifts toward safety after a milestone drops assurance', () => {
    const state = createInitialState();
    const lab = state.factions.cn_lab;
    lab.unlockedTechs.add('cap_foundation_model');
    lab.safetyScore = 30;
    const posture = choosePosture(state, 'cn_lab');
    expect(posture.safety).toBeGreaterThan(20);
    expect(posture.capability).toBeLessThan(65);
  });

  it('shifts toward safety while the launch band is above tolerance', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 70);
    const { reasons, posture } = explainPosture(state, 'us_lab_a');
    expect(reasons.bandAboveTolerance).toBe(true);
    expect(posture.safety).toBeGreaterThan(35);
  });

  it('shifts toward capability when far behind a rival', () => {
    const state = createInitialState();
    state.factions.us_lab_b.capabilityScore = 80;
    state.factions.us_lab_a.capabilityScore = 10;
    // Rivals' capability is only known as a 20-point band without intel; 70 to 90 is visible.
    const { reasons, posture } = explainPosture(state, 'us_lab_a');
    expect(reasons.farBehind).toBe(true);
    expect(posture.capability).toBeGreaterThan(50);
  });

  it('respects inertia relative to last quarter', () => {
    const state = createInitialState();
    setPosture(state, 'cn_lab', { capability: 100, safety: 0, products: 0 });
    state.factions.cn_lab.postureBase = { capability: 65, safety: 20, products: 15 };
    const posture = choosePosture(state, 'cn_lab');
    expect(postureShift(state.factions.cn_lab.postureBase, posture)).toBeLessThanOrEqual(BALANCE.posture.inertia);
    expect(posture.capability + posture.safety + posture.products).toBe(100);
  });
});

describe('sim: passive no longer keeps pace', () => {
  it('passive labs unlock AGI far less often than the scripted AI', async () => {
    const seats = ['us_lab_b', 'cn_lab'];
    const unlocks = async (policy?: 'passive'): Promise<number> => {
      let n = 0;
      for (let seed = 1; seed <= 8; seed += 1) {
        for (const seat of seats) {
          const record = await runGame({ seed, keepState: false, policies: policy ? { [seat]: POLICIES[policy] } : {} });
          if (record.agiUnlockTurns[seat] !== undefined) n += 1;
        }
      }
      return n;
    };
    const scripted = await unlocks();
    const passive = await unlocks('passive');
    expect(passive).toBeLessThan(scripted * 0.5);
  }, 60000);

  it('passive keeps the default posture all game', async () => {
    const record = await runGame({ seed: 3, policies: { us_lab_a: POLICIES.passive } });
    expect(record.state!.factions.us_lab_a.posture).toEqual({ capability: 50, safety: 35, products: 15 });
    void mulberry32;
  });
});
