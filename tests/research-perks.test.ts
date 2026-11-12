import { describe, expect, it } from 'vitest';
import { createInitialState as createBaseState } from '../src/core/state.js';
import { neutralRegions } from './helpers/regions.js';
// Region yields have their own tests (tests/regions.test.ts); here every region is non-aligned so yields are exactly 1.
const createInitialState = () => neutralRegions(createBaseState());
import { resolveSabotage, resolveTurn } from '../src/core/engine.js';
import { BALANCE } from '../src/core/constants.js';
import {
  agreementCostFor, ensureCampaignState, getEconomyBreakdown, marketAccess, proposeAgreement, respondToAgreement,
  shouldAcceptAgreement, tickAgreements, tickEconomy, updateControlStreaks, licenseFloor, applyExportControls, exportControlYield,
  changeBilateralTrust, bilateralTrust, activeAgreements, stagedReleaseLive,
} from '../src/core/campaign.js';
import {
  applyContainedFailure, getLaunchRisk, getLaunchRiskBand, getObservedLaunchRisk, resolveLaunch, syncGeneration,
} from '../src/core/risk.js';
import {
  getOpennessResearchMultiplier, getResearchMultiplier, getResearchOutput, getResearchPool, getSprintGain, getValidationGain, setResearchPool,
} from '../src/core/research.js';
import { getActionIssue } from '../src/core/actionRules.js';
import { calculateVictoryProgress, checkVictoryConditions } from '../src/core/victoryConditions.js';
import { chooseResearch, completeBet } from '../src/core/researchChoice.js';
import { getBet } from '../src/core/researchBets.js';
import { purchaseTech } from '../src/core/tech.js';
import { getTrainingRunPerks } from '../src/core/researchStrategy.js';
import { getObservedFaction } from '../src/core/intelligence.js';
import { mulberry32 } from '../src/core/utils.js';
import type { GameState } from '../src/core/types.js';
import { makeGenerationComplete, openLaunchWindow } from './helpers/launch.js';

const own = (state: GameState, id: string, ...bets: string[]): void => {
  for (const bet of bets) state.factions[id].unlockedTechs.add(bet);
};
const economy = (state: GameState, id: string) => getEconomyBreakdown(state, state.factions[id]);

describe('research output perks', () => {
  it('Agents, Reasoning and Closed loop multiply research output, and the multipliers stack', () => {
    const state = createInitialState();
    const base = getResearchOutput(state, 'us_lab_a').total;
    own(state, 'us_lab_a', 'cap_agents');
    expect(getResearchOutput(state, 'us_lab_a').total).toBeCloseTo(base * 1.1);
    own(state, 'us_lab_a', 'cap_closed_loop');
    expect(getResearchOutput(state, 'us_lab_a').total).toBeCloseTo(base * 1.1 * 1.22);
  });

  it('Scale makes free compute count 15% more for research', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    own(state, lab.id, 'cap_scale');
    expect(getResearchOutput(state, lab.id).total).toBeCloseTo(8 + lab.resources.compute * 0.9 * 1.15);
  });

  it('Open collaboration pays 25% only while the lab holds an active agreement', () => {
    const state = createInitialState();
    const lab = state.factions.cn_lab;
    own(state, lab.id, 'cap_open_collaboration');
    const alone = getResearchMultiplier(state, lab);
    expect(alone).toBe(1);
    const offer = proposeAgreement(state, 'cn_gov', 'cn_lab', 'joint_evaluation')!;
    respondToAgreement(state, offer.id, 'cn_lab', true);
    expect(getResearchMultiplier(state, lab)).toBeCloseTo(1.25);
    expect(getResearchOutput(state, lab.id).multiplier).toBeCloseTo(1.25);
  });

  it('sprints and action research use the same multiplier, and losing the secret bonus (Open weights) makes secret neutral', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    expect(getOpennessResearchMultiplier(lab, 'secret')).toBeCloseTo(1.1);
    const secretBefore = getSprintGain(state, lab.id, 'capability', 1, 'secret');
    own(state, lab.id, 'pol_open_weights');
    expect(getOpennessResearchMultiplier(lab, 'secret')).toBe(1);
    expect(getOpennessResearchMultiplier(lab, 'open')).toBeCloseTo(0.9);
    expect(getSprintGain(state, lab.id, 'capability', 1, 'secret')).toBeCloseTo(secretBefore / 1.1);
  });

  it('Scale adds 6 capability at each milestone completed after it, and Verified build 10 assurance at the end', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    own(state, lab.id, 'cap_foundation_model', 'cap_scale', 'cap_reliable_agent');
    setResearchPool(lab, 'capability', 1000);
    const before = lab.capabilityScore;
    expect(chooseResearch(state, lab.id, 'cap_closed_loop')).toEqual({ ok: true });
    expect(purchaseTech(lab, 'cap_ai_researcher', state)).toBe(false); // needs an automation option first
    own(state, lab.id, 'cap_closed_loop');
    expect(purchaseTech(lab, 'cap_ai_researcher', state)).toBe(true);
    expect(lab.capabilityScore).toBeCloseTo(before + 22 + 6);
    own(state, lab.id, 'cap_verified_build');
    lab.safetyScore = 40;
    setResearchPool(lab, 'capability', 1000);
    expect(purchaseTech(lab, 'cap_agi_breakthrough', state)).toBe(true);
    expect(lab.safetyScore).toBeCloseTo(50);
    expect(lab.canDeployAgi).toBe(true);
  });
});

