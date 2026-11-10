import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { BALANCE } from '../src/core/constants.js';
import { ensureCampaignState, recordIntelligence } from '../src/core/campaign.js';
import { applyContainedFailure, getDecayRate, getGeneration, getLaunchRisk, getObservedLaunchRisk, resolveLaunch, syncGeneration } from '../src/core/risk.js';
import { deserializeState, serializeState } from '../src/core/persistence.js';
import { mulberry32 } from '../src/core/utils.js';
import { LAB_MILESTONE_TECHS } from './helpers/launch.js';

const RISK_BETS = ['safe_interp_1', 'safe_interp_2', 'safe_interp_3', 'cap_supervised_automation', 'cap_closed_loop', 'safe_align_1', 'safe_control_1'];

describe('getLaunchRisk', () => {
  it('follows the spec formula for the hidden point value', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    lab.safetyScore = 90; state.globalSafety = 60;
    expect(getLaunchRisk(state, lab.id).point).toBeCloseTo(0.02);
    lab.safetyScore = 50; state.globalSafety = 80;
    expect(getLaunchRisk(state, lab.id).point).toBeCloseTo(0.02 + 40 * 0.012);
    lab.safetyScore = 50; state.globalSafety = 40;
    expect(getLaunchRisk(state, lab.id).point).toBeCloseTo(0.02 + 40 * 0.012 + 20 * 0.004);
    lab.safetyScore = 0; state.globalSafety = 0;
    expect(getLaunchRisk(state, lab.id).point).toBe(0.90);
    expect(getLaunchRisk(state, lab.id).required).toBe(90);
  });

  it('always keeps the true value inside the band', () => {
    const rng = mulberry32(7);
    const state = createInitialState();
    const campaign = ensureCampaignState(state);
    for (let i = 0; i < 2000; i++) {
      const id = ['us_lab_a', 'us_lab_b', 'cn_lab'][i % 3];
      const lab = state.factions[id];
      lab.safetyScore = rng() * 100;
      state.globalSafety = rng() * 100;
      campaign.factions[id].riskBias = rng() * 2 - 1;
      lab.unlockedTechs = new Set(RISK_BETS.filter(() => rng() < 0.5));
      const { point, low, high } = getLaunchRisk(state, id);
      expect(low).toBeLessThanOrEqual(point);
      expect(high).toBeGreaterThanOrEqual(point);
      expect(low).toBeGreaterThanOrEqual(0);
      expect(high).toBeLessThanOrEqual(1);
    }
  });

  it('narrows the band with Interpretability and Supervised automation, widens it with Closed loop, down to a floor', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    lab.safetyScore = 40; state.globalSafety = 50;
    const width = () => { const r = getLaunchRisk(state, lab.id); return r.high - r.low; };
    const none = width();
    lab.unlockedTechs.add('safe_interp_1');
    const one = width();
    lab.unlockedTechs.add('safe_interp_2');
    const two = width();
    expect(none).toBeCloseTo(0.40);
    expect(one).toBeCloseTo(0.30);
    expect(two).toBeCloseTo(0.20);
    lab.unlockedTechs.add('cap_closed_loop');
    expect(width()).toBeCloseTo(0.28); // +0.04 half-width
    lab.unlockedTechs.delete('cap_closed_loop');
    for (const id of ['safe_interp_3', 'cap_supervised_automation', 'cap_verified_build']) lab.unlockedTechs.add(id);
    expect(width()).toBeCloseTo(0.06); // half-width floor of 0.03
  });

  it('widens DeepCent\'s band by 0.05 on each side', () => {
    const state = createInitialState();
    for (const id of ['us_lab_a', 'cn_lab']) { state.factions[id].safetyScore = 40; }
    state.globalSafety = 50;
    const open = getLaunchRisk(state, 'us_lab_a');
    const deepcent = getLaunchRisk(state, 'cn_lab');
    expect((deepcent.high - deepcent.low) - (open.high - open.low)).toBeCloseTo(0.10);
  });

  it('shifts the band by riskBias without losing the true value', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    lab.safetyScore = 40; state.globalSafety = 50;
    const campaign = ensureCampaignState(state).factions.us_lab_a;
    campaign.riskBias = 0;
    const centred = getLaunchRisk(state, lab.id);
    campaign.riskBias = 1;
    const up = getLaunchRisk(state, lab.id);
    campaign.riskBias = -1;
    const down = getLaunchRisk(state, lab.id);
    expect(centred.low + centred.high).toBeCloseTo(2 * centred.point);
    expect(up.low - centred.low).toBeCloseTo(0.6 * 0.2);
    expect(down.high - centred.high).toBeCloseTo(-0.6 * 0.2);
    expect(up.point).toBe(centred.point);
  });
});

