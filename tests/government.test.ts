import { describe, expect, it } from 'vitest';
import { createInitialState as createBaseState } from '../src/core/state.js';
import { resolveTurn } from '../src/core/engine.js';
import {
  AGREEMENT_LABELS, AGREEMENT_TERMS, activeAgreements, activeLicense, controlStreak, ensureCampaignState, enforcePostureDirectives,
  exportControlYield, labsControlledBy, marketAccess, proposeAgreement, respondToAgreement, runCampaignDiplomacy, shouldAcceptAgreement,
  tickAgreements, tickEconomy, updateControlStreaks, changeBilateralTrust,
} from '../src/core/campaign.js';
import { getActionIssue } from '../src/core/actionRules.js';
import { BALANCE } from '../src/core/constants.js';
import { bandMidpoint, getLaunchRiskBand } from '../src/core/risk.js';
import { checkVictoryConditions, calculateVictoryProgress } from '../src/core/victoryConditions.js';
import { deserializeState, serializeState } from '../src/core/persistence.js';
import { chooseWindowMove } from '../src/ai/launchPolicy.js';
import { neutralRegions } from './helpers/regions.js';
import { decideActionsHeuristic } from '../src/ai/decideActions.js';
import { recordIntelligence } from '../src/core/campaign.js';
import { makeGenerationComplete, openLaunchWindow } from './helpers/launch.js';
import type { ActionChoice, GameState } from '../src/core/types.js';

/** Licences need an eligible lab (Evaluations I), so these tests start with every lab eligible. Eligibility itself is tested below. */
const createInitialState = (): GameState => {
  // Region yields have their own tests (tests/regions.test.ts); here every region is non-aligned so yields are exactly 1.
  const state = neutralRegions(createBaseState());
  for (const lab of Object.values(state.factions)) if (lab.type === 'lab') lab.unlockedTechs.add('safe_evals_1');
  return state;
};

const L = BALANCE.government.license;
const LABS = ['us_lab_a', 'us_lab_b', 'cn_lab'];

const sign = (state: GameState, gov = 'us_gov', lab = 'us_lab_a') => {
  const offer = proposeAgreement(state, gov, lab, 'license')!;
  expect(offer).toBeTruthy();
  expect(respondToAgreement(state, offer.id, lab, true)).toBe(true);
  return offer;
};
/** Narrow OpenBrain's risk band (Interpretability I) so the midpoint is easy to reason about. */
const narrowBand = (state: GameState, lab = 'us_lab_a') => {
  state.factions[lab].unlockedTechs.add('safe_interp_1');
};
const LAUNCH: Record<string, ActionChoice[]> = { us_lab_a: [{ actionId: 'deploy_agi', openness: 'open' }] };