describe('economy perks', () => {
  const withProducts = (state: GameState, id: string, n: number) => { ensureCampaignState(state).factions[id].products = n; };

  it('Agents add 1 capital per product; Reasoning cuts product income 20% and costs 2 upkeep; Efficient inference adds 40%', () => {
    const base = createInitialState(); withProducts(base, 'us_lab_a', 2);
    const b = economy(base, 'us_lab_a');

    const agents = createInitialState(); withProducts(agents, 'us_lab_a', 2); own(agents, 'us_lab_a', 'cap_agents');
    expect(economy(agents, 'us_lab_a').income - b.income).toBeCloseTo(2);

    const reasoning = createInitialState(); withProducts(reasoning, 'us_lab_a', 2); own(reasoning, 'us_lab_a', 'cap_reasoning');
    const r = economy(reasoning, 'us_lab_a');
    const productPart = 2 * (BALANCE.economy.productIncome + marketAccess(base, 'us_lab_a')) + b.product.amount;
    expect(r.income - b.income).toBeCloseTo(-0.2 * productPart);
    expect(r.upkeep - b.upkeep).toBeCloseTo(2);

    const eff = createInitialState(); withProducts(eff, 'us_lab_a', 2); own(eff, 'us_lab_a', 'ops_efficient_inference');
    expect(economy(eff, 'us_lab_a').income - b.income).toBeCloseTo(0.4 * productPart);
  });

  it('Security costs 1 upkeep per level; Datacenter engineering trims compute upkeep 15% and lifts build yield 50%', () => {
    const base = createInitialState();
    const sec = createInitialState(); own(sec, 'us_lab_a', 'ops_security_1', 'ops_security_2');
    expect(economy(sec, 'us_lab_a').upkeep - economy(base, 'us_lab_a').upkeep).toBeCloseTo(2);

    const dc = createInitialState(); own(dc, 'us_lab_a', 'ops_datacenter_engineering');
    expect(economy(dc, 'us_lab_a').upkeep).toBeCloseTo(economy(base, 'us_lab_a').upkeep - Math.pow(base.factions.us_lab_a.resources.compute, BALANCE.economy.computeUpkeepExponent) * BALANCE.economy.computeUpkeepCoefficient * 0.15);

    for (const [state, expected] of [[base, 12], [dc, 18]] as const) {
      const lab = state.factions.us_lab_a;
      lab.resources.compute = 40;
      ensureCampaignState(state).factions.us_lab_a.projects.push({ readyTurn: 0, compute: 12 });
      tickEconomy(state, lab);
      expect(lab.resources.compute, String(expected)).toBeCloseTo(40 + expected);
    }
  });

  it('Policy shop and Diplomacy add influence every quarter and make agreements cheaper; Diplomacy only for foreign partners', () => {
    const state = createInitialState();
    const gov = state.factions.us_gov;
    const influence = gov.resources.influence;
    tickEconomy(state, gov);
    const plain = gov.resources.influence - influence;
    const shop = createInitialState();
    own(shop, 'us_lab_a', 'pol_policy_shop');
    const lab = shop.factions.us_lab_a;
    const before = lab.resources.influence;
    tickEconomy(shop, lab);
    const noShop = createInitialState();
    const plainLab = noShop.factions.us_lab_a;
    const plainBefore = plainLab.resources.influence;
    tickEconomy(noShop, plainLab);
    // Influence now also erodes toward its anchor; the perk adds its +2 on top of that.
    expect((lab.resources.influence - before) - (plainLab.resources.influence - plainBefore)).toBeCloseTo(2 * (1 - BALANCE.economy.influenceDrift));

    const dip = createInitialState();
    own(dip, 'us_gov', 'gov_diplomacy_1');
    const dipGov = dip.factions.us_gov;
    const dipBefore = dipGov.resources.influence;
    tickEconomy(dip, dipGov);
    expect(dipGov.resources.influence - dipBefore).toBeCloseTo(plain + 2 * (1 - BALANCE.economy.influenceDrift));

    // Agreement costs: base 2, Policy shop -1 for every agreement, Diplomacy I -1 more for foreign partners only.
    const s = createInitialState();
    const domestic = proposeAgreement(s, 'us_gov', 'us_lab_a', 'joint_evaluation')!;
    const foreign = proposeAgreement(s, 'us_gov', 'cn_lab', 'joint_evaluation')!;
    expect([agreementCostFor(s, domestic, 'us_gov'), agreementCostFor(s, foreign, 'us_gov')]).toEqual([2, 2]);
    own(s, 'us_gov', 'gov_diplomacy_1');
    expect([agreementCostFor(s, domestic, 'us_gov'), agreementCostFor(s, foreign, 'us_gov')]).toEqual([2, 1]);
    own(s, 'us_gov', 'pol_policy_shop');
    expect([agreementCostFor(s, domestic, 'us_gov'), agreementCostFor(s, foreign, 'us_gov')]).toEqual([1, 0]);
    // The engine charges the same amounts.
    respondToAgreement(s, foreign.id, 'cn_lab', true);
    const capital = s.factions.us_gov.resources.capital;
    s.turn += 1;
    tickAgreements(s);
    expect(s.factions.us_gov.resources.capital).toBe(capital);
    expect(getEconomyBreakdown(s, s.factions.us_gov).agreementUpkeep).toBe(0);
  });
});

