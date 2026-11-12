import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/core/constants.js';
import { resolveTurn } from '../src/core/engine.js';
import { getEconomyForecast, getResearchForecast } from '../src/core/forecast.js';
import { deserializeState, serializeState } from '../src/core/persistence.js';
import { defaultPostureFor, getPostureHeadroom, normalizePosture, postureShift, setPosture } from '../src/core/posture.js';
import {
  addResearch, branchTrack, getFreeCompute, getProductIncome, getResearchOutput, getResearchPool,
  getSprintGain, getUnifiedResearchPool, getValidationGain, setResearchPool,
} from '../src/core/research.js';
import { createInitialState } from '../src/core/state.js';
import { ensureCampaignState } from '../src/core/campaign.js';
import { getResearchPlan, purchaseTech, setResearchTarget, unlockAvailableTechs } from '../src/core/tech.js';
import { mulberry32 } from '../src/core/utils.js';
import { makeGenerationComplete } from './helpers/launch.js';

const sum = (p: { capability: number; safety: number; products: number }): number => p.capability + p.safety + p.products;

describe('posture', () => {
  it('starts every faction at its spec default, integers summing to 100', () => {
    const state = createInitialState();
    expect(state.factions.us_lab_a.posture).toEqual({ capability: 55, safety: 30, products: 15 });
    expect(state.factions.us_lab_b.posture).toEqual({ capability: 55, safety: 20, products: 25 });
    expect(state.factions.cn_lab.posture).toEqual({ capability: 65, safety: 20, products: 15 });
    expect(state.factions.us_gov.posture).toEqual({ capability: 20, safety: 45, products: 35 });
    expect(state.factions.cn_gov.posture).toEqual({ capability: 40, safety: 25, products: 35 });
    for (const f of Object.values(state.factions)) expect(sum(f.posture)).toBe(100);
  });

  it('normalises to integers summing to 100 and ignores junk', () => {
    const fallback = defaultPostureFor('us_lab_a', 'lab');
    expect(normalizePosture({ capability: 1, safety: 1, products: 1 }, fallback)).toEqual({ capability: 34, safety: 33, products: 33 });
    expect(sum(normalizePosture({ capability: 12.5, safety: 40.2, products: 7 }, fallback))).toBe(100);
    expect(normalizePosture({ capability: -5, safety: Number.NaN, products: 10 }, fallback)).toEqual({ capability: 0, safety: 0, products: 100 });
    expect(normalizePosture({ capability: 0, safety: 0, products: 0 }, fallback)).toEqual(fallback);
  });

  it('allows a move within the inertia limit unchanged', () => {
    const state = createInitialState();
    const result = setPosture(state, 'us_lab_a', { capability: 40, safety: 45, products: 15 });
    expect(result.posture).toEqual({ capability: 40, safety: 45, products: 15 });
    expect(result.clamped).toBe(false);
    expect(result.headroom).toBe(15);
  });

  it('clamps a swing larger than 30 points, measured against the quarter-start posture', () => {
    const state = createInitialState();
    const result = setPosture(state, 'us_lab_a', { capability: 100, safety: 0, products: 0 });
    const f = state.factions.us_lab_a;
    expect(result.clamped).toBe(true);
    expect(sum(f.posture)).toBe(100);
    expect(Object.values(f.posture).every(Number.isInteger)).toBe(true);
    expect(postureShift(f.postureBase, f.posture)).toBeLessThanOrEqual(BALANCE.posture.inertia);
    expect(f.posture.capability).toBeGreaterThan(50);
    // A second request cannot add to the first: the limit is against the quarter start, not the last call.
    setPosture(state, 'us_lab_a', { capability: 0, safety: 100, products: 0 });
    expect(postureShift(f.postureBase, f.posture)).toBeLessThanOrEqual(BALANCE.posture.inertia);
    expect(getPostureHeadroom(f)).toBeGreaterThanOrEqual(0);
  });

  it('persists across quarters and the next quarter measures from the posture that ran', () => {
    const state = createInitialState();
    setPosture(state, 'us_lab_a', { capability: 80, safety: 10, products: 10 });
    const first = { ...state.factions.us_lab_a.posture };
    resolveTurn(state, {}, mulberry32(1));
    expect(state.factions.us_lab_a.posture).toEqual(first);
    expect(state.factions.us_lab_a.postureBase).toEqual(first);
    expect(getPostureHeadroom(state.factions.us_lab_a)).toBe(30);
  });

  it('round-trips through save and load, and old saves get defaults', () => {
    const state = createInitialState();
    setPosture(state, 'cn_lab', { capability: 55, safety: 30, products: 15 });
    const loaded = deserializeState(serializeState(state));
    expect(loaded.factions.cn_lab.posture).toEqual(state.factions.cn_lab.posture);
    expect(loaded.factions.cn_lab.postureBase).toEqual(state.factions.cn_lab.postureBase);

    const old = JSON.parse(JSON.stringify(serializeState(state)));
    for (const f of Object.values(old.factions) as any[]) { delete f.posture; delete f.postureBase; delete f.researchPools; delete f.researchTargets; f.research = { capabilities: 50, safety: 50, ops: 50, hardPower: 50, policy: 50 }; }
    const migrated = deserializeState(old);
    expect(migrated.factions.us_lab_b.posture).toEqual({ capability: 55, safety: 20, products: 25 });
    expect(getResearchPool(migrated.factions.us_lab_b, 'capability') + getResearchPool(migrated.factions.us_lab_b, 'safety')).toBeCloseTo(50);
    // Old goals pointed into the removed tree: nothing is chosen for anyone.
    expect(migrated.factions.us_lab_b.researchProjects).toEqual({});
    expect(migrated.factions.us_lab_b.researchTargets).toEqual({});
  });
});

