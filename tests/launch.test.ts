import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { resolveSabotage, resolveTurn } from '../src/core/engine.js';
import { changeBilateralTrust, ensureCampaignState, recordIntelligence } from '../src/core/campaign.js';
import { getActionIssue } from '../src/core/actionRules.js';
import { getLaunchRisk, getObservedLaunchRisk } from '../src/core/risk.js';
import { BALANCE, OPENNESS_MULTIPLIERS } from '../src/core/constants.js';
import { chooseWindowMove, decideLaunch } from '../src/ai/launchPolicy.js';
import { decideActionsHeuristic } from '../src/ai/decideActions.js';
import type { ActionChoice, GameState } from '../src/core/types.js';
import { makeGenerationComplete, openLaunchWindow } from './helpers/launch.js';

const LAUNCH: Record<string, ActionChoice[]> = { us_lab_a: [{ actionId: 'deploy_agi', openness: 'open' }] };

/** A state where OpenBrain's window is open and every faction has assurance 100 (launch risk at its 2% floor). */
function readyState(): GameState {
  const state = createInitialState();
  for (const f of Object.values(state.factions)) f.safetyScore = 100;
  makeGenerationComplete(state, 'us_lab_a', 100);
  openLaunchWindow(state, 'us_lab_a');
  state.globalSafety = 100;
  return state;
}