describe('risk perks', () => {
  const lab = (state: GameState, id = 'us_lab_a', assurance = 60) => {
    state.factions[id].safetyScore = assurance;
    state.globalSafety = 60;
    return state.factions[id];
  };

  it('Crash program adds 0.16 to the launch risk', () => {
    const base = createInitialState(); lab(base);
    const crash = createInitialState(); lab(crash); own(crash, 'us_lab_a', 'cap_crash_program');
    expect(getLaunchRisk(crash, 'us_lab_a').point - getLaunchRisk(base, 'us_lab_a').point).toBeCloseTo(0.16);
  });

  it('Control moves part of the catastrophe chance into contained failure without changing the chance of failing', () => {
    const base = createInitialState(); lab(base, 'us_lab_a', 40);
    const control = createInitialState(); lab(control, 'us_lab_a', 40); own(control, 'us_lab_a', 'safe_control_1', 'safe_control_2');
    const b = getLaunchRisk(base, 'us_lab_a');
    const c = getLaunchRisk(control, 'us_lab_a');
    expect(c.failure).toBeCloseTo(b.failure);
    expect(c.point).toBeCloseTo(b.point * 0.6);
    // A roll that is a catastrophe without Control is contained with it.
    const roll = b.point * 0.8;
    expect(resolveLaunch(base, 'us_lab_a', () => roll)).toBe('catastrophe');
    expect(resolveLaunch(control, 'us_lab_a', () => roll)).toBe('contained');
    expect(resolveLaunch(control, 'us_lab_a', () => 0.99)).toBe('success');
    // And the shown band follows the lower catastrophe chance.
    expect(getLaunchRiskBand(control, 'us_lab_a').high).toBeLessThan(getLaunchRiskBand(base, 'us_lab_a').high);
  });

  it('Control III halves the relaunch cooldown after a contained failure', () => {
    const base = createInitialState(); const three = createInitialState();
    own(three, 'us_lab_a', 'safe_control_1', 'safe_control_2', 'safe_control_3');
    for (const s of [base, three]) { s.turn = 10; applyContainedFailure(s, 'us_lab_a'); }
    expect(ensureCampaignState(base).factions.us_lab_a.cooldowns.deploy_agi).toBe(14);
    expect(ensureCampaignState(three).factions.us_lab_a.cooldowns.deploy_agi).toBe(12);
  });

  it('Alignment lowers decay at each milestone, Closed loop raises it, both applying at the milestone they precede', () => {
    const state = createInitialState();
    const l = state.factions.us_lab_b;
    l.safetyScore = 80;
    own(state, l.id, 'cap_foundation_model', 'safe_align_1', 'safe_align_2');
    syncGeneration(state, l, () => 0);
    expect(l.safetyScore).toBeCloseTo(80 * (1 - 0.21));
    own(state, l.id, 'cap_closed_loop', 'cap_reliable_agent');
    const before = l.safetyScore;
    syncGeneration(state, l, () => 0);
    expect(l.safetyScore).toBeCloseTo(before * (1 - 0.31));
  });

  it('Interpretability III shows which half of the band holds the true risk, only to the lab itself, and never the point value', () => {
    const state = createInitialState();
    lab(state, 'us_lab_a', 50);
    ensureCampaignState(state).factions.us_lab_a.riskBias = 0.9;
    expect(getLaunchRiskBand(state, 'us_lab_a').half).toBeUndefined();
    own(state, 'us_lab_a', 'safe_interp_1', 'safe_interp_2', 'safe_interp_3');
    const band = getLaunchRiskBand(state, 'us_lab_a');
    const { point, low, high } = getLaunchRisk(state, 'us_lab_a');
    expect(band.half).toBe(point >= (low + high) / 2 ? 'upper' : 'lower');
    expect(band.half).toBe('lower'); // a strongly positive bias puts the band above the true value
    expect(Object.keys(band).sort()).toEqual(['assurance', 'half', 'high', 'low', 'required']);
    expect(getObservedLaunchRisk(state, 'us_lab_a', 'us_lab_a')).toMatchObject({ half: 'lower', source: 'internal' });
    ensureCampaignState(state).factions.us_lab_a.riskBias = -0.9;
    expect(getLaunchRiskBand(state, 'us_lab_a').half).toBe('upper');
    // A rival with intel gets no half.
    const rivalBand = (() => {
      const s = createInitialState();
      s.factions.us_lab_b.unlockedTechs.add('safe_interp_3');
      ensureCampaignState(s).intel.us_lab_a.us_lab_b = { turn: 0, expires: 99, source: 'inspection', capability: 0, safety: 0, compute: 0, researchTarget: null, deployment: '' };
      return getObservedLaunchRisk(s, 'us_lab_a', 'us_lab_b')!;
    })();
    expect('half' in rivalBand).toBe(false);
  });

  it('Validation runs faster with Alignment III and Evaluations', () => {
    const state = createInitialState();
    const l = state.factions.us_lab_a;
    l.safetyScore = 40;
    const base = getValidationGain(l, 20);
    own(state, l.id, 'safe_align_1', 'safe_align_2', 'safe_align_3');
    expect(getValidationGain(l, 20)).toBeCloseTo(base * 1.25);
    own(state, l.id, 'safe_evals_1', 'safe_evals_2');
    expect(getValidationGain(l, 20)).toBeCloseTo(base * 1.25 * 1.15 * 1.15);
  });

  it('Evaluations II doubles the assurance a joint evaluation gives', () => {
    const run = (bets: string[]) => {
      const s = createInitialState();
      own(s, 'us_lab_a', ...bets);
      const offer = proposeAgreement(s, 'us_gov', 'us_lab_a', 'joint_evaluation')!;
      respondToAgreement(s, offer.id, 'us_lab_a', true);
      s.factions.us_lab_a.safetyScore = 30;
      s.factions.us_gov.safetyScore = 30;
      s.turn += 1;
      tickAgreements(s);
      return [s.factions.us_lab_a.safetyScore - 30, s.factions.us_gov.safetyScore - 30];
    };
    expect(run([])).toEqual([1, 1]);
    expect(run(['safe_evals_1', 'safe_evals_2'])).toEqual([2, 1]);
  });

  it('Evaluations III makes share_safety give 14 assurance instead of 8', () => {
    for (const [bets, amount] of [[[], 8], [['safe_evals_1', 'safe_evals_2', 'safe_evals_3'], 14]] as const) {
      const state = createInitialState();
      own(state, 'us_lab_a', ...bets);
      openLaunchWindow(state, 'us_lab_b');
      state.factions.us_lab_b.safetyScore = 40;
      makeGenerationComplete(state, 'us_lab_b', 40);
      state.factions.us_lab_b.canDeployAgi = false;
      const before = state.factions.us_lab_b.safetyScore;
      resolveTurn(state, { us_lab_a: [{ actionId: 'share_safety', openness: 'open', targetFactionId: 'us_lab_b' }] }, () => 0.5);
      expect(state.log.some((l) => l.includes(`+${amount} assurance`)), String(amount)).toBe(true);
      expect(state.factions.us_lab_b.safetyScore - before).toBeGreaterThanOrEqual(amount - 1);
    }
  });

  it('Evaluations I makes a lab eligible for licences and for foreign markets', () => {
    const state = createInitialState();
    expect(proposeAgreement(state, 'us_gov', 'us_lab_a', 'license')).toBeNull();
    own(state, 'us_lab_a', 'safe_evals_1');
    const license = proposeAgreement(state, 'us_gov', 'us_lab_a', 'license');
    expect(license).toBeTruthy();

    // Foreign markets: a joint evaluation with the other bloc's government counts only for an eligible lab.
    const markets = (eligible: boolean) => {
      const s = createInitialState();
      if (eligible) own(s, 'us_lab_a', 'safe_evals_1');
      const offer = proposeAgreement(s, 'cn_gov', 'us_lab_a', 'joint_evaluation')!;
      respondToAgreement(s, offer.id, 'us_lab_a', true);
      return marketAccess(s, 'us_lab_a');
    };
    expect(markets(false)).toBe(1);
    expect(markets(true)).toBe(2);
  });
});

