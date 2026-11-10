/**
 * Suggestion chips for the command rail: plain-language text the player can drop into a composer.
 * Everything here is derived from what is legal and relevant right now, never a fixed menu.
 * Pure functions of game state, so they can be unit tested.
 */
import type { GameState } from '../../core/types.js';
import { type AgreementKind, activeAgreements, canRegulate, ensureCampaignState } from '../../core/campaign.js';
import { getActionIssue, labsWithOpenWindow } from '../../core/actionRules.js';
import { getPostureHeadroom } from '../../core/posture.js';
import type { Suggestion } from './types.js';
import { ADVISOR_ID } from './railState.js';

const chip = (id: string, label: string, text: string): Suggestion => ({ id, label, text });

const legal = (state: GameState, playerId: string, actionId: string, targetFactionId?: string): boolean =>
  !getActionIssue(state, playerId, { actionId, openness: 'open', targetFactionId }, state.turn + 1);

/** True when no offer or agreement of this kind already links the two factions. */
const agreementOpen = (state: GameState, a: string, b: string, kind: AgreementKind): boolean =>
  !ensureCampaignState(state).agreements.some((agreement) =>
    agreement.kind === kind
    && (agreement.status === 'offered' || (agreement.status === 'active' && agreement.endTurn >= state.turn))
    && [agreement.proposerId, agreement.targetId].every((id) => id === a || id === b));

const openWindowLabs = (state: GameState, exceptId: string): string[] =>
  labsWithOpenWindow(state).filter((id) => id !== exceptId);

/** Chips above the Orders composer. Highest-value first; at most `max`. */
export const orderSuggestions = (state: GameState, playerId: string, max = 4): Suggestion[] => {
  const player = state.factions[playerId];
  if (!player || state.gameOver) return [];
  const campaign = ensureCampaignState(state).factions[playerId];
  const rivals = Object.values(state.factions).filter((f) => f.id !== playerId);
  const rivalLabs = rivals.filter((f) => f.type === 'lab');
  const out: Suggestion[] = [];

  // A rival's open launch window is the most urgent thing there is.
  for (const labId of openWindowLabs(state, playerId)) {
    const lab = state.factions[labId];
    if (player.type === 'lab' && legal(state, playerId, 'share_safety', labId)) {
      out.push(chip(`share-${labId}`, `Share safety work with ${lab.name}`, `Share our safety work with ${lab.name} before they launch.`));
    }
    if (player.type === 'government' && legal(state, playerId, 'injunction', labId)) {
      out.push(chip(`injunction-${labId}`, `Delay ${lab.name}`, `Issue an injunction to delay ${lab.name}'s launch.`));
    }
  }

  if (campaign && campaign.safety.stage !== 'stable' && legal(state, playerId, 'investigate_safety')) {
    out.push(chip('investigate', 'Investigate the safety warning', 'Investigate the safety warning and fix what is causing it.'));
  }

  if (player.type === 'lab') {
    if (legal(state, playerId, 'hardware_partnership')) out.push(chip('lease', 'Lease compute', 'Lease compute for the next three quarters.'));
    if (legal(state, playerId, 'publish_research')) out.push(chip('publish-safety', 'Publish safety research', 'Publish our safety research openly.'));
    if (legal(state, playerId, 'build_compute')) out.push(chip('build', 'Build compute', 'Build one owned compute facility.'));
    if (legal(state, playerId, 'deploy_products')) out.push(chip('product', 'Launch a product', 'Launch a revenue product.'));
    if (player.canDeployAgi && legal(state, playerId, 'deploy_agi')) {
      out.push(chip('deploy', 'Announce a launch window', 'Announce an AGI deployment window.'));
    }
  } else {
    for (const lab of rivalLabs) {
      if (canRegulate(state, playerId, lab.id) && agreementOpen(state, playerId, lab.id, 'license')) {
        out.push(chip(`license-${lab.id}`, `Offer ${lab.name} a license`, `Offer ${lab.name} a license.`));
      }
    }
    const target = rivalLabs.find((lab) => legal(state, playerId, 'subsidize', lab.id));
    if (target) out.push(chip(`subsidize-${target.id}`, `Subsidize ${target.name}`, `Subsidize ${target.name}.`));
    if (legal(state, playerId, 'secure_funding')) out.push(chip('funding', 'Secure funding', 'Secure funding for our oversight programme.'));
  }

  // Joint evaluations with the most capable rival lab that is not already covered.
  const evaluate = [...rivalLabs]
    .sort((a, b) => b.capabilityScore - a.capabilityScore)
    .find((lab) => agreementOpen(state, playerId, lab.id, 'joint_evaluation') && !activeAgreements(state, playerId).some((a) => [a.proposerId, a.targetId].includes(lab.id)));
  if (evaluate) out.push(chip(`eval-${evaluate.id}`, `Offer ${evaluate.name} a joint evaluation`, `Offer ${evaluate.name} a joint evaluation.`));

  const headroom = getPostureHeadroom(player);
  if (headroom >= 10) {
    const towardSafety = player.posture.safety < 50;
    out.push(towardSafety
      ? chip('posture-safety', 'Shift 20 points to safety', 'Shift 20 points of our compute to safety.')
      : chip('posture-capability', 'Shift 20 points to capability', 'Shift 20 points of our compute to capability.'));
  }

  if (player.type === 'lab' && legal(state, playerId, 'research_safety')) out.push(chip('safety-sprint', 'Run a safety sprint', 'Run a safety research sprint this quarter.'));

  const seen = new Set<string>();
  return out.filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true))).slice(0, max);
};