describe('research tracks', () => {
  it('maps branches to tracks', () => {
    expect(['capabilities', 'ops', 'hardPower'].map((b) => branchTrack(b as any))).toEqual(['capability', 'capability', 'capability']);
    expect(['safety', 'policy'].map((b) => branchTrack(b as any))).toEqual(['safety', 'safety']);
  });

  it('starts no project for any faction: choosing is the faction\'s decision', () => {
    const state = createInitialState();
    for (const f of Object.values(state.factions)) {
      expect(f.researchTargets.capability, f.id).toBeUndefined();
      expect(f.researchTargets.safety, f.id).toBeUndefined();
      expect(f.researchProjects ?? {}, f.id).toEqual({});
    }
  });

  it('routes projects and purchases by the tech track', () => {
    const lab = createInitialState().factions.us_lab_a;
    lab.unlockedTechs.add('cap_foundation_model');
    expect(setResearchTarget(lab, 'safe_interp_1')).toBe(true);
    expect(lab.researchTargets.safety).toBe('safe_interp_1');
    expect(lab.researchTargets.capability).toBeUndefined();
    expect(setResearchTarget(lab, 'ops_efficient_inference')).toBe(true);
    expect(lab.researchTargets.capability).toBe('ops_efficient_inference');
    // One project per track at a time.
    expect(setResearchTarget(lab, 'ops_datacenter_engineering')).toBe(false);

    setResearchPool(lab, 'capability', 0);
    setResearchPool(lab, 'safety', 100);
    expect(purchaseTech(lab, 'ops_datacenter_engineering')).toBe(false);
    expect(purchaseTech(lab, 'safe_align_1')).toBe(true);
    expect(getResearchPool(lab, 'safety')).toBe(100 - 40);
    expect(getResearchPool(lab, 'capability')).toBe(0);
  });

  it('completes at most one project per track per quarter and never picks for the faction', () => {
    const lab = createInitialState().factions.us_lab_a;
    lab.unlockedTechs.add('cap_foundation_model');
    setResearchPool(lab, 'capability', 5000);
    setResearchPool(lab, 'safety', 5000);
    expect(unlockAvailableTechs(lab)).toEqual([]);
    setResearchTarget(lab, 'ops_efficient_inference');
    setResearchTarget(lab, 'safe_interp_1');
    expect(unlockAvailableTechs(lab)).toEqual(['ops_efficient_inference', 'safe_interp_1']);
    expect(lab.researchTargets.capability).toBeUndefined();
    expect(unlockAvailableTechs(lab)).toEqual([]);
  });

  it('keeps getResearchPlan and the deprecated pool working for the capability project', () => {
    const lab = createInitialState().factions.us_lab_a;
    setResearchPool(lab, 'capability', 10);
    setResearchPool(lab, 'safety', 99);
    expect(getUnifiedResearchPool(lab)).toBe(10);
    expect(getResearchPlan(lab)).toBeNull();
    setResearchTarget(lab, 'cap_foundation_model');
    const plan = getResearchPlan(lab)!;
    expect(plan.nextTechId).toBe('cap_foundation_model');
    expect(plan.remainingResearch).toBe(10);
  });

  it('computes quarterly output from free compute and posture', () => {
    const state = createInitialState();
    const f = state.factions.us_lab_a;
    const R = (8 + getFreeCompute(state, f.id) * 0.9);
    const out = getResearchOutput(state, f.id);
    expect(out.total).toBeCloseTo(R);
    expect(out.capability).toBeCloseTo(R * 0.55);
    expect(out.safety).toBeCloseTo(R * 0.3);
    ensureCampaignState(state).factions[f.id].crisis = { type: 'x', turns: 1 };
    expect(getResearchOutput(state, f.id).total).toBeCloseTo(R * 0.8);
  });

  it('has no passive research: a faction with everything in products gets none', () => {
    const state = createInitialState();
    const f = state.factions.us_lab_a;
    f.posture = { capability: 0, safety: 0, products: 100 };
    f.postureBase = { ...f.posture };
    resolveTurn(state, {}, mulberry32(1), 'cn_lab');
    expect(getResearchPool(f, 'capability') + getResearchPool(f, 'safety')).toBe(0);
  });

  it('adds the quarterly output to the pools during a quarter', () => {
    const state = createInitialState();
    const before = getResearchOutput(state, 'us_lab_b');
    resolveTurn(state, {}, mulberry32(1), 'cn_lab');
    const f = state.factions.us_lab_b;
    // Nothing was chosen, so nothing was spent: the pools hold exactly the quarter's output.
    expect(f.unlockedTechs.size).toBe(0);
    expect(getResearchPool(f, 'capability')).toBeCloseTo(before.capability);
    expect(getResearchPool(f, 'safety')).toBeCloseTo(before.safety);
  });

  it('products share pays capital to labs and influence to governments', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    expect(getProductIncome(state, lab.id)).toEqual({
      resource: 'capital', amount: lab.resources.compute * 0.15 * 0.10,
    });
    ensureCampaignState(state).factions.us_lab_a.products = 2;
    expect(getProductIncome(state, lab.id).amount).toBeCloseTo(lab.resources.compute * 0.15 * 0.10 * 1.5);
    const gov = state.factions.us_gov;
    const govIncome = getProductIncome(state, gov.id);
    expect(govIncome.resource).toBe('influence');
    expect(govIncome.amount).toBeCloseTo(gov.resources.compute * 0.35 * 0.04);
  });
});