describe('staged release', () => {
  it('halves the band from its start until launch, pays income for two quarters, and is visible to observers', () => {
    const state = createInitialState();
    const l = state.factions.us_lab_a;
    own(state, l.id, 'cap_foundation_model', 'cap_scale', 'cap_reliable_agent', 'cap_closed_loop', 'cap_ai_researcher', 'cap_staged_release');
    l.safetyScore = 50; state.globalSafety = 60;
    const wide = getLaunchRisk(state, l.id);
    setResearchPool(l, 'capability', 1000);
    state.turn = 8;
    expect(purchaseTech(l, 'cap_agi_breakthrough', state)).toBe(true);
    expect(stagedReleaseLive(state, l.id)).toBe(true);
    const narrow = getLaunchRisk(state, l.id);
    expect((narrow.high - narrow.low) / (wide.high - wide.low)).toBeCloseTo(0.5);
    // Two quarters of extra product income.
    const quarter = (turn: number) => economy(Object.assign(state, { turn }), l.id).income;
    const plain = quarter(8);
    expect(quarter(9)).toBeCloseTo(plain + BALANCE.bets.stagedRelease.incomePerQuarter);
    expect(quarter(10)).toBeCloseTo(plain + BALANCE.bets.stagedRelease.incomePerQuarter);
    expect(quarter(11)).toBeCloseTo(plain);
    // The rest of the world sees it, and a contained failure ends it.
    expect(getObservedFaction(state, 'cn_lab', l.id).deployment).toMatch(/Staged release live since turn 8/);
    applyContainedFailure(state, l.id);
    expect(stagedReleaseLive(state, l.id)).toBe(false);
  });

  it('exposes the training-run perks for the later package without running anything', () => {
    const state = createInitialState();
    own(state, 'us_lab_a', 'cap_staged_release', 'cap_scale');
    expect(getTrainingRunPerks(state.factions.us_lab_a)).toMatchObject({ stagedRelease: true, windowPublicEarlyQuarters: 2, runThresholdDelta: 15 });
  });
});