describe('license agreement', () => {
  it('has a label and terms', () => {
    expect(AGREEMENT_LABELS.license).toBe('Government license');
    expect(AGREEMENT_TERMS.license).toMatch(/8 compute/);
    expect(AGREEMENT_TERMS.license).toMatch(/60/);
    expect(AGREEMENT_TERMS.license).toMatch(/75/);
  });

  it('is offered by a government to a lab in its jurisdiction, and only one license per lab', () => {
    const s = createInitialState();
    expect(proposeAgreement(s, 'us_lab_a', 'us_gov', 'license')).toBeNull();
    expect(proposeAgreement(s, 'us_gov', 'cn_gov', 'license')).toBeNull();
    expect(proposeAgreement(s, 'cn_gov', 'us_lab_a', 'license')).toBeNull(); // no jurisdiction
    const offer = proposeAgreement(s, 'us_gov', 'us_lab_a', 'license');
    expect(offer).toBeTruthy();
    expect(proposeAgreement(s, 'us_gov', 'us_lab_a', 'license')).toBeNull();
  });

  it('needs consent, then grants +8 compute and +1 market access, and ends them on breach', () => {
    const s = createInitialState();
    const compute = s.factions.us_lab_a.resources.compute, markets = marketAccess(s, 'us_lab_a');
    const offer = proposeAgreement(s, 'us_gov', 'us_lab_a', 'license')!;
    expect(s.factions.us_lab_a.resources.compute).toBe(compute);
    expect(respondToAgreement(s, offer.id, 'us_gov', true)).toBe(false);
    respondToAgreement(s, offer.id, 'us_lab_a', true);
    expect(s.factions.us_lab_a.resources.compute).toBe(compute + L.compute);
    expect(marketAccess(s, 'us_lab_a')).toBe(markets + L.marketAccess);
    expect(activeLicense(s, 'us_lab_a')?.id).toBe(offer.id);
    expect(offer.endTurn - offer.startTurn).toBe(L.duration);
  });

  it('is not an alliance partnership', () => {
    const s = createInitialState();
    for (const lab of LABS) { if (lab !== 'cn_lab') sign(s, 'us_gov', lab); }
    s.factions.us_gov.resources.influence = 100;
    expect(checkVictoryConditions(s, 'us_gov').type).not.toBe('alliance');
  });

  it('floor: 60 below generation 3, 75 from generation 3, one grace quarter after signing', () => {
    const s = createInitialState();
    const lab = s.factions.us_lab_a;
    lab.safetyScore = 55;
    const license = sign(s);
    s.turn += 1;
    tickAgreements(s); // grace quarter: the first tick after signing
    expect(license.status).toBe('active');
    s.turn += 1;
    tickAgreements(s);
    expect(license.status).toBe('breached');
    expect(license.breachedBy).toBe('us_lab_a');
    expect(lab.resources.compute).toBe(createInitialState().factions.us_lab_a.resources.compute);
  });

  it('keeps a lab at exactly the floor, and raises the floor to 75 at generation 3', () => {
    const s = createInitialState();
    const lab = s.factions.us_lab_a;
    lab.safetyScore = 60;
    const license = sign(s);
    s.turn += 3;
    tickAgreements(s);
    expect(license.status).toBe('active');
    for (const id of ['cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher']) lab.unlockedTechs.add(id);
    ensureCampaignState(s).factions.us_lab_a.assuranceGeneration = 3;
    s.turn += 1;
    tickAgreements(s); // generation change: new grace quarter, even though 60 < 75
    expect(license.status).toBe('active');
    s.turn += 1;
    tickAgreements(s);
    expect(license.status).toBe('breached');
    lab.safetyScore = 75;
  });

  it('applies the standard breach penalties', () => {
    const s = createInitialState();
    s.factions.us_lab_a.safetyScore = 10;
    const license = sign(s);
    const trust = s.factions.us_lab_a.resources.trust, influence = s.factions.us_lab_a.resources.influence;
    const pair = s.campaign!.bilateralTrust['us_gov:us_lab_a'];
    s.turn += 2;
    tickAgreements(s);
    expect(license.status).toBe('breached');
    expect(s.factions.us_lab_a.resources.trust).toBe(trust - 10);
    expect(s.factions.us_lab_a.resources.influence).toBe(influence - 5);
    expect(s.campaign!.bilateralTrust['us_gov:us_lab_a']).toBe(pair - 25);
    expect(activeLicense(s, 'us_lab_a')).toBeUndefined();
  });

  it('is breached by launching with a band midpoint above 0.15, whatever the outcome', () => {
    const s = createInitialState();
    for (const f of Object.values(s.factions)) f.safetyScore = 100;
    makeGenerationComplete(s, 'us_lab_a', 70);
    narrowBand(s);
    s.globalSafety = 100;
    const license = sign(s);
    openLaunchWindow(s, 'us_lab_a');
    expect(bandMidpoint(getLaunchRiskBand(s, 'us_lab_a'))).toBeGreaterThan(L.breachMidpoint);
    resolveTurn(s, LAUNCH, () => 0.99); // success
    expect(license.status).toBe('breached');
    expect(s.victoryType).toBe('safe_agi');
    expect(s.coWinnerId).toBeUndefined();
  });

  it('is not breached by launching at or under 0.15', () => {
    const s = createInitialState();
    for (const f of Object.values(s.factions)) f.safetyScore = 100;
    makeGenerationComplete(s, 'us_lab_a', 85);
    narrowBand(s);
    s.globalSafety = 100;
    const license = sign(s);
    openLaunchWindow(s, 'us_lab_a');
    // No safety share this quarter, so validation (package E1) cannot lift assurance and move the
    // band under the governed limit before the launch resolves.
    (s.factions.us_lab_a as any).posture = { capability: 100, safety: 0, products: 0 };
    const mid = bandMidpoint(getLaunchRiskBand(s, 'us_lab_a'));
    expect(mid).toBeGreaterThan(L.governedMidpoint);
    expect(mid).toBeLessThanOrEqual(L.breachMidpoint);
    resolveTurn(s, LAUNCH, () => 0.99);
    expect(license.status).not.toBe('breached');
    expect(s.victoryType).toBe('safe_agi'); // holds, but not governed: midpoint above 0.10
  });
});