describe('validation', () => {
  it('is slower at high assurance and at higher generations, and zero for governments', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    lab.safetyScore = 40;
    const low = getValidationGain(lab, 20);
    lab.safetyScore = 90;
    const high = getValidationGain(lab, 20);
    expect(low).toBeCloseTo(20 * 0.35 * 0.6);
    expect(high).toBeLessThan(low);
    lab.safetyScore = 40;
    makeGenerationComplete(state, lab.id, 40);
    expect(getValidationGain(lab, 20)).toBeCloseTo(20 * 0.35 * 0.6 / (1 + 0.4 * 4));
    expect(getValidationGain(state.factions.us_gov, 20)).toBe(0);
  });

  it('raises assurance each quarter without spending the pool', () => {
    const run = (safetyShare: number) => {
      const state = createInitialState();
      const f = state.factions.us_lab_a;
      f.posture = { capability: 85 - safetyShare, safety: safetyShare, products: 15 };
      f.postureBase = { ...f.posture };
      f.unlockedTechs.clear();
      resolveTurn(state, {}, mulberry32(1), 'cn_lab');
      return f;
    };
    const lean = run(5);
    const heavy = run(70);
    expect(heavy.safetyScore).toBeGreaterThan(lean.safetyScore);
  });
});

describe('sprints', () => {
  it('cost capital and add 35% of the track output, with no flat assurance', () => {
    const run = (actions: any[]) => {
      const state = createInitialState();
      resolveTurn(state, { us_lab_a: actions }, mulberry32(5), 'cn_lab');
      return state;
    };
    const control = run([]);
    const sprint = run([{ actionId: 'research_safety', openness: 'secret' }]);
    const ctl = control.factions.us_lab_a;
    const spr = sprint.factions.us_lab_a;
    expect(spr.resources.capital).toBeCloseTo(ctl.resources.capital - BALANCE.research.sprint.capitalCost, 5);
    const expected = getSprintGain(createInitialState(), 'us_lab_a', 'safety', 1, 'secret');
    expect(expected).toBeCloseTo(getResearchOutput(createInitialState(), 'us_lab_a').safety * 0.35 * 1.1);
    // Extra safety RP flowed into the safety pool (some may have bought a tech), and validation counted it.
    expect(spr.safetyScore).toBeGreaterThan(ctl.safetyScore);
    expect(spr.safetyScore - ctl.safetyScore).toBeLessThan(3);
  });

  it('feeds rivals the same track when published openly', () => {
    const state = createInitialState();
    const control = createInitialState();
    for (const s of [state, control]) { for (const f of Object.values(s.factions)) f.unlockedTechs.clear(); }
    resolveTurn(control, {}, mulberry32(9), 'cn_lab');
    resolveTurn(state, { us_lab_a: [{ actionId: 'research_capabilities', openness: 'open' }] }, mulberry32(9), 'cn_lab');
    const gainCap = getResearchPool(state.factions.us_lab_b, 'capability') - getResearchPool(control.factions.us_lab_b, 'capability');
    const gainSafety = getResearchPool(state.factions.us_lab_b, 'safety') - getResearchPool(control.factions.us_lab_b, 'safety');
    expect(gainCap).toBeGreaterThan(0);
    expect(gainSafety).toBe(0);
  });
});