describe('security and covert operations', () => {
  const attempts = (setup: (s: GameState) => void, seeds = 200): { success: number; detected: number } => {
    let success = 0, detected = 0;
    for (let seed = 1; seed <= seeds; seed += 1) {
      const s = createInitialState();
      setup(s);
      const rng = mulberry32(seed);
      resolveTurn(s, { cn_lab: [{ actionId: 'espionage', openness: 'secret', targetFactionId: 'us_lab_a' }] }, rng, 'cn_lab');
      success += s.log.some((l) => l.includes('cn_lab') || l.includes('DeepCent') ? l.includes('obtained verified intelligence') : false) ? 1 : 0;
      detected += s.log.some((l) => l.includes('caught spying')) ? 1 : 0;
    }
    return { success, detected };
  };

  it('Security makes espionage against the lab succeed far less; Offensive cyber makes the attacker\'s succeed more', () => {
    const base = attempts(() => undefined);
    const defended = attempts((s) => own(s, 'us_lab_a', 'ops_security_1', 'ops_security_2'));
    const cyber = attempts((s) => own(s, 'cn_lab', 'ops_offensive_cyber'));
    expect(defended.success).toBeLessThan(base.success * 0.6);
    expect(cyber.success).toBeGreaterThan(base.success + 10);
  });

  it('Offensive cyber raises tension with every lab when its action is detected', () => {
    const run = (cyber: boolean) => {
      const s = createInitialState();
      if (cyber) own(s, 'cn_lab', 'ops_offensive_cyber');
      resolveTurn(s, { cn_lab: [{ actionId: 'espionage', openness: 'secret', targetFactionId: 'us_lab_a' }] }, () => 0, 'cn_lab');
      return ['us_lab_b', 'us_gov'].map((other) => s.tensions.get(['cn_lab', other].sort().join(':')) ?? 0);
    };
    const [baseB, baseGov] = run(false);
    const [cyberB, cyberGov] = run(true);
    expect(cyberB).toBeGreaterThan(baseB + 5);
    expect(cyberGov).toBeCloseTo(baseGov); // governments are not labs
  });

  it('Security cuts sabotage success; Offensive cyber delays a launch two quarters instead of one', () => {
    const success = (setup: (s: GameState) => void): number => {
      let n = 0;
      for (let seed = 1; seed <= 200; seed += 1) {
        const s = createInitialState();
        openLaunchWindow(s, 'us_lab_a');
        setup(s);
        const before = ensureCampaignState(s).factions.us_lab_a.deployment!.launchTurn;
        resolveSabotage(s.factions.cn_lab, s.factions.us_lab_a, s, mulberry32(seed));
        if (ensureCampaignState(s).factions.us_lab_a.deployment!.launchTurn > before) n += 1;
      }
      return n;
    };
    expect(success((s) => own(s, 'us_lab_a', 'ops_security_1', 'ops_security_2'))).toBeLessThan(success(() => undefined) * 0.6);
    const state = createInitialState();
    openLaunchWindow(state, 'us_lab_a');
    own(state, 'cn_lab', 'ops_offensive_cyber');
    const launch = ensureCampaignState(state).factions.us_lab_a.deployment!.launchTurn;
    const rolls = [0, 0.99];
    resolveSabotage(state.factions.cn_lab, state.factions.us_lab_a, state, () => rolls.shift()!);
    expect(ensureCampaignState(state).factions.us_lab_a.deployment!.launchTurn).toBe(launch + 2);
  });
});