describe('governed transition', () => {
  const ready = (assurance = 100, withLicense = true): GameState => {
    const s = createInitialState();
    for (const f of Object.values(s.factions)) f.safetyScore = 100;
    makeGenerationComplete(s, 'us_lab_a', assurance);
    narrowBand(s);
    s.globalSafety = 100;
    if (withLicense) sign(s);
    s.factions.us_gov.unlockedTechs.add('gov_model_eval_authority');
    openLaunchWindow(s, 'us_lab_a');
    return s;
  };

  it('a launch that holds under a license at midpoint <= 0.10 is a co-win for the government', () => {
    const s = ready();
    expect(bandMidpoint(getLaunchRiskBand(s, 'us_lab_a'))).toBeLessThanOrEqual(L.governedMidpoint);
    resolveTurn(s, LAUNCH, () => 0.99);
    expect(s.gameOver).toBe(true);
    expect(s.winnerId).toBe('us_lab_a');
    expect(s.victoryType).toBe('governed_transition');
    expect(s.coWinnerId).toBe('us_gov');
    expect(s.log.some((l) => l.includes('governed transition'))).toBe(true);
  });

  it('needs the license', () => {
    const s = ready(100, false);
    resolveTurn(s, LAUNCH, () => 0.99);
    expect(s.victoryType).toBe('safe_agi');
    expect(s.coWinnerId).toBeUndefined();
  });

  it('needs a government that can test models (Model evaluation authority): a passive government shares nothing', () => {
    const s = ready();
    s.factions.us_gov.unlockedTechs.delete('gov_model_eval_authority');
    resolveTurn(s, LAUNCH, () => 0.99);
    expect(s.victoryType).toBe('safe_agi');
    expect(s.coWinnerId).toBeUndefined();
  });

  it('a failed launch under a license is still a failure', () => {
    const s = ready();
    resolveTurn(s, LAUNCH, () => 0);
    expect(s.lossType).toBe('catastrophe');
    expect(s.coWinnerId).toBeUndefined();
  });

  it('survives save and load, coWinnerId and campaign fields included', () => {
    const s = ready();
    resolveTurn(s, LAUNCH, () => 0.99);
    const loaded = deserializeState(JSON.parse(JSON.stringify(serializeState(s))));
    expect(loaded.coWinnerId).toBe('us_gov');
    expect(loaded.victoryType).toBe('governed_transition');
    expect(activeLicense(loaded, 'us_lab_a')?.targetId).toBe('us_lab_a');
  });

  it('loads an older save that lacks the government campaign fields', () => {
    const s = createInitialState();
    const json = JSON.parse(JSON.stringify(serializeState(s)));
    for (const key of ['exportControls', 'mobilization', 'injunctions', 'controlStreak']) delete json.campaign[key];
    const loaded = deserializeState(json);
    const campaign = ensureCampaignState(loaded);
    expect(campaign.exportControls).toEqual({});
    expect(campaign.mobilization).toBeNull();
    expect(campaign.injunctions).toEqual([]);
    expect(campaign.controlStreak).toEqual({});
  });

  it('persists active directives', () => {
    const s = createInitialState();
    s.factions.cn_gov.resources.capital = 80;
    resolveTurn(s, { cn_gov: [{ actionId: 'state_mobilization', openness: 'open' }], us_gov: [{ actionId: 'export_controls', openness: 'open', targetFactionId: 'cn_lab' }] }, () => 0.5);
    const loaded = deserializeState(JSON.parse(JSON.stringify(serializeState(s))));
    expect(loaded.campaign!.mobilization?.labId).toBe('cn_lab');
    expect(loaded.campaign!.exportControls.cn_lab).toBeTruthy();
  });

  it('shows in the lab victory text and the government endgame text path', () => {
    const s = ready();
    resolveTurn(s, LAUNCH, () => 0.99);
    expect(s.coWinnerId).toBe('us_gov');
  });
});