describe('launch resolution in the engine', () => {
  it('success: the launching lab wins and the log says what happened and why', () => {
    const state = readyState();
    resolveTurn(state, LAUNCH, () => 0.99);
    expect(state.gameOver).toBe(true);
    expect(state.winnerId).toBe('us_lab_a');
    expect(state.victoryType).toBe('safe_agi');
    const line = state.log.find((l) => l.includes('launched AGI'))!;
    expect(line).toMatch(/assurance 100 of 90 needed/);
    expect(line).toMatch(/estimated launch risk \d+–\d+%/);
    expect(line).toMatch(/the system held/);
  });

  it('success keeps the dominant and public-trust classifications', () => {
    const dominant = readyState();
    dominant.factions.us_lab_a.capabilityScore = 95;
    for (const id of ['us_lab_b', 'cn_lab']) dominant.factions[id].capabilityScore = 10;
    resolveTurn(dominant, LAUNCH, () => 0.99);
    expect(dominant.victoryType).toBe('dominant');

    const trusted = readyState();
    const lab = trusted.factions.us_lab_a;
    lab.capabilityScore = 85; lab.resources.trust = 100;
    lab.unlockedTechs.add('safe_evals_1'); // foreign-market eligibility: markets beyond home need Evaluations I
    for (const id of ['us_lab_b', 'cn_lab']) trusted.factions[id].capabilityScore = 80;
    ensureCampaignState(trusted).factions.us_lab_a.products = 3;
    // Premise changed (scarcity): trust now erodes toward its anchor each quarter, so a lab must keep earning it. This test
    // is about the classification, not the drift, so the lab is given the trust it would have kept earning.
    const drift = BALANCE.economy.trustDrift;
    BALANCE.economy.trustDrift = 0;
    try { resolveTurn(trusted, LAUNCH, () => 0.99); } finally { BALANCE.economy.trustDrift = drift; }
    expect(trusted.winnerId).toBe('us_lab_a');
    expect(trusted.victoryType).toBe('public_trust');
  });

  it('catastrophe: the game ends, nobody wins, and the loss is recorded', () => {
    const state = readyState();
    resolveTurn(state, LAUNCH, () => 0);
    expect(state.gameOver).toBe(true);
    expect(state.winnerId).toBeUndefined();
    expect(state.lossType).toBe('catastrophe');
    expect(state.loserId).toBe('us_lab_a');
    expect(state.log.some((l) => l.includes('launched AGI') && l.includes('failed catastrophically'))).toBe(true);
  });

  it('never reveals the hidden launch risk in the log', () => {
    const state = readyState();
    const { point } = getLaunchRisk(state, 'us_lab_a');
    resolveTurn(state, LAUNCH, () => 0);
    expect(state.log.join('\n')).not.toContain(point.toFixed(2));
  });

  it('contained failure: the game continues with the spec penalties and a relaunch cooldown', () => {
    // point = 0.02 at assurance 100, so contained covers [0.02, 0.036): a constant 0.03 lands there.
    const hit = readyState();
    const baseline = readyState();
    for (const s of [hit, baseline]) s.factions.us_gov.resources.influence = 50; // leave headroom below the cap of 100
    resolveTurn(baseline, {}, () => 0.03);
    resolveTurn(hit, LAUNCH, () => 0.03);

    expect(hit.gameOver).toBe(false);
    expect(hit.winnerId).toBeUndefined();
    const a = hit.factions.us_lab_a, b = baseline.factions.us_lab_a;
    expect(a.capabilityScore - b.capabilityScore).toBeCloseTo(-10);
    // The launching action is public, which carries its usual open-action trust, so -25 shows as -24 here.
    expect(a.resources.trust - b.resources.trust).toBeCloseTo(-25 + OPENNESS_MULTIPLIERS.open.trustDelta);
    expect(a.resources.capital - b.resources.capital).toBeCloseTo(-20);
    expect(hit.campaign!.factions.us_lab_a.deployment).toBeNull();
    expect(hit.campaign!.factions.us_lab_a.cooldowns.deploy_agi).toBe(hit.turn + 4);
    expect(hit.factions.us_lab_b.publicOpinion - baseline.factions.us_lab_b.publicOpinion).toBeCloseTo(-10);
    expect(hit.factions.us_gov.resources.influence - baseline.factions.us_gov.resources.influence).toBeCloseTo(10);
    expect(hit.campaign!.factions.us_gov.regulatoryCoverage.us_lab_a).toBe(hit.turn + 4);
    expect(hit.globalSafetyModifier).toBe(3);
    expect(hit.log.some((l) => l.includes('failure was contained'))).toBe(true);
  });

  it('after a contained failure the lab cannot announce or launch until the cooldown ends', () => {
    const state = readyState();
    resolveTurn(state, LAUNCH, () => 0.03);
    expect(getActionIssue(state, 'us_lab_a', { actionId: 'deploy_agi', openness: 'open' }, state.turn + 1)).toMatch(/Available again on turn/);
    state.turn += 3;
    expect(getActionIssue(state, 'us_lab_a', { actionId: 'deploy_agi', openness: 'open' }, state.turn + 1)).toBeNull();
  });

  it('plays a full window: announce, wait two quarters, then launch', () => {
    const state = createInitialState();
    for (const f of Object.values(state.factions)) f.safetyScore = 100;
    makeGenerationComplete(state, 'us_lab_a', 100);
    resolveTurn(state, LAUNCH, () => 0.99);
    expect(state.gameOver).toBe(false);
    expect(state.campaign!.factions.us_lab_a.deployment).toMatchObject({ status: 'preparing', launchTurn: 3 });
    resolveTurn(state, {}, () => 0.99);
    resolveTurn(state, LAUNCH, () => 0.99);
    expect(state.gameOver).toBe(true);
    expect(state.winnerId).toBe('us_lab_a');
  });
});