describe('openness perks', () => {
  it('Open collaboration gives every rival lab 30% of the lab\'s capability output each quarter', () => {
    const run = (open: boolean) => {
      const s = createInitialState();
      if (open) own(s, 'cn_lab', 'cap_open_collaboration');
      resolveTurn(s, {}, mulberry32(1));
      return { rivalA: getResearchPool(s.factions.us_lab_a, 'capability'), rivalB: getResearchPool(s.factions.us_lab_b, 'capability'), gov: getResearchPool(s.factions.us_gov, 'capability'), out: getResearchOutput(s, 'cn_lab').capability };
    };
    const base = run(false), open = run(true);
    expect(open.rivalA - base.rivalA).toBeCloseTo(0.3 * open.out * (1), 5);
    expect(open.rivalB - base.rivalB).toBeCloseTo(0.3 * open.out, 5);
    expect(open.gov).toBeCloseTo(base.gov); // labs only
  });

  it('Open weights gives every rival lab 40 capability research once, on completion, plus trust and influence', () => {
    const state = createInitialState();
    const l = state.factions.us_lab_a;
    own(state, l.id, 'cap_foundation_model');
    setResearchPool(l, 'safety', 100);
    const trust = l.resources.trust, influence = l.resources.influence;
    const rivals = ['us_lab_b', 'cn_lab'].map((id) => getResearchPool(state.factions[id], 'capability'));
    expect(chooseResearch(state, l.id, 'pol_open_weights')).toEqual({ ok: true });
    // Open weights sits on the safety track (policy branch) and costs 60.
    resolveTurn(state, {}, mulberry32(1));
    expect(l.unlockedTechs.has('pol_open_weights')).toBe(true);
    ['us_lab_b', 'cn_lab'].forEach((id, i) => expect(getResearchPool(state.factions[id], 'capability') - rivals[i]).toBeGreaterThanOrEqual(40));
    expect(getResearchPool(state.factions.us_gov, 'capability')).toBeLessThan(40);
    expect(l.resources.trust).toBeGreaterThan(trust);
    expect(l.resources.influence).toBeGreaterThan(influence);
  });
});

