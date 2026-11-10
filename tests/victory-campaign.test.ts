import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { activeAgreements, announceDeployment, checkAgreementAction, ensureCampaignState, proposeAgreement, respondToAgreement, tickAgreements, updateControlStreaks } from '../src/core/campaign.js';
import { checkGovernmentVictory } from '../src/core/engine.js';
import { GOVERNMENT_VICTORY, MAX_TURN } from '../src/core/constants.js';
import { checkVictoryConditions, checkLossConditions, VICTORY_THRESHOLDS, calculateVictoryProgress } from '../src/core/victoryConditions.js';

describe('campaign-backed victory requirements', () => {
  it('does not count potential allies without distinct active agreements', () => {
    const state = createInitialState();
    const government = state.factions.us_gov;
    government.resources.influence = VICTORY_THRESHOLDS.alliance.minInfluence;
    for (const faction of Object.values(state.factions)) {
      if (faction.id !== government.id) faction.resources.trust = 100;
    }

    const result = checkVictoryConditions(state, government.id);
    expect(result.type).not.toBe('alliance');
  });

  it('uses reachable capped influence thresholds for government victories', () => {
    const state = createInitialState();
    const government = state.factions.us_gov;
    government.resources.influence = 100;
    government.hardPower = 60;
    // Control now means consented authority: every lab licensed for four consecutive quarters (regulatory coverage no longer counts).
    for (const lab of Object.values(state.factions).filter((faction) => faction.type === 'lab')) {
      lab.unlockedTechs.add('safe_evals_1'); // only labs with Evaluations I can be licensed
      respondToAgreement(state, proposeAgreement(state, government.id, lab.id, 'license')!.id, lab.id, true);
      state.turn += 1;
    }
    for (let quarter = 0; quarter < VICTORY_THRESHOLDS.control.minQuarters; quarter += 1) updateControlStreaks(state);

    const result = checkVictoryConditions(state, government.id);
    expect(result.type).toBe('control');
  });

  it('has no deployment gap: a completed launch is a win unless the launch roll fails', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    lab.canDeployAgi = true;
    lab.safetyScore = 85;
    state.globalSafety = 75;
    ensureCampaignState(state).factions[lab.id].deployment = { announcedTurn: 0, launchTurn: 0, status: 'launched' };

    expect(checkVictoryConditions(state, lab.id, true).type).toBe('safe_agi');

    // Premise changed from the 85/75 cliff: low assurance no longer flips classification or declares
    // catastrophe here. The engine rolls resolveLaunch, so there is no band of inputs with no outcome.
    lab.safetyScore = 20;
    expect(checkVictoryConditions(state, lab.id, true).type).toBe('safe_agi');
    expect(checkLossConditions(state, lab.id, true).loss).toBe(false);
  });

  it('does not award reputation-only soft-power victory', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    lab.canDeployAgi = true;
    lab.capabilityScore = 80;
    lab.safetyScore = 75;
    lab.resources.trust = 100;
    ensureCampaignState(state).factions[lab.id].deployment = { announcedTurn: 0, launchTurn: 0, status: 'launched' };

    const progress = calculateVictoryProgress(state, lab.id).find((item) => item.type === 'public_trust')!;
    expect(progress.progress).toBeLessThan(100);
    expect(checkVictoryConditions(state, lab.id).type).not.toBe('public_trust');
  });

  it('keeps a deployment pause intact during announcement, then breaches on launch', () => {
    const state = createInitialState();
    const labId = 'us_lab_a';
    state.factions[labId].canDeployAgi = true;
    const offer = proposeAgreement(state, 'us_gov', labId, 'deployment_pause')!;
    expect(respondToAgreement(state, offer.id, labId, true)).toBe(true);

    // Announcing the two-quarter window is not a launch and is allowed.
    expect(announceDeployment(state, labId)).toBe(false);
    checkAgreementAction(state, labId, { actionId: 'deploy_agi', openness: 'open' });
    expect(activeAgreements(state, labId)).toHaveLength(1);
    expect(offer.status).toBe('active');

    // At the announced turn, the actual launch breaches the still-active pause.
    state.turn = 2;
    expect(announceDeployment(state, labId)).toBe(true);
    checkAgreementAction(state, labId, { actionId: 'deploy_agi', openness: 'open' });
    expect(offer.status).toBe('breached');

    const afterExpiry = createInitialState();
    afterExpiry.factions[labId].canDeployAgi = true;
    const expiredOffer = proposeAgreement(afterExpiry, 'us_gov', labId, 'deployment_pause')!;
    respondToAgreement(afterExpiry, expiredOffer.id, labId, true);
    announceDeployment(afterExpiry, labId);
    afterExpiry.turn = 3;
    tickAgreements(afterExpiry);
    expect(announceDeployment(afterExpiry, labId)).toBe(true);
    checkAgreementAction(afterExpiry, labId, { actionId: 'deploy_agi', openness: 'open' });
    expect(expiredOffer.status).toBe('expired');
  });

  it('does not award a preparing window, and names the stronger outcome on launch', () => {
    const state = createInitialState();
    const labId = 'us_lab_a';
    const lab = state.factions[labId];
    lab.canDeployAgi = true;
    lab.capabilityScore = 100;
    lab.safetyScore = 85;
    state.globalSafety = 75;
    for (const faction of Object.values(state.factions)) {
      if (faction.type === 'lab' && faction.id !== labId) faction.capabilityScore = 10;
    }
    const deployment = ensureCampaignState(state).factions[labId].deployment = { announcedTurn: 0, launchTurn: 2, status: 'preparing' };

    expect(checkVictoryConditions(state, labId, false).victory).toBe(false);
    expect(checkVictoryConditions(state, labId, true).victory).toBe(false);

    deployment.status = 'launched';
    state.turn = 2;
    expect(checkVictoryConditions(state, labId, true).type).toBe('dominant');
  });

  it('only allows the government deadline helper to resolve at MAX_TURN', () => {
    const state = createInitialState();
    for (const faction of Object.values(state.factions)) {
      if (faction.type === 'lab') faction.safetyScore = GOVERNMENT_VICTORY.allLabsSafeThreshold;
    }
    state.globalSafety = GOVERNMENT_VICTORY.globalSafetyThreshold;

    expect(checkGovernmentVictory(state).victory).toBe(false);
    state.turn = MAX_TURN;
    expect(checkGovernmentVictory(state).victory).toBe(true);
  });
});