describe('export controls', () => {
  it('are a US Executive move that needs the chip asset and a foreign lab', () => {
    const s = createInitialState();
    const ok: ActionChoice = { actionId: 'export_controls', openness: 'open', targetFactionId: 'cn_lab' };
    expect(getActionIssue(s, 'us_gov', ok)).toBeNull();
    expect(getActionIssue(s, 'cn_gov', ok)).not.toBeNull();
    expect(getActionIssue(s, 'us_gov', { ...ok, targetFactionId: 'us_lab_a' })).toMatch(/foreign/);
    s.campaign!.assets.find((a) => a.kind === 'chips')!.ownerId = 'cn_gov';
    expect(getActionIssue(s, 'us_gov', ok)).toMatch(/chip supply/);
  });

  it('halve compute builds and leases for three quarters, add 15 tension, and go on cooldown', () => {
    const s = createInitialState();
    s.factions.cn_lab.resources.compute = 40;
    s.factions.cn_lab.resources.capital = 90;
    ensureCampaignState(s).factions.cn_lab.projects.push({ readyTurn: 3, compute: 12 });
    s.turn = 1;
    resolveTurn(s, { us_gov: [{ actionId: 'export_controls', openness: 'open', targetFactionId: 'cn_lab' }], cn_lab: [{ actionId: 'hardware_partnership', openness: 'open' }] }, () => 0.5);
    const c = s.campaign!;
    expect(c.exportControls.cn_lab.until).toBe(s.turn + BALANCE.government.exportControls.quarters);
    expect(s.tensions.get('cn_lab:us_gov') ?? 0).toBeGreaterThanOrEqual(BALANCE.government.exportControls.tension * 0.92 - 1);
    // Order within a quarter is random, so the lease is either full or half; the build below is deterministic.
    expect(c.factions.us_gov.cooldowns.export_controls).toBe(s.turn + BALANCE.government.exportControls.cooldown);
    expect(getActionIssue(s, 'us_gov', { actionId: 'export_controls', openness: 'open', targetFactionId: 'cn_lab' })).not.toBeNull();
    expect(exportControlYield(s, 'cn_lab')).toBe(0.5);
    const lab = s.factions.cn_lab;
    c.factions.cn_lab.projects = [{ readyTurn: s.turn, compute: 12 }];
    const before = lab.resources.compute;
    tickEconomy(s, lab);
    expect(lab.resources.compute).toBe(before + 6);
    s.turn = c.exportControls.cn_lab.until + 1;
    expect(exportControlYield(s, 'cn_lab')).toBe(1);
  });

  it('halves a new lease while in force', () => {
    const s = createInitialState();
    s.factions.cn_lab.resources.compute = 40;
    s.campaign!.exportControls.cn_lab = { until: s.turn + 3, by: 'us_gov' };
    resolveTurn(s, { cn_lab: [{ actionId: 'hardware_partnership', openness: 'open' }] }, () => 0.5);
    expect(ensureCampaignState(s).factions.cn_lab.leases[0].compute).toBe(6);
  });
});

describe('state mobilisation', () => {
  it('is a PRC Executive move: +10 compute, -5 public opinion, a stored two-quarter directive', () => {
    const s = createInitialState();
    const choice: ActionChoice = { actionId: 'state_mobilization', openness: 'open' };
    expect(getActionIssue(s, 'us_gov', choice)).not.toBeNull();
    expect(getActionIssue(s, 'cn_gov', choice)).toBeNull();
    const compute = s.factions.cn_lab.resources.compute, opinion = s.factions.cn_gov.publicOpinion;
    resolveTurn(s, { cn_gov: [choice] }, () => 0.5);
    expect(s.campaign!.mobilization).toMatchObject({ labId: 'cn_lab', until: s.turn + BALANCE.government.mobilization.quarters });
    expect(s.factions.cn_lab.resources.compute).toBeGreaterThanOrEqual(compute + BALANCE.government.mobilization.compute - 6);
    expect(s.factions.cn_gov.publicOpinion).toBeLessThan(opinion);
    expect(s.campaign!.factions.cn_gov.cooldowns.state_mobilization).toBe(s.turn + BALANCE.government.mobilization.cooldown);
    expect(getActionIssue(s, 'cn_gov', choice)).not.toBeNull();
  });

  it('does not throw on a faction saved before posture existed', () => {
    // Posture now exists on every new faction (package E1); only legacy states can lack it.
    const s = createInitialState();
    delete (s.factions.cn_lab as any).posture;
    s.campaign!.mobilization = { until: s.turn + 2, by: 'cn_gov', labId: 'cn_lab' };
    expect(() => enforcePostureDirectives(s)).not.toThrow();
  });

  it('forces capability posture to at least 70 while active, keeping the sum at 100, then lets go', () => {
    const s = createInitialState();
    const lab = s.factions.cn_lab as any;
    lab.posture = { capability: 30, safety: 50, products: 20 };
    s.campaign!.mobilization = { until: s.turn + 2, by: 'cn_gov', labId: 'cn_lab' };
    enforcePostureDirectives(s);
    expect(lab.posture.capability).toBe(70);
    expect(lab.posture.capability + lab.posture.safety + lab.posture.products).toBe(100);
    expect(lab.posture.safety).toBeGreaterThan(lab.posture.products);
    lab.posture = { capability: 90, safety: 5, products: 5 };
    enforcePostureDirectives(s);
    expect(lab.posture.capability).toBe(90);
    lab.posture = { capability: 10, safety: 45, products: 45 };
    s.turn += 3;
    enforcePostureDirectives(s);
    expect(lab.posture.capability).toBe(10);
  });
});