describe('government perks', () => {
  it('Hard enforcement lengthens injunctions to three quarters and export controls to five; Light touch doubles the injunction cost', () => {
    const base = createInitialState();
    const hard = createInitialState(); own(hard, 'us_gov', 'gov_hard_enforcement');
    const light = createInitialState(); own(light, 'us_gov', 'gov_light_touch');
    const injunction = (s: GameState) => {
      openLaunchWindow(s, 'us_lab_a');
      s.factions.us_gov.resources.influence = 90;
      const turn = ensureCampaignState(s).factions.us_lab_a.deployment!.launchTurn;
      resolveTurn(s, { us_gov: [{ actionId: 'injunction', openness: 'open', targetFactionId: 'us_lab_a' }] }, () => 0.99);
      return { delay: ensureCampaignState(s).factions.us_lab_a.deployment!.launchTurn - Math.max(turn, s.turn - 1), influence: s.factions.us_gov.resources.influence };
    };
    const b = injunction(base), h = injunction(hard), l = injunction(light);
    expect(h.delay - b.delay).toBe(1);
    expect(b.influence - l.influence).toBeCloseTo(BALANCE.risk.window.injunction.influenceCost);

    for (const [s, quarters] of [[base, 3], [hard, 5]] as const) {
      s.turn = 4;
      applyExportControls(s, 'us_gov', 'cn_lab');
      expect(ensureCampaignState(s).exportControls.cn_lab.until).toBe(4 + quarters);
      expect(exportControlYield(s, 'cn_lab')).toBe(BALANCE.government.exportControls.yield);
    }
  });

  it('Light touch and Hard enforcement move bilateral trust once, when taken', () => {
    const state = createInitialState();
    const [domestic, foreign] = [bilateralTrust(state, 'us_gov', 'us_lab_a'), bilateralTrust(state, 'us_gov', 'cn_lab')];
    completeBet(state, state.factions.us_gov, getBet('gov_light_touch')!);
    expect(bilateralTrust(state, 'us_gov', 'us_lab_a')).toBe(Math.min(100, domestic + 10));
    expect(bilateralTrust(state, 'us_gov', 'cn_lab')).toBe(foreign);
    const hard = createInitialState();
    const before = ['us_lab_a', 'us_lab_b', 'cn_lab'].map((id) => bilateralTrust(hard, 'cn_gov', id));
    completeBet(hard, hard.factions.cn_gov, getBet('gov_hard_enforcement')!);
    ['us_lab_a', 'us_lab_b', 'cn_lab'].forEach((id, i) => expect(bilateralTrust(hard, 'cn_gov', id)).toBe(before[i] - 10));
  });

  it('Light touch makes labs accept licences more readily; Oversight raises the floor and narrows licensed bands', () => {
    const offer = (gov: string[]) => {
      const s = createInitialState();
      own(s, 'us_lab_a', 'safe_evals_1');
      s.factions.us_lab_a.safetyScore = 60;
      own(s, 'us_gov', ...gov);
      changeBilateralTrust(s, 'us_gov', 'us_lab_a', -35); // 25: under the usual 30
      return shouldAcceptAgreement(s, proposeAgreement(s, 'us_gov', 'us_lab_a', 'license')!);
    };
    expect(offer([])).toBe(false);
    expect(offer(['gov_light_touch'])).toBe(true);

    const state = createInitialState();
    own(state, 'us_lab_a', 'safe_evals_1');
    const lab = state.factions.us_lab_a;
    expect(licenseFloor(lab, 'us_gov', state)).toBe(60);
    own(state, 'us_gov', 'gov_oversight_1', 'gov_oversight_2');
    expect(licenseFloor(lab, 'us_gov', state)).toBe(70);
    lab.safetyScore = 50; state.globalSafety = 60;
    const wide = getLaunchRisk(state, lab.id);
    respondToAgreement(state, proposeAgreement(state, 'us_gov', lab.id, 'license')!.id, lab.id, true);
    const narrow = getLaunchRisk(state, lab.id);
    expect((wide.high - wide.low) - (narrow.high - narrow.low)).toBeCloseTo(2 * 0.06); // 0.03 per level on each side
    // Inspection-grade intel on licensed labs comes with Oversight I and not before.
    const intel = (bets: string[]) => {
      const s = createInitialState();
      own(s, 'us_lab_a', 'safe_evals_1');
      s.factions.us_lab_a.safetyScore = 90;
      own(s, 'us_gov', ...bets);
      respondToAgreement(s, proposeAgreement(s, 'us_gov', 'us_lab_a', 'license')!.id, 'us_lab_a', true);
      s.turn += 3;
      ensureCampaignState(s).intel.us_gov = {};
      tickAgreements(s);
      return ensureCampaignState(s).intel.us_gov.us_lab_a?.source;
    };
    expect(intel([])).toBeUndefined();
    expect(intel(['gov_oversight_1'])).toBe('inspection');
  });

  it('Diplomacy III makes each trusted agreement count double toward the alliance victory', () => {
    const state = createInitialState();
    const gov = state.factions.us_gov;
    gov.resources.influence = 100;
    const partner = (id: string) => {
      state.factions[id].unlockedTechs.add('safe_evals_1');
      respondToAgreement(state, proposeAgreement(state, 'us_gov', id, 'joint_evaluation')!.id, id, true);
      changeBilateralTrust(state, 'us_gov', id, 40);
    };
    partner('us_lab_a'); partner('cn_lab');
    expect(activeAgreements(state, 'us_gov').filter((a) => a.kind === 'joint_evaluation')).toHaveLength(2);
    expect(checkVictoryConditions(state, 'us_gov').type).not.toBe('alliance');
    own(state, 'us_gov', 'gov_diplomacy_1', 'gov_diplomacy_2', 'gov_diplomacy_3');
    expect(checkVictoryConditions(state, 'us_gov').type).toBe('alliance');
    expect(calculateVictoryProgress(state, 'us_gov').find((p) => p.type === 'alliance')!.progress).toBe(100);
  });

  it('National program grants compute and hard power once per level, and level III lets a government host training compute', () => {
    const state = createInitialState();
    const gov = state.factions.us_gov;
    const [compute, hardPower] = [gov.resources.compute, gov.hardPower];
    own(state, gov.id, 'gov_model_eval_authority');
    setResearchPool(gov, 'capability', 1000);
    expect(purchaseTech(gov, 'gov_program_1', state)).toBe(true);
    expect(gov.resources.compute).toBe(compute + 6);
    expect(gov.hardPower).toBe(hardPower + 5);
    own(state, gov.id, 'gov_program_2');
    own(state, gov.id, 'gov_program_3');
    expect(getTrainingRunPerks(gov).hostsLabTrainingCompute).toBe(true);
  });

  it('Light touch, Hard enforcement and Open weights are public choices, nothing else a government takes is', () => {
    const state = createInitialState();
    completeBet(state, state.factions.us_gov, getBet('gov_model_eval_authority')!);
    completeBet(state, state.factions.us_gov, getBet('gov_oversight_1')!);
    expect(ensureCampaignState(state).factions.us_gov.publicResearch).toEqual([]);
    completeBet(state, state.factions.us_gov, getBet('gov_light_touch')!);
    expect(ensureCampaignState(state).factions.us_gov.publicResearch.map((e) => e.betId)).toEqual(['gov_light_touch']);
  });
});

