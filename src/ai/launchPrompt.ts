/**
 * The strategic launch question (R3, R5): asked of a lab agent when it could announce a deployment window or
 * launch. The prompt carries the band the lab sees, its persona's stance and what rivals are doing; it never
 * carries the true launch risk.
 */

import { BALANCE } from '../core/constants.js';
import { getActionIssue, labsWithOpenWindow } from '../core/actionRules.js';
import { ensureCampaignState } from '../core/campaign.js';
import type { GameState } from '../core/types.js';
import { launchStance, ownRiskSection, rivalLabsSection } from './agentContext.js';

export type LaunchPhase = 'announce' | 'launch';

/**
 * Whether the launch question applies this quarter. A lab with the AGI breakthrough and no cooldown is asked
 * to announce (no window yet) or to launch (its window has opened). Mid-window nothing is asked: the
 * action would only log that the window is not open yet.
 */
export const launchQuestion = (state: GameState, factionId: string): LaunchPhase | null => {
  const faction = state.factions[factionId];
  if (!faction || faction.type !== 'lab' || !faction.canDeployAgi) return null;
  const campaign = ensureCampaignState(state).factions[factionId];
  if (getActionIssue(state, factionId, { actionId: 'deploy_agi', openness: 'open' }, state.turn + 1) !== null) return null;
  const window = campaign.deployment;
  if (!window) return 'announce';
  if (window.status === 'preparing' && state.turn + 1 >= window.launchTurn) return 'launch';
  return null;
};

export const buildLaunchPrompt = (state: GameState, factionId: string, phase: LaunchPhase): string => {
  const faction = state.factions[factionId];
  const R = BALANCE.risk;
  const rivalsWithWindow = labsWithOpenWindow(state).filter((id) => id !== factionId);
  const payload = {
    decision: phase === 'announce'
      ? 'Announce a deployment window now? Announcing opens a two-quarter window: rivals and governments may respond (share safety work, injunction, sabotage) and the launch itself is decided again when the window opens. Holding keeps you free to do more safety work first.'
      : 'Launch AGI now? The window you announced has opened. Launching resolves immediately: success, contained failure or catastrophe. Holding keeps the window open for now.',
    outputFormat: 'Return JSON only: {"launch": true|false, "reasoning": "1-3 sentences"}.',
    outcomes: {
      success: 'your lab wins the race',
      containedFailure: `the game continues; capability ${R.contained.capability}, trust ${R.contained.trust}, capital ${R.contained.capital}; you cannot relaunch for ${R.contained.relaunchCooldown} quarters; every lab loses public opinion and governments gain regulatory cover`,
      catastrophe: 'the game ends and nobody wins; every faction loses',
    },
    yourSituation: {
      turn: { year: state.year, quarter: state.quarter, index: state.turn },
      globalSafety: Math.round(state.globalSafety),
      ...ownRiskSection(state, factionId),
      capital: Math.round(faction.resources.capital),
      trust: Math.round(faction.resources.trust),
    },
    persona: launchStance(factionId),
    rivals: rivalLabsSection(state, factionId),
    rivalsWithAnnouncedWindow: rivalsWithWindow,
    guidance: [
      'You see only the band, never the true risk. Judge the part of the band your character would judge.',
      'Waiting costs you tempo if a rival is close; launching into a high band risks the whole game.',
      'Holding is a legitimate answer: you will be asked again next quarter.',
    ],
  };
  return `LAUNCH DECISION for ${faction.name}.\n\n${JSON.stringify(payload)}`;
};