describe('getObservedLaunchRisk', () => {
  it('is exact for the observer\'s own lab, null for rivals without intel', () => {
    const state = createInitialState();
    const own = getObservedLaunchRisk(state, 'us_lab_a', 'us_lab_a')!;
    const truth = getLaunchRisk(state, 'us_lab_a');
    expect(own.low).toBe(truth.low);
    expect(own.high).toBe(truth.high);
    expect(getObservedLaunchRisk(state, 'us_lab_a', 'us_lab_b')).toBeNull();
    expect(getObservedLaunchRisk(state, 'us_lab_a', 'us_gov')).toBeNull();
  });

  it('is exact for inspection and espionage intel, and 0.08 wider for publication intel', () => {
    const state = createInitialState();
    state.factions.us_lab_b.safetyScore = 40; state.globalSafety = 50;
    const truth = getLaunchRisk(state, 'us_lab_b');
    recordIntelligence(state, 'us_gov', 'us_lab_b', 'inspection');
    const inspected = getObservedLaunchRisk(state, 'us_gov', 'us_lab_b')!;
    expect(inspected).toMatchObject({ low: truth.low, high: truth.high, source: 'inspection' });
    recordIntelligence(state, 'cn_lab', 'us_lab_b', 'espionage');
    expect(getObservedLaunchRisk(state, 'cn_lab', 'us_lab_b')).toMatchObject({ low: truth.low, high: truth.high, source: 'espionage' });
    recordIntelligence(state, 'us_lab_a', 'us_lab_b', 'publication');
    const published = getObservedLaunchRisk(state, 'us_lab_a', 'us_lab_b')!;
    expect(published.low).toBeCloseTo(Math.max(0, truth.low - 0.08));
    expect(published.high).toBeCloseTo(Math.min(1, truth.high + 0.08));
  });

  it('returns null once the report has expired', () => {
    const state = createInitialState();
    recordIntelligence(state, 'us_gov', 'us_lab_b', 'inspection');
    state.turn += 4;
    expect(getObservedLaunchRisk(state, 'us_gov', 'us_lab_b')).toBeNull();
  });
});

describe('assurance decay per milestone', () => {
  it('counts the lab milestones unlocked as generation', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_b;
    expect(getGeneration(lab)).toBe(0);
    lab.unlockedTechs.add(LAB_MILESTONE_TECHS[0]);
    lab.unlockedTechs.add(LAB_MILESTONE_TECHS[2]);
    expect(getGeneration(lab)).toBe(2);
    expect(getGeneration(state.factions.us_gov)).toBe(0);
  });

  it('decays 35%, less 7 points per Alignment level and 10 for Supervised automation, more for Closed loop, OpenBrain 10 less, floored at 10%', () => {
    const state = createInitialState();
    const nexus = state.factions.us_lab_b, openBrain = state.factions.us_lab_a;
    expect(getDecayRate(nexus)).toBeCloseTo(0.35);
    expect(getDecayRate(openBrain)).toBeCloseTo(0.25);
    nexus.unlockedTechs.add('safe_align_1');
    nexus.unlockedTechs.add('safe_align_2');
    expect(getDecayRate(nexus)).toBeCloseTo(0.21);
    nexus.unlockedTechs.add('cap_closed_loop');
    expect(getDecayRate(nexus)).toBeCloseTo(0.31);
    for (const id of ['safe_align_1', 'safe_align_2', 'safe_align_3', 'cap_supervised_automation']) openBrain.unlockedTechs.add(id);
    expect(getDecayRate(openBrain)).toBeCloseTo(0.10); // 0.35 - 0.21 - 0.10 - 0.10 = -0.06, floored
  });

  it('applies decay and re-rolls riskBias once per newly unlocked milestone', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_b;
    lab.safetyScore = 80;
    const campaign = ensureCampaignState(state).factions.us_lab_b;
    expect(campaign.riskBias).toBe(0);

    lab.unlockedTechs.add(LAB_MILESTONE_TECHS[0]);
    syncGeneration(state, lab, () => 0.75);
    expect(lab.safetyScore).toBeCloseTo(80 * 0.65);
    expect(campaign.riskBias).toBeCloseTo(0.5);
    expect(campaign.assuranceGeneration).toBe(1);

    // Calling again without a new milestone changes nothing.
    syncGeneration(state, lab, () => 0);
    expect(lab.safetyScore).toBeCloseTo(52);
    expect(campaign.riskBias).toBeCloseTo(0.5);

    lab.unlockedTechs.add(LAB_MILESTONE_TECHS[1]);
    syncGeneration(state, lab, () => 0);
    expect(lab.safetyScore).toBeCloseTo(52 * 0.65);
    expect(campaign.riskBias).toBe(-1);
    expect(campaign.assuranceGeneration).toBe(2);
  });

  it('does not decay governments', () => {
    const state = createInitialState();
    const gov = state.factions.us_gov;
    const before = gov.safetyScore;
    syncGeneration(state, gov, () => 0.5);
    expect(gov.safetyScore).toBe(before);
  });

  it('defaults riskBias to 0 and does not retroactively decay when loading an old save', () => {
    const state = createInitialState();
    state.factions.us_lab_a.unlockedTechs.add(LAB_MILESTONE_TECHS[0]);
    const json = JSON.parse(JSON.stringify(serializeState(state)));
    for (const f of Object.values(json.campaign.factions) as Array<Record<string, unknown>>) { delete f.riskBias; delete f.assuranceGeneration; }
    const loaded = deserializeState(json);
    const campaign = ensureCampaignState(loaded);
    expect(campaign.factions.us_lab_a.riskBias).toBe(0);
    expect(campaign.factions.us_lab_a.assuranceGeneration).toBe(1);
    const before = loaded.factions.us_lab_a.safetyScore;
    syncGeneration(loaded, loaded.factions.us_lab_a, () => 0.5);
    expect(loaded.factions.us_lab_a.safetyScore).toBe(before);
  });

  it('persists riskBias across a save', () => {
    const state = createInitialState();
    ensureCampaignState(state).factions.us_lab_b.riskBias = -0.42;
    const loaded = deserializeState(JSON.parse(JSON.stringify(serializeState(state))));
    expect(ensureCampaignState(loaded).factions.us_lab_b.riskBias).toBe(-0.42);
  });
});