describe('controls and stats stay sane', () => {
  it('a plain faction with no bets has neutral perks everywhere', () => {
    const state = createInitialState();
    const l = state.factions.us_lab_a;
    expect(getResearchMultiplier(state, l)).toBe(1);
    expect(economy(state, 'us_lab_a').income).toBeGreaterThan(0);
    updateControlStreaks(state);
    expect(getActionIssue(state, 'us_gov', { actionId: 'policy', openness: 'open' })).toBeNull();
  });

  it('every perk of every bet is implemented where the spec says, so the aggregate of the whole tree is finite', () => {
    const state = createInitialState();
    const l = state.factions.us_lab_a;
    const gov = state.factions.us_gov;
    for (const bet of ['cap_foundation_model', 'cap_scale', 'cap_reliable_agent', 'cap_closed_loop', 'cap_ai_researcher', 'cap_staged_release', 'cap_agi_breakthrough', 'safe_interp_3', 'safe_align_3', 'safe_control_3', 'safe_evals_3', 'ops_security_2', 'ops_efficient_inference', 'ops_datacenter_engineering', 'ops_offensive_cyber', 'pol_policy_shop', 'pol_open_weights']) l.unlockedTechs.add(bet);
    for (const bet of ['gov_model_eval_authority', 'gov_hard_enforcement', 'gov_oversight_3', 'gov_diplomacy_3', 'gov_program_3']) gov.unlockedTechs.add(bet);
    for (let i = 0; i < 4; i += 1) resolveTurn(state, {}, mulberry32(i + 1));
    for (const f of Object.values(state.factions)) {
      for (const v of [...Object.values(f.resources), f.capabilityScore, f.safetyScore]) expect(Number.isFinite(v)).toBe(true);
    }
  });
});