/** Openers for a Talk contact, chosen from what is true right now. */
export const talkOpeners = (state: GameState, playerId: string, contactId: string, max = 4): Suggestion[] => {
  if (contactId === ADVISOR_ID) {
    return [
      chip('worry', 'What should I worry about?', 'What should I worry about this quarter?'),
      chip('closest', 'Who is closest to launching?', 'Which rival is closest to launching, and how sure are we?'),
      chip('path', 'What is my best path to win?', 'What is my best path to winning from here?'),
      chip('risk', 'Explain my launch risk', 'Explain my launch-risk band and what would narrow it.'),
    ].slice(0, max);
  }
  const contact = state.factions[contactId];
  const player = state.factions[playerId];
  if (!contact || !player || contact.id === player.id) return [];
  const out: Suggestion[] = [];
  const windows = openWindowLabs(state, playerId);
  if (contact.type === 'lab' && windows.includes(contact.id)) {
    out.push(chip('delay', 'Ask them to delay', `Please delay your launch. Our teams need more time to evaluate the risk before anyone ships.`));
  }
  if (contact.type === 'lab' && windows.length && agreementOpen(state, playerId, contact.id, 'deployment_pause')) {
    out.push(chip('pause', 'Propose a deployment pause', 'I propose a deployment pause so both of us can evaluate before launch.'));
  }
  if (contact.type === 'lab' && player.type === 'lab' && agreementOpen(state, playerId, contact.id, 'joint_evaluation')) {
    out.push(chip('eval', 'Offer a joint evaluation', 'I propose a joint safety evaluation between our labs.'));
  }
  if (player.type === 'government' && contact.type === 'lab' && canRegulate(state, playerId, contact.id) && agreementOpen(state, playerId, contact.id, 'license')) {
    out.push(chip('license', 'Offer a license', 'I propose a license for your lab, with assurance requirements we both sign.'));
  }
  if (player.type === 'lab' && contact.type === 'government' && agreementOpen(state, contact.id, playerId, 'compute_access')) {
    out.push(chip('compute', 'Ask for compute access', 'Can we agree compute access, with inspections in return?'));
  }
  if (contact.type === 'lab') {
    out.push(chip('plans', 'Ask about their plans', 'What are you planning over the next quarter?'));
    out.push(chip('safety', 'Ask how they handle safety', 'How are you validating your frontier system before launch?'));
  } else {
    out.push(chip('plans', 'Ask about their priorities', 'What are your priorities for AI oversight this year?'));
    out.push(chip('concern', 'Ask what worries them', 'What concerns you most about the labs right now?'));
  }
  return out.slice(0, max);
};
