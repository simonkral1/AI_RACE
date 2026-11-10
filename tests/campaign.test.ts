import { describe, expect, it } from 'vitest';
import { createInitialState as createBaseState } from '../src/core/state.js';
import { neutralRegions } from './helpers/regions.js';
// Region yields have their own tests (tests/regions.test.ts); here every region is non-aligned so yields are exactly 1.
const createInitialState = () => neutralRegions(createBaseState());
import { resolveTurn } from '../src/core/engine.js';
import { ensureCampaignState, proposeAgreement, respondToAgreement, checkAgreementAction, tickAgreements, tickEconomy, updateSafetyPressure, announceDeployment, recordIntelligence } from '../src/core/campaign.js';
import { getObservedFaction, getVisibleLog } from '../src/core/intelligence.js';
import { getActionIssue, validateActionPlan } from '../src/core/actionRules.js';
import { computeGlobalSafety, computeResearchGain } from '../src/core/stats.js';
import { serializeState, deserializeState } from '../src/core/persistence.js';
import { selectCampaignEvent, resolveCampaignEvent } from '../src/core/campaignEvents.js';
import { mulberry32 } from '../src/core/utils.js';
import { setResearchPool } from '../src/core/research.js';
import { setResearchTarget } from '../src/core/tech.js';
import { makeGenerationComplete } from './helpers/launch.js';

