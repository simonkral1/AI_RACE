import type { GameState } from '../../src/core/types.js';
import { ensureCampaignState } from '../../src/core/campaign.js';

export const LAB_MILESTONE_TECHS = ['cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher', 'cap_agi_breakthrough'];

/**
 * Put a lab at generation 4 with AGI unlocked and the given assurance. Its assurance-decay counter is
 * already caught up, so no milestone decay is applied on the next quarter.
 */
export function makeGenerationComplete(state: GameState, labId: string, assurance: number): void {
  const lab = state.factions[labId];
  for (const id of LAB_MILESTONE_TECHS) lab.unlockedTechs.add(id);
  lab.canDeployAgi = true;
  lab.safetyScore = assurance;
  ensureCampaignState(state).factions[labId].assuranceGeneration = 4;
}

/** An open deployment window whose launch turn has already arrived. */
export function openLaunchWindow(state: GameState, labId: string): void {
  ensureCampaignState(state).factions[labId].deployment = { announcedTurn: state.turn - 2, launchTurn: state.turn, status: 'preparing' };
}
