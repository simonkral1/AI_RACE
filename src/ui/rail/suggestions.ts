/**
 * Suggestion chips for the command rail: plain-language text the player can drop into a composer.
 * Order chips are ideas drawn from the situation (a rival, a region, a government), never a menu of moves:
 * the player rewrites them and the gamemaster rules on the words.
 * Pure functions of game state, so they can be unit tested.
 */
import type { GameState } from '../../core/types.js';
import { type AgreementKind, activeAgreements, canRegulate, ensureCampaignState, homeGovernment } from '../../core/campaign.js';
import { contestedAssets, regionLabel } from '../../core/regions.js';
import { getActionIssue, labsWithOpenWindow } from '../../core/actionRules.js';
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

  // Ideas, not moves: open-ended starting points the player is expected to rewrite. The gamemaster rules on the words.
  const leader = [...rivalLabs].sort((x, y) => y.capabilityScore - x.capabilityScore)[0];
  const blocGov = rivals.find((f) => f.type === 'government' && f.id === homeGovernment(playerId));
  const region = [...contestedAssets(state)].sort((x, y) => Math.abs(x.alignment ?? 0) - Math.abs(y.alignment ?? 0))[0];
  const regionName = region ? regionLabel(region.id) : null;
  const place = regionName && /^(Gulf|EU|Netherlands)$/.test(regionName) ? `the ${regionName}` : regionName;
  if (player.type === 'lab') {
    if (player.canDeployAgi && legal(state, playerId, 'deploy_agi')) {
      out.push(chip('deploy', 'Announce a launch window', 'Announce an AGI deployment window.'));
    }
    if (leader) out.push(chip(`intel-${leader.id}`, `Find out what ${leader.name} is building`, `Quietly find out what ${leader.name} is working on and how close they are to their next model.`));
    if (place) out.push(chip(`region-${region.id}`, `Win over ${place}`, `Open talks with ${place}: find out what they want from us and what they would give in return.`));
    if (blocGov) out.push(chip(`gov-${blocGov.id}`, `Get the ${blocGov.name} behind us`, `Brief the ${blocGov.name} on our safety work and ask what they would need to back us over our rivals.`));
    out.push(chip('talent', 'Hire the best safety people', 'Recruit the best safety researchers we can find, wherever they work now.'));
  } else {
    for (const lab of rivalLabs) {
      if (canRegulate(state, playerId, lab.id) && agreementOpen(state, playerId, lab.id, 'license')) {
        out.push(chip(`license-${lab.id}`, `Offer ${lab.name} a license`, `Offer ${lab.name} a license.`));
      }
    }
    if (leader) out.push(chip(`inspect-${leader.id}`, `Find out how safe ${leader.name} really is`, `Send inspectors into ${leader.name} and find out how well it has tested its frontier system.`));
    out.push(chip('convene', 'Call the lab leaders in', 'Call the lab leaders in and press them to agree a testing standard before anyone launches.'));
    if (place) out.push(chip(`region-${region.id}`, `Bring ${place} to our side`, `Open talks with ${place}: find out what they want and what it would take to bring them closer to us.`));
  }

  // Joint evaluations with the most capable rival lab that is not already covered.
  const evaluate = [...rivalLabs]
    .sort((a, b) => b.capabilityScore - a.capabilityScore)
    .find((lab) => agreementOpen(state, playerId, lab.id, 'joint_evaluation') && !activeAgreements(state, playerId).some((a) => [a.proposerId, a.targetId].includes(lab.id)));
  if (evaluate) out.push(chip(`eval-${evaluate.id}`, `Offer ${evaluate.name} a joint evaluation`, `Offer ${evaluate.name} a joint evaluation.`));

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