describe('deployment-window moves (R5)', () => {
  const window = BALANCE.risk.window;
  const legal = (state: GameState, who: string, choice: ActionChoice) => getActionIssue(state, who, choice, state.turn + 1);

  it('are illegal while no window is open', () => {
    const state = createInitialState();
    for (const [who, actionId, target] of [['us_lab_a', 'share_safety', 'us_lab_b'], ['us_gov', 'injunction', 'us_lab_a'], ['cn_lab', 'sabotage', 'us_lab_a']] as const) {
      expect(legal(state, who, { actionId, openness: 'open', targetFactionId: target })).toBe('Requires an announced deployment window.');
    }
  });

  it('share_safety: +8 assurance for the target, 6 capital, trust 40 needed, inspection-grade intel back', () => {
    const state = createInitialState();
    openLaunchWindow(state, 'us_lab_b');
    const choice: ActionChoice = { actionId: 'share_safety', openness: 'open', targetFactionId: 'us_lab_b' };
    expect(legal(state, 'us_lab_a', choice)).toBeNull();
    changeBilateralTrust(state, 'us_lab_a', 'us_lab_b', -30);
    expect(legal(state, 'us_lab_a', choice)).toMatch(/bilateral trust/);
    changeBilateralTrust(state, 'us_lab_a', 'us_lab_b', 30);

    state.factions.us_lab_b.safetyScore = 50;
    const capital = state.factions.us_lab_a.resources.capital;
    makeGenerationComplete(state, 'us_lab_b', 50);
    state.factions.us_lab_b.canDeployAgi = false;
    resolveTurn(state, { us_lab_a: [choice] }, () => 0.5);
    expect(state.log.some((l) => l.includes('shared its safety work'))).toBe(true);
    expect(state.factions.us_lab_b.safetyScore).toBeGreaterThanOrEqual(50 + window.shareSafety.assurance - 1);
    expect(state.factions.us_lab_a.resources.capital).toBeLessThan(capital + 15 - window.shareSafety.capitalCost + 1);
    const report = state.campaign!.intel.us_lab_b.us_lab_a;
    expect(report.source).toBe('inspection');
    expect(getObservedLaunchRisk(state, 'us_lab_b', 'us_lab_a')).not.toBeNull();
  });

  it('injunction: needs jurisdiction and 60 influence, costs 10, delays the launch two quarters', () => {
    const state = createInitialState();
    openLaunchWindow(state, 'us_lab_a');
    const choice: ActionChoice = { actionId: 'injunction', openness: 'open', targetFactionId: 'us_lab_a' };
    state.factions.us_gov.resources.influence = 59;
    expect(legal(state, 'us_gov', choice)).toMatch(/influence of at least 60/);
    state.factions.us_gov.resources.influence = 80;
    expect(legal(state, 'us_gov', choice)).toBeNull();
    expect(legal(state, 'cn_gov', { ...choice })).toMatch(/jurisdiction/);
    expect(legal(state, 'us_gov', { actionId: 'injunction', openness: 'open', targetFactionId: 'us_lab_b' })).toMatch(/no announced deployment window/);

    const launchTurn = state.campaign!.factions.us_lab_a.deployment!.launchTurn;
    resolveTurn(state, { us_gov: [choice] }, () => 0.99);
    expect(state.campaign!.factions.us_lab_a.deployment!.launchTurn).toBe(Math.max(launchTurn, state.turn) + 2);
    expect(state.log.some((l) => l.includes('obtained an injunction'))).toBe(true);
  });

  it('sabotage: delays a launch one quarter on success, and detection costs tension and trust', () => {
    const state = createInitialState();
    openLaunchWindow(state, 'us_lab_a');
    const choice: ActionChoice = { actionId: 'sabotage', openness: 'secret', targetFactionId: 'us_lab_a' };
    expect(legal(state, 'cn_lab', choice)).toBeNull();
    expect(legal(state, 'cn_lab', { ...choice, targetFactionId: 'us_lab_b' })).toMatch(/no announced deployment window/);

    const launchTurn = state.campaign!.factions.us_lab_a.deployment!.launchTurn;
    const rolls = [0, 0.99]; // succeeds, is not detected
    resolveSabotage(state.factions.cn_lab, state.factions.us_lab_a, state, () => rolls.shift()!);
    expect(state.campaign!.factions.us_lab_a.deployment!.launchTurn).toBe(launchTurn + 1);

    const trust = state.factions.cn_lab.resources.trust;
    const key = ['cn_lab', 'us_lab_a'].sort().join(':');
    const rolls2 = [0.99, 0]; // fails, is detected
    resolveSabotage(state.factions.cn_lab, state.factions.us_lab_a, state, () => rolls2.shift()!);
    expect(state.campaign!.factions.us_lab_a.deployment!.launchTurn).toBe(launchTurn + 1);
    expect(state.tensions.get(key)).toBe(25);
    expect(state.factions.cn_lab.resources.trust).toBe(trust - 10);
  });
});