describe('resolveLaunch', () => {
  const setup = (assurance: number, globalSafety: number) => {
    const state = createInitialState();
    state.factions.us_lab_a.safetyScore = assurance;
    state.globalSafety = globalSafety;
    return state;
  };

  it('splits outcomes at point and point + min(0.8 * point, 0.95 - point)', () => {
    const state = setup(70, 100); // point = 0.02 + 20 * 0.012 = 0.26
    const { point } = getLaunchRisk(state, 'us_lab_a');
    expect(point).toBeCloseTo(0.26);
    expect(resolveLaunch(state, 'us_lab_a', () => point - 0.001)).toBe('catastrophe');
    expect(resolveLaunch(state, 'us_lab_a', () => point)).toBe('contained');
    expect(resolveLaunch(state, 'us_lab_a', () => point + point * 0.8 - 0.001)).toBe('contained');
    expect(resolveLaunch(state, 'us_lab_a', () => point + point * 0.8 + 0.001)).toBe('success');
  });

  it('caps the contained range at 0.95 for very risky launches', () => {
    const state = setup(0, 0); // point = 0.90, contained only up to 0.95
    expect(resolveLaunch(state, 'us_lab_a', () => 0.89)).toBe('catastrophe');
    expect(resolveLaunch(state, 'us_lab_a', () => 0.94)).toBe('contained');
    expect(resolveLaunch(state, 'us_lab_a', () => 0.96)).toBe('success');
  });

  it('reaches all three outcomes with a seeded rng, at roughly the modelled rates', () => {
    const state = setup(70, 100);
    const rng = mulberry32(2026);
    const counts = { success: 0, contained: 0, catastrophe: 0 };
    for (let i = 0; i < 4000; i++) counts[resolveLaunch(state, 'us_lab_a', rng)] += 1;
    expect(counts.catastrophe).toBeGreaterThan(0);
    expect(counts.contained).toBeGreaterThan(0);
    expect(counts.success).toBeGreaterThan(0);
    expect(counts.catastrophe / 4000).toBeCloseTo(0.26, 1);
    expect(counts.contained / 4000).toBeCloseTo(0.208, 1);
  });

  it('is the same for the same seed', () => {
    const state = setup(60, 70);
    const run = (seed: number) => { const rng = mulberry32(seed); return Array.from({ length: 50 }, () => resolveLaunch(state, 'us_lab_a', rng)); };
    expect(run(5)).toEqual(run(5));
  });
});

describe('applyContainedFailure', () => {
  it('applies the contained-failure costs, relaunch cooldown and political response', () => {
    const state = createInitialState();
    state.turn = 10;
    const lab = state.factions.us_lab_a;
    lab.capabilityScore = 60; lab.resources.trust = 70; lab.resources.capital = 50;
    const gov = state.factions.us_gov, cnGov = state.factions.cn_gov;
    const govInfluence = gov.resources.influence;
    const opinions = Object.fromEntries(Object.values(state.factions).filter((f) => f.type === 'lab').map((f) => [f.id, f.publicOpinion]));
    const campaign = ensureCampaignState(state);
    campaign.factions.us_lab_a.deployment = { announcedTurn: 8, launchTurn: 10, status: 'launched' };

    applyContainedFailure(state, 'us_lab_a');

    expect(lab.capabilityScore).toBe(50);
    expect(lab.resources.trust).toBe(45);
    expect(lab.resources.capital).toBe(30);
    expect(campaign.factions.us_lab_a.deployment).toBeNull();
    expect(campaign.factions.us_lab_a.cooldowns.deploy_agi).toBe(14);
    for (const [id, opinion] of Object.entries(opinions)) expect(state.factions[id].publicOpinion).toBe(Math.max(0, opinion - 10));
    expect(gov.resources.influence).toBe(govInfluence + 10);
    expect(campaign.factions.us_gov.regulatoryCoverage.us_lab_a).toBe(14);
    expect(campaign.factions.us_gov.regulatoryCoverage.us_lab_b).toBe(14);
    expect(campaign.factions.us_gov.regulatoryCoverage.cn_lab).toBeUndefined();
    expect(campaign.factions.cn_gov.regulatoryCoverage.cn_lab).toBe(14);
    expect(cnGov.resources.influence).toBeGreaterThan(0);
    expect(state.globalSafetyModifier).toBe(3);
  });
});