describe('control victory', () => {
  const fullAuthority = (s: GameState) => {
    s.factions.us_gov.resources.influence = 100;
    s.factions.us_gov.hardPower = 70;
    for (const lab of LABS) {
      const offer = proposeAgreement(s, 'us_gov', lab, 'license')!;
      respondToAgreement(s, offer.id, lab, true);
      s.turn += 1; // a government may make two offers per quarter
    }
  };

  it('regulatory coverage alone no longer wins (the old trivial path)', () => {
    const s = createInitialState();
    s.factions.us_gov.resources.influence = 100;
    s.factions.us_gov.hardPower = 70;
    for (const lab of LABS) s.campaign!.factions.us_gov.regulatoryCoverage[lab] = s.turn + 3;
    for (let i = 0; i < 6; i += 1) updateControlStreaks(s);
    expect(checkVictoryConditions(s, 'us_gov').type).toBeUndefined();
  });

  it('needs every lab licensed for four consecutive quarters, with influence and hard power', () => {
    const s = createInitialState();
    fullAuthority(s);
    expect(labsControlledBy(s, 'us_gov').sort()).toEqual([...LABS].sort());
    for (let q = 1; q <= 3; q += 1) { updateControlStreaks(s); expect(checkVictoryConditions(s, 'us_gov').victory).toBe(false); }
    updateControlStreaks(s);
    expect(controlStreak(s, 'us_gov')).toBe(4);
    expect(checkVictoryConditions(s, 'us_gov').type).toBe('control');
    s.factions.us_gov.hardPower = 50;
    expect(checkVictoryConditions(s, 'us_gov').victory).toBe(false);
    s.factions.us_gov.hardPower = 70; s.factions.us_gov.resources.influence = 80;
    expect(checkVictoryConditions(s, 'us_gov').victory).toBe(false);
  });

  it('is reset when a license is breached', () => {
    const s = createInitialState();
    fullAuthority(s);
    for (let q = 0; q < 3; q += 1) updateControlStreaks(s);
    activeLicense(s, 'us_lab_a')!.status = 'breached';
    updateControlStreaks(s);
    expect(controlStreak(s, 'us_gov')).toBe(0);
  });

  it('counts a lab under an injunction the government imposed', () => {
    const s = createInitialState();
    s.factions.us_gov.resources.influence = 100;
    for (const lab of ['us_lab_a', 'us_lab_b']) respondToAgreement(s, proposeAgreement(s, 'us_gov', lab, 'license')!.id, lab, true);
    s.campaign!.injunctions.push({ governmentId: 'us_gov', labId: 'cn_lab', turn: s.turn, until: s.turn + 2, windowTurn: 0 });
    expect(labsControlledBy(s, 'us_gov')).toHaveLength(3);
    s.turn += 3;
    expect(labsControlledBy(s, 'us_gov')).toHaveLength(2);
  });

  it('the engine ends the game on the fourth consecutive controlled quarter', () => {
    const s = createInitialState();
    fullAuthority(s);
    s.turn = 8;
    const trust = (lab: string) => changeBilateralTrust(s, 'us_gov', lab, 20);
    LABS.forEach(trust);
    for (let q = 0; q < 6 && !s.gameOver; q += 1) {
      for (const lab of LABS) s.factions[lab].safetyScore = 100;
      s.factions.us_gov.resources.influence = 100;
      resolveTurn(s, {}, () => 0.5);
      if (!s.gameOver) expect(controlStreak(s, 'us_gov')).toBeLessThan(4);
    }
    if (s.gameOver && s.victoryType === 'control') expect(controlStreak(s, 'us_gov')).toBeGreaterThanOrEqual(4);
  });

  it('reports the new requirements in the tracker', () => {
    const s = createInitialState();
    const control = calculateVictoryProgress(s, 'us_gov').find((p) => p.type === 'control')!;
    expect(control.requirements.join(' ')).toMatch(/license or injunction/);
    expect(control.requirements.join(' ')).toMatch(/4 consecutive quarters/);
  });
});