describe('AI launch policy', () => {
  const withBand = (id: string, assurance: number, perks: string[], global = 100) => {
    const state = createInitialState();
    state.globalSafety = global;
    makeGenerationComplete(state, id, assurance);
    for (const tech of perks) state.factions[id].unlockedTechs.add(tech);
    ensureCampaignState(state).factions[id].riskBias = 0;
    return state;
  };
  // Enough band-narrowing bets to reach the 0.03 half-width floor.
  const ALL_PERKS = ['safe_interp_1', 'safe_interp_2', 'safe_interp_3', 'cap_supervised_automation', 'cap_verified_build'];

  it('never reads the hidden point value', () => {
    const source = readFileSync(new URL('../src/ai/launchPolicy.ts', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(source).not.toMatch(/getLaunchRisk\b(?!Band)/);
    expect(source).not.toMatch(/\bpoint\b/);
  });

  it('OpenBrain compares the band midpoint to 12%, Nexus the midpoint to 22%, DeepCent the midpoint to 22%', () => {
    const ob = decideLaunch(withBand('us_lab_a', 100, ALL_PERKS), 'us_lab_a');
    expect(ob.tolerance).toBe(0.12);
    expect(ob.value).toBeCloseTo((ob.band!.low + ob.band!.high) / 2);
    expect(ob.launch).toBe(true);

    const nexus = decideLaunch(withBand('us_lab_b', 80, ALL_PERKS), 'us_lab_b');
    expect(nexus.tolerance).toBe(0.22);
    expect(nexus.value).toBeCloseTo((nexus.band!.low + nexus.band!.high) / 2);
    expect(nexus.launch).toBe(true); // point 0.14

    const deepcent = decideLaunch(withBand('cn_lab', 70, ALL_PERKS), 'cn_lab');
    expect(deepcent.tolerance).toBe(0.22);
    expect(deepcent.launch).toBe(false); // point 0.26 is over 22%
  });

  it('waits and does safety work when the band is above tolerance', () => {
    const state = withBand('us_lab_a', 70, ALL_PERKS);
    expect(decideLaunch(state, 'us_lab_a').launch).toBe(false);
    const choices = decideActionsHeuristic(state, 'us_lab_a', () => 0.5);
    expect(choices.some((c) => c.actionId === 'deploy_agi')).toBe(false);
    expect(choices[0].actionId).toBe('research_safety');
  });

  it('raises tolerance by 0.10 while a rival has an announced window', () => {
    const state = withBand('cn_lab', 66, ALL_PERKS); // point 0.02 + 24 * 0.012 = 0.308
    expect(decideLaunch(state, 'cn_lab').launch).toBe(false);
    openLaunchWindow(state, 'us_lab_b');
    const pressed = decideLaunch(state, 'cn_lab');
    expect(pressed.tolerance).toBeCloseTo(0.32);
    expect(pressed.launch).toBe(true);
  });

  it('does not launch without the AGI capability', () => {
    const state = createInitialState();
    expect(decideLaunch(state, 'us_lab_a').launch).toBe(false);
  });

  it('a scripted government seeks an injunction only against a risky launch it can see', () => {
    const state = createInitialState();
    state.globalSafety = 100;
    state.factions.us_gov.resources.influence = 80;
    makeGenerationComplete(state, 'us_lab_a', 60);
    openLaunchWindow(state, 'us_lab_a');
    expect(chooseWindowMove(state, 'us_gov')).toBeNull(); // no intel: no band to act on
    recordIntelligence(state, 'us_gov', 'us_lab_a', 'inspection');
    expect(chooseWindowMove(state, 'us_gov')).toMatchObject({ actionId: 'injunction', targetFactionId: 'us_lab_a' });
    state.factions.us_lab_a.safetyScore = 100;
    expect(chooseWindowMove(state, 'us_gov')).toBeNull();
  });

  it('a safety-focused lab shares safety work with a risky launcher; an aggressive lab sabotages', () => {
    const state = createInitialState();
    state.globalSafety = 100;
    makeGenerationComplete(state, 'us_lab_b', 50);
    openLaunchWindow(state, 'us_lab_b');
    recordIntelligence(state, 'us_lab_a', 'us_lab_b', 'inspection');
    expect(chooseWindowMove(state, 'us_lab_a')).toMatchObject({ actionId: 'share_safety', targetFactionId: 'us_lab_b' });
    expect(chooseWindowMove(state, 'cn_lab')).toMatchObject({ actionId: 'sabotage', targetFactionId: 'us_lab_b' });
  });
});