describe('forecasts', () => {
  it('reports both tracks with pool, income, goal and ETA', () => {
    const state = createInitialState();
    const empty = getResearchForecast(state, 'us_lab_a');
    expect(empty.capability.targetId).toBeNull();
    expect(empty.safety.targetId).toBeNull();
    state.factions.us_lab_a.unlockedTechs.add('cap_foundation_model');
    setResearchTarget(state.factions.us_lab_a, 'ops_datacenter_engineering');
    setResearchTarget(state.factions.us_lab_a, 'safe_interp_1');
    const f = getResearchForecast(state, 'us_lab_a');
    expect(f.capability.track).toBe('capability');
    expect(f.capability.incomePerQuarter).toBeCloseTo(getResearchOutput(state, 'us_lab_a').capability);
    expect(f.capability.targetId).toBe('ops_datacenter_engineering');
    expect(f.capability.nextTechId).toBe('ops_datacenter_engineering');
    expect(f.capability.nextTechCost).toBe(80);
    expect(f.capability.etaQuarters).toBeGreaterThan(1);
    expect(f.safety.targetId).toBe('safe_interp_1');
  });

  it('ETA falls as posture shifts toward the track, and the forecast is pure', () => {
    const state = createInitialState();
    state.factions.us_lab_a.unlockedTechs.add('cap_foundation_model');
    setResearchTarget(state.factions.us_lab_a, 'ops_datacenter_engineering');
    setResearchTarget(state.factions.us_lab_a, 'safe_interp_1');
    const snapshot = JSON.stringify(serializeState(state));
    const before = getResearchForecast(state, 'us_lab_a');
    expect(JSON.stringify(serializeState(state))).toBe(snapshot);
    setPosture(state, 'us_lab_a', { capability: 80, safety: 10, products: 10 });
    const after = getResearchForecast(state, 'us_lab_a');
    expect(after.capability.etaQuarters!).toBeLessThan(before.capability.etaQuarters!);
    expect(after.safety.etaQuarters ?? 999).toBeGreaterThan(before.safety.etaQuarters ?? 998);
  });

  it('ETA is 1 when the pool already covers a one-step goal', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    setResearchTarget(lab, 'cap_foundation_model');
    expect(getResearchForecast(state, lab.id).capability.etaQuarters).toBe(1);
    addResearch(lab, 'capability', 100);
    expect(getResearchForecast(state, lab.id).capability.pool).toBe(100);
  });

  it('economy forecast matches the quarter that follows', () => {
    const state = createInitialState();
    state.turn = 1; // no diplomacy round (it runs on turns divisible by 3) to add agreement costs
    const forecast = getEconomyForecast(state, 'us_lab_a');
    expect(forecast.computeFree).toBe(forecast.computeTotal);
    expect(forecast.computeLocked).toBe(0);
    expect(forecast.productIncome).toBeGreaterThan(0);
    const capital = state.factions.us_lab_a.resources.capital;
    resolveTurn(state, {}, mulberry32(2), 'cn_lab');
    const f = ensureCampaignState(state).factions.us_lab_a;
    expect(f.netIncome).toBeCloseTo(forecast.netIncome, 1);
    expect(forecast.capital).toBe(capital);
  });
});