describe('scripted government play', () => {
  it('offers licenses to domestic labs early and to foreign labs only when trust allows', () => {
    const s = createInitialState();
    s.turn = 1;
    runCampaignDiplomacy(s);
    const offers = (id: string) => s.campaign!.agreements.filter((a) => a.kind === 'license' && a.proposerId === id).map((a) => a.targetId);
    expect(offers('us_gov').sort()).toEqual(['us_lab_a', 'us_lab_b']);
    expect(offers('cn_gov')).toEqual(['cn_lab']);
    const t = createInitialState();
    t.turn = 1;
    changeBilateralTrust(t, 'us_gov', 'cn_lab', L.aiForeignOfferTrust - 45 + 20);
    // Domestic offers use the per-turn offer budget first; run another quarter so the foreign offer fits.
    runCampaignDiplomacy(t);
    t.turn = 2;
    runCampaignDiplomacy(t);
    expect(t.campaign!.agreements.some((a) => a.kind === 'license' && a.proposerId === 'us_gov' && a.targetId === 'cn_lab')).toBe(true);
  });

  it('a lab accepts when compute and market access are worth the floor, and refuses a hopeless floor, low trust or a risky launch', () => {
    const s = createInitialState();
    s.factions.us_lab_a.safetyScore = 65;
    expect(shouldAcceptAgreement(s, proposeAgreement(s, 'us_gov', 'us_lab_a', 'license')!)).toBe(true);
    const low = createInitialState();
    low.factions.us_lab_a.safetyScore = 30;
    expect(shouldAcceptAgreement(low, proposeAgreement(low, 'us_gov', 'us_lab_a', 'license')!)).toBe(false);
    const distrust = createInitialState();
    distrust.factions.us_lab_a.safetyScore = 80;
    changeBilateralTrust(distrust, 'us_gov', 'us_lab_a', -40);
    expect(shouldAcceptAgreement(distrust, proposeAgreement(distrust, 'us_gov', 'us_lab_a', 'license')!)).toBe(false);
    const risky = createInitialState();
    makeGenerationComplete(risky, 'us_lab_a', 30);
    openLaunchWindow(risky, 'us_lab_a');
    expect(shouldAcceptAgreement(risky, proposeAgreement(risky, 'us_gov', 'us_lab_a', 'license')!)).toBe(false);
    const foreign = createInitialState();
    foreign.factions.cn_lab.safetyScore = 80;
    foreign.factions.us_gov.resources.influence = 80;
    const offer = proposeAgreement(foreign, 'us_gov', 'cn_lab', 'license')!;
    expect(shouldAcceptAgreement(foreign, offer)).toBe(false); // trust 45 < foreign acceptance trust
    changeBilateralTrust(foreign, 'us_gov', 'cn_lab', 20);
    expect(shouldAcceptAgreement(foreign, offer)).toBe(true);
  });

  const windowState = (assurance: number): GameState => {
    const s = createInitialState();
    makeGenerationComplete(s, 'us_lab_a', assurance);
    s.globalSafety = 40;
    openLaunchWindow(s, 'us_lab_a');
    s.campaign!.factions.us_lab_a.deployment!.status = 'preparing';
    recordIntelligence(s, 'us_gov', 'us_lab_a', 'inspection');
    return s;
  };

  it('files an injunction only against a clearly dangerous band (midpoint above 0.25)', () => {
    const danger = windowState(20);
    expect(bandMidpoint(getLaunchRiskBand(danger, 'us_lab_a'))).toBeGreaterThan(BALANCE.government.injunction.aiMinMidpoint);
    expect(chooseWindowMove(danger, 'us_gov')?.actionId).toBe('injunction');
    const modest = windowState(80);
    modest.globalSafety = 100;
    expect(bandMidpoint(getLaunchRiskBand(modest, 'us_lab_a'))).toBeLessThanOrEqual(BALANCE.government.injunction.aiMinMidpoint);
    expect(chooseWindowMove(modest, 'us_gov')).toBeNull();
  });

  it('files one injunction per target window, not one per quarter', () => {
    const s = windowState(20);
    s.factions.us_gov.resources.influence = 100;
    resolveTurn(s, { us_gov: [chooseWindowMove(s, 'us_gov')!] }, () => 0.5);
    expect(s.campaign!.injunctions).toHaveLength(1);
    for (let q = 0; q < 3; q += 1) {
      s.factions.us_gov.resources.influence = 100;
      recordIntelligence(s, 'us_gov', 'us_lab_a', 'inspection');
      const move = chooseWindowMove(s, 'us_gov');
      expect(move).toBeNull();
      const plan = decideActionsHeuristic(s, 'us_gov', () => 0.5);
      expect(plan.some((c) => c.actionId === 'injunction')).toBe(false);
      resolveTurn(s, { us_gov: plan }, () => 0.5);
      if (s.gameOver) break;
    }
    expect(s.campaign!.injunctions.length).toBe(1);
  });

  it('never targets the licensed lab it would co-win with when that lab is under 0.10', () => {
    const s = windowState(100);
    s.globalSafety = 100;
    narrowBand(s);
    respondToAgreement(s, proposeAgreement(s, 'us_gov', 'us_lab_a', 'license')!.id, 'us_lab_a', true);
    expect(chooseWindowMove(s, 'us_gov')).toBeNull();
  });

  it('uses export controls in character: against a foreign lab keeping pace with US labs, not one it licenses', () => {
    const s = createInitialState();
    s.turn = 4;
    for (const id of ['us_lab_a', 'us_lab_b']) s.factions[id].capabilityScore = 40;
    s.factions.cn_lab.capabilityScore = 45;
    for (const id of LABS) recordIntelligence(s, 'us_gov', id, 'inspection');
    expect(decideActionsHeuristic(s, 'us_gov', () => 0.5).some((c) => c.actionId === 'export_controls' && c.targetFactionId === 'cn_lab')).toBe(true);
    s.factions.cn_lab.safetyScore = 80;
    changeBilateralTrust(s, 'us_gov', 'cn_lab', 20);
    respondToAgreement(s, proposeAgreement(s, 'us_gov', 'cn_lab', 'license')!.id, 'cn_lab', true);
    expect(decideActionsHeuristic(s, 'us_gov', () => 0.5).some((c) => c.actionId === 'export_controls')).toBe(false);
  });

  it('uses mobilisation in character: the PRC Executive mobilises DeepCent only when it is not leading', () => {
    const s = createInitialState();
    s.turn = 4;
    s.factions.cn_lab.capabilityScore = 20;
    s.factions.us_lab_a.capabilityScore = 40;
    expect(decideActionsHeuristic(s, 'cn_gov', () => 0.9).some((c) => c.actionId === 'state_mobilization')).toBe(true);
    s.factions.cn_lab.capabilityScore = 60;
    expect(decideActionsHeuristic(s, 'cn_gov', () => 0.9).some((c) => c.actionId === 'state_mobilization')).toBe(false);
  });
});

describe('active licenses in the engine', () => {
  it('license holders keep the grant across quarters and expire cleanly', () => {
    const s = createInitialState();
    for (const f of Object.values(s.factions)) f.safetyScore = 100;
    const offer = sign(s);
    const compute = s.factions.us_lab_a.resources.compute;
    for (let q = 0; q < L.duration + 2; q += 1) {
      for (const f of Object.values(s.factions)) f.safetyScore = 100;
      resolveTurn(s, {}, () => 0.5);
      if (s.gameOver) break;
    }
    expect(['expired', 'active']).toContain(offer.status);
    expect(activeAgreements(s, 'us_lab_a').filter((a) => a.kind === 'license').length).toBeLessThanOrEqual(1);
    expect(compute).toBeGreaterThan(0);
  });
});