describe('campaign commitments', () => {
  it('requires consent before granting compute and revokes it after a verified breach', () => {
    const s = createInitialState(), before = s.factions.us_lab_a.resources.compute;
    const offer = proposeAgreement(s, 'us_gov', 'us_lab_a', 'compute_access')!;
    expect(s.factions.us_lab_a.resources.compute).toBe(before);
    expect(respondToAgreement(s, offer.id, 'cn_gov', true)).toBe(false);
    expect(respondToAgreement(s, offer.id, 'us_lab_a', true)).toBe(true);
    expect(s.factions.us_lab_a.resources.compute).toBe(before + 10);
    checkAgreementAction(s, 'us_lab_a', { actionId: 'research_capabilities', openness: 'secret' });
    expect(offer.status).toBe('breached');
    expect(s.factions.us_lab_a.resources.compute).toBe(before);
    expect(s.campaign!.bilateralTrust['us_gov:us_lab_a']).toBeLessThan(60);
  });

  it('expires agreements once and ends their resource grant', () => {
    const s = createInitialState(), before = s.factions.us_lab_a.resources.compute;
    const offer = proposeAgreement(s, 'us_gov', 'us_lab_a', 'compute_access')!;
    respondToAgreement(s, offer.id, 'us_lab_a', true);
    s.turn = offer.endTurn + 1;
    tickAgreements(s); tickAgreements(s);
    expect(offer.status).toBe('expired');
    expect(s.alliances.get('us_lab_a')).not.toContain('us_gov');
    expect(s.treaties).not.toContain(offer.id);
    expect(s.factions.us_lab_a.resources.compute).toBe(before);
  });

  it('does not grant benefits for an unaffordable action', () => {
    const s = createInitialState();
    s.factions.us_lab_a.resources.capital = 0;
    resolveTurn(s, { us_lab_a: [{ actionId: 'build_compute', openness: 'open' }] }, () => 0.9, 'us_lab_a');
    expect(s.campaign!.factions.us_lab_a.projects).toHaveLength(0);
    expect(s.actionResults?.[0].executed).toBe(false);
  });

  it('reserves the whole plan budget and prevents duplicate unique launches', () => {
    const s = createInitialState();
    s.factions.us_lab_a.resources.capital = 15;
    expect(validateActionPlan(s, 'us_lab_a', [
      { actionId: 'build_compute', openness: 'open' },
      { actionId: 'hire_talent', openness: 'open' },
    ])).toContain('Action 2');
    expect(validateActionPlan(s, 'us_lab_a', [
      { actionId: 'deploy_products', openness: 'open' },
      { actionId: 'deploy_products', openness: 'open' },
    ])).toContain('Action 2');
  });

  it('finishes owned construction after two quarters and withdraws expired leases', () => {
    const s = createInitialState(), f = s.factions.us_lab_a, c = ensureCampaignState(s).factions.us_lab_a;
    c.projects.push({ readyTurn: 3, compute: 12 });
    const before = f.resources.compute;
    s.turn = 2; tickEconomy(s, f);
    expect(f.resources.compute).toBe(before);
    s.turn = 3; tickEconomy(s, f);
    expect(f.resources.compute).toBe(before + 12);
    c.leases.push({ endTurn: 4, compute: 10, upkeep: 3 }); f.resources.compute += 10;
    s.turn = 5; tickEconomy(s, f);
    expect(f.resources.compute).toBe(before + 12);
    expect(c.leases).toHaveLength(0);
  });

  it('products generate recurring net income and increase operating risk', () => {
    const a = createInitialState(), b = createInitialState();
    ensureCampaignState(b).factions.us_lab_a.products = 2;
    tickEconomy(a, a.factions.us_lab_a); tickEconomy(b, b.factions.us_lab_a);
    expect(b.campaign!.factions.us_lab_a.netIncome).toBeGreaterThan(a.campaign!.factions.us_lab_a.netIncome);
    a.factions.us_lab_a.capabilityScore = b.factions.us_lab_a.capabilityScore = 60;
    updateSafetyPressure(a, a.factions.us_lab_a); updateSafetyPressure(b, b.factions.us_lab_a);
    expect(b.campaign!.factions.us_lab_a.safety.debt).toBeGreaterThan(a.campaign!.factions.us_lab_a.safety.debt);
  });

  it('warns before a safety incident and can recover through improved controls', () => {
    const s = createInitialState(), f = s.factions.us_lab_a;
    f.capabilityScore = 90; f.safetyScore = 10;
    updateSafetyPressure(s, f);
    expect(s.campaign!.factions.us_lab_a.safety.stage).toBe('warning');
    s.turn = 1; updateSafetyPressure(s, f);
    expect(s.campaign!.factions.us_lab_a.safety.stage).toBe('warning');
    s.turn = 2; updateSafetyPressure(s, f);
    expect(s.campaign!.factions.us_lab_a.safety.stage).toBe('incident');
    f.safetyScore = 100; s.turn = 3; updateSafetyPressure(s, f);
    expect(s.campaign!.factions.us_lab_a.safety.stage).toBe('stable');
  });

  it('opens a deployment window before permitting a launch', () => {
    const s = createInitialState(); s.factions.us_lab_a.canDeployAgi = true;
    expect(announceDeployment(s, 'us_lab_a')).toBe(false);
    s.turn = 1; expect(announceDeployment(s, 'us_lab_a')).toBe(false);
    s.turn = 2; expect(announceDeployment(s, 'us_lab_a')).toBe(true);
  });

  it('intelligence is dated, expires, and never exposes unverified safety', () => {
    const s = createInitialState();
    expect(getObservedFaction(s, 'us_lab_a', 'cn_lab').safety).toBe('Unverified');
    recordIntelligence(s, 'us_lab_a', 'cn_lab', 'publication');
    expect(getObservedFaction(s, 'us_lab_a', 'cn_lab').safety).toBe('Unverified');
    recordIntelligence(s, 'us_lab_a', 'cn_lab', 'espionage');
    expect(getObservedFaction(s, 'us_lab_a', 'cn_lab').safety).toBe('15');
    s.factions.cn_lab.safetyScore = 99;
    recordIntelligence(s, 'us_lab_a', 'cn_lab', 'publication');
    expect(getObservedFaction(s, 'us_lab_a', 'cn_lab').safety).toBe('15');
    s.turn = 4;
    expect(getObservedFaction(s, 'us_lab_a', 'cn_lab').safety).toBe('Unverified');
  });

  it('preserves commitments, victory countdowns and pending events through save/load', () => {
    const s = createInitialState();
    s.factions.us_lab_a.unlockedTechs.add('cap_foundation_model');
    setResearchTarget(s.factions.us_lab_a, 'ops_efficient_inference');
    setResearchTarget(s.factions.us_lab_a, 'safe_interp_1');
    s.victoryWatch = { factionId: 'us_gov', type: 'alliance', turns: 1 };
    proposeAgreement(s, 'us_gov', 'us_lab_a', 'compute_access');
    const event = selectCampaignEvent(s, 'us_lab_a', () => 0)!;
    const loaded = deserializeState(serializeState(s));
    expect(loaded.campaign).toEqual(s.campaign);
    expect(loaded.victoryWatch).toEqual(s.victoryWatch);
    expect(loaded.factions.us_lab_a.researchTargets).toEqual({ capability: 'ops_efficient_inference', safety: 'safe_interp_1' });
    expect(loaded.factions.us_lab_a.researchTarget).toBe('ops_efficient_inference');
    expect(loaded.factions.us_lab_a.researchProjects).toEqual(s.factions.us_lab_a.researchProjects);
    expect(selectCampaignEvent(loaded, 'us_lab_a', () => 0.99)?.id).toBe(event.id);
    resolveCampaignEvent(loaded, event, event.choices[0], 'us_lab_a');
    expect(loaded.eventState?.pending?.us_lab_a).toBeUndefined();
    expect(loaded.globalSafety).toBe(computeGlobalSafety(loaded));
  });

  it('keeps signed research penalties negative despite strong infrastructure', () => {
    const s = createInitialState();
    expect(computeResearchGain(s.factions.us_lab_a, 'capabilities', -5)).toBe(-5);
  });

  it('security investment changes observed espionage success across fixed seeds', () => {
    const successes = [0, 0];
    for (let defense = 0; defense < 2; defense++) for (let seed = 1; seed <= 120; seed++) {
      const s = createInitialState();
      const target = s.factions.cn_lab;
      target.opsec = defense ? 100 : 0; target.securityLevel = defense ? 5 : 1; target.resources.cybersecurity = defense ? 100 : 0;
      resolveTurn(s, { us_lab_a: [{ actionId: 'espionage', openness: 'open', targetFactionId: 'cn_lab' }] }, mulberry32(seed), 'us_lab_a');
      successes[defense] += s.log.some(l => l.includes('obtained verified intelligence')) ? 1 : 0;
    }
    expect(successes[0]).toBeGreaterThan(successes[1] + 10);
  });
  it('preserves private operation and research logs through save/load', () => {
    const s = createInitialState();
    resolveTurn(s, { us_lab_a: [{ actionId: 'espionage', openness: 'secret', targetFactionId: 'cn_lab' }] }, () => 0, 'us_lab_a');
    const loaded = deserializeState(serializeState(s));
    expect(getVisibleLog(loaded, 'us_lab_a').some(entry => entry.includes('obtained verified intelligence'))).toBe(true);
    expect(getVisibleLog(loaded, 'cn_lab').some(entry => entry.includes('obtained verified intelligence'))).toBe(false);
  });

  // Premise changed (research bets): nothing is chosen for a faction. A project completes at the end of the quarter
  // its pool covers the cost, and then the track waits for the next decision.
  it('completes a chosen project and then waits for the next choice', () => {
    const s = createInitialState(), f = s.factions.us_lab_a;
    setResearchTarget(f, 'cap_foundation_model');
    setResearchPool(f, 'capability', 200);
    resolveTurn(s, {}, mulberry32(42), f.id); // the training run starts (R4)
    resolveTurn(s, {}, mulberry32(44), f.id); // and completes one quarter later
    expect(f.unlockedTechs.has('cap_foundation_model')).toBe(true);
    expect(f.researchTargets.capability).toBeUndefined();
    const completed = f.unlockedTechs.size;
    resolveTurn(s, {}, mulberry32(43), f.id);
    expect(f.unlockedTechs.size).toBe(completed);
  });

  it('gives every simultaneous safe launcher initiative across different seeds', () => {
    const winners = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const s = createInitialState();
      const choices: Parameters<typeof resolveTurn>[1] = {};
      for (const f of Object.values(s.factions)) {
        f.safetyScore = 100;
        if (f.type !== 'lab') continue;
        makeGenerationComplete(s, f.id, 100);
        s.campaign!.factions[f.id].deployment = { announcedTurn: -1, launchTurn: 1, status: 'preparing' };
        choices[f.id] = [{ actionId: 'deploy_agi', openness: 'open' }];
      }
      resolveTurn(s, choices, mulberry32(seed));
      // A launch is a gamble: a seed where the first launcher fails catastrophically has no winner.
      expect(s.gameOver).toBe(true);
      if (s.winnerId) winners.add(s.winnerId);
    }
    expect(winners).toEqual(new Set(['us_lab_a', 'us_lab_b', 'cn_lab']));
  });

  it('Agents makes incidents likelier and Control makes them cheaper', () => {
    const build = (tech?: string) => {
      const s = createInitialState();
      if (tech) s.factions.us_lab_a.unlockedTechs.add(tech);
      const f = s.factions.us_lab_a;
      f.capabilityScore = 90; f.safetyScore = 10;
      return s;
    };
    // Incident chance: base 0.75, Agents x1.2 = 0.9. A roll of 0.8 is an incident only with Agents.
    for (const [tech, stage] of [[undefined, 'warning'], ['cap_agents', 'incident']] as const) {
      const s = build(tech);
      updateSafetyPressure(s, s.factions.us_lab_a, () => 0.8);
      s.turn = 2; updateSafetyPressure(s, s.factions.us_lab_a, () => 0.8);
      expect(s.campaign!.factions.us_lab_a.safety.stage, String(tech)).toBe(stage);
    }
    // Control cuts incident damage; Agents' deficit penalty is +8 on the deficit.
    const baseline = build(), controlled = build('safe_control_1');
    for (const s of [baseline, controlled]) { updateSafetyPressure(s, s.factions.us_lab_a); s.turn = 2; updateSafetyPressure(s, s.factions.us_lab_a); }
    expect(controlled.factions.us_lab_a.resources.capital).toBeGreaterThan(baseline.factions.us_lab_a.resources.capital);
    const withAgents = build('cap_agents'), without = build();
    updateSafetyPressure(withAgents, withAgents.factions.us_lab_a); updateSafetyPressure(without, without.factions.us_lab_a);
    expect(withAgents.campaign!.factions.us_lab_a.safety.debt).toBe(without.campaign!.factions.us_lab_a.safety.debt + 8);
  });

});
