import type { ActionChoice, ActionDefinition, GameState } from './types.js';
import { ACTIONS } from '../data/actions.js';
import { activeAgreements, bilateralTrust, canRegulate, ensureCampaignState, exportControlsActive, homeGovernment, ownsChipAsset } from './campaign.js';
import { formatBand, getLaunchRiskBand } from './risk.js';
import { computeResearchGain } from './stats.js';
import { getResearchPerks } from './researchStrategy.js';
import { BALANCE } from './constants.js';
import { REGION_ACTIONS, REGION_MOVE_EFFECT, getRegionActionIssue, regionActionCost } from './regions.js';
import { getOpennessResearchMultiplier, getResearchMultiplier, getSprintGain } from './research.js';

const TARGETED = new Set(['espionage', 'subsidize', 'regulate', 'executive_order', 'strategic_initiative', 'form_alliance', 'share_safety', 'injunction', 'sabotage', 'export_controls']);
const LAB_TARGETED = new Set(['subsidize', 'regulate', 'executive_order', 'strategic_initiative', 'share_safety', 'injunction', 'sabotage', 'export_controls']);
/** R5 moves: legal only while some lab has an announced, unlaunched deployment window. */
const WINDOW_MOVES = new Set(['share_safety', 'injunction', 'sabotage']);

/** Labs whose announced deployment window is open (announced and not yet launched). */
export const labsWithOpenWindow = (state: GameState): string[] =>
  Object.entries(ensureCampaignState(state).factions).filter(([id, f]) => f.deployment?.status === 'preparing' && state.factions[id]?.type === 'lab').map(([id]) => id);

export function getActionIssue(state: GameState, factionId: string, choice: ActionChoice, turn = state.turn): string | null {
  const faction = state.factions[factionId];
  const action = ACTIONS.find(a => a.id === choice.actionId);
  if (!faction || !action || !action.allowedFor.includes(faction.type) || (action.factionSpecific && action.factionSpecific !== factionId)) return 'Action unavailable to this faction.';
  if (choice.openness !== 'open' && choice.openness !== 'secret') return 'Choose a public or private action.';
  const target = state.factions[choice.targetFactionId ?? ''];
  if (TARGETED.has(action.id) && (!target || target.id === factionId)) return 'Choose another faction as the target.';
  if (LAB_TARGETED.has(action.id) && target?.type !== 'lab') return 'This action requires a laboratory target.';
  if (['regulate', 'executive_order'].includes(action.id) && !canRegulate(state, factionId, target.id)) return 'Requires domestic jurisdiction, an inspection agreement, or enforceable chip export controls.';
  if (action.id === 'export_controls') {
    if (!ownsChipAsset(state, factionId)) return 'Requires ownership of the advanced chip supply.';
    if (homeGovernment(target.id) === factionId) return 'Export controls apply to foreign laboratories.';
    if (exportControlsActive(state, target.id)) return `${target.name} is already under export controls.`;
  }
  if (action.id === 'strategic_initiative' && homeGovernment(target.id) !== factionId && !activeAgreements(state, factionId).some(a => [a.proposerId, a.targetId].includes(target.id))) return 'Requires a domestic lab or an active agreement.';
  if (WINDOW_MOVES.has(action.id)) {
    const open = labsWithOpenWindow(state);
    if (!open.length) return 'Requires an announced deployment window.';
    const window = BALANCE.risk.window;
    if (action.id === 'share_safety' && bilateralTrust(state, factionId, target.id) < window.shareSafety.minTrust) return `Requires bilateral trust of at least ${window.shareSafety.minTrust} with ${target.name}.`;
    if (action.id === 'injunction') {
      if (!open.includes(target.id)) return `${target.name} has no announced deployment window.`;
      if (!canRegulate(state, factionId, target.id)) return 'Requires jurisdiction over the launching lab.';
      if (faction.resources.influence < window.injunction.minInfluence) return `Requires influence of at least ${window.injunction.minInfluence}.`;
      const cost = window.injunction.influenceCost * getResearchPerks(faction).injunctionCostMult;
      if (faction.resources.influence < cost) return `Insufficient influence: requires ${cost}.`;
    }
    if (action.id === 'sabotage' && !open.includes(target.id)) return `${target.name} has no announced deployment window.`;
  }
  if (REGION_ACTIONS.has(action.id)) {
    const regionIssue = getRegionActionIssue(state, factionId, choice, turn);
    if (regionIssue) return regionIssue;
  }
  const f = ensureCampaignState(state).factions[factionId];
  if ((f.cooldowns[action.id] ?? -1) > turn) return `Available again on turn ${f.cooldowns[action.id]}.`;
  if (action.id === 'deploy_agi' && !faction.canDeployAgi) return 'Unlock the AGI breakthrough first.';
  if (action.id === 'deploy_products' && f.products >= 3) return 'Three products are already operating.';
  if (action.id === 'build_compute' && f.projects.length >= 2) return 'Two compute projects are already under construction.';
  if (action.id === 'hardware_partnership' && f.leases.length >= 2) return 'Two compute leases are already active.';
  for (const [key, delta] of Object.entries(action.baseResourceDelta)) {
    if (delta! < 0 && faction.resources[key as keyof typeof faction.resources] < -delta!) return `Insufficient ${key}: requires ${-delta!}.`;
  }
  return null;
}

export function describeActionPlan(state: GameState, factionId: string, choice: ActionChoice, effectBoost = 1): { name: string; cost: string; effect: string; risk: string; issue: string | null } {
  const action = ACTIONS.find(a => a.id === choice.actionId)!;
  const faction = state.factions[factionId];
  if (!action || !faction) return { name: 'Unavailable action', cost: '', effect: '', risk: '', issue: 'Choose an action.' };
  const cost = REGION_ACTIONS.has(action.id) ? Object.entries(regionActionCost(faction, action.id)).map(([k, d]) => `${-d!} ${k}`).join(', ') || 'Capital or influence' : Object.entries(action.baseResourceDelta).filter(([, d]) => d! < 0).map(([k, d]) => `${-d!} ${k}`).join(', ') || 'One action slot';
  const research = Object.entries(action.baseResearch).reduce((n, [b, base]) => n + computeResearchGain(faction, b as keyof ActionDefinition['baseResearch'], base! > 0 ? base! * effectBoost : base!) * getOpennessResearchMultiplier(faction, choice.openness) * (base! > 0 ? getResearchMultiplier(state, faction) : 1), 0);
  const effects: string[] = [research ? `About ${Math.round(research)} RP toward your research plan` : '', ...Object.entries(action.baseResourceDelta).filter(([, d]) => d! > 0).map(([k, d]) => `+${d} ${k}`)];
  if (action.kind === 'research_capabilities' || action.kind === 'research_safety') {
    const track = action.kind === 'research_safety' ? 'safety' : 'capability';
    const gain = getSprintGain(state, factionId, track, effectBoost, choice.openness);
    effects.push(`Sprint: about ${Math.round(gain)} RP into the ${track} track this quarter (${Math.round(BALANCE.research.sprint.share * 100)}% of its quarterly output)${action.kind === 'research_safety' && faction.type === 'lab' ? ', which also counts toward validation' : ''}`);
  }
  if (action.scoreEffects?.safetyDelta) effects.push(`${action.scoreEffects.safetyDelta > 0 ? '+' : ''}${action.scoreEffects.safetyDelta} safety`);
  if (action.scoreEffects?.capabilityDelta) effects.push(`${action.scoreEffects.capabilityDelta > 0 ? '+' : ''}${action.scoreEffects.capabilityDelta} capability`);
  const specific: Record<string, string> = {
    build_compute: '12 owned compute after two quarters; ongoing infrastructure upkeep',
    hardware_partnership: '12 compute immediately for three quarters; 3 capital upkeep each quarter',
    deploy_products: 'One revenue product; recurring revenue and additional safety exposure',
    deploy_agi: 'Announce a two-quarter deployment window, or launch once your window opens',
    share_safety: `Target lab gains ${BALANCE.risk.window.shareSafety.assurance + getResearchPerks(faction).shareSafetyBonus} assurance and inspection-grade intelligence on you`,
    injunction: `Delay the launch by ${BALANCE.risk.window.injunction.delayQuarters + getResearchPerks(faction).injunctionDelayDelta} quarters`,
    sabotage: `On success, delay the launch by ${BALANCE.risk.window.sabotage.delayQuarters + getResearchPerks(faction).sabotageDelayBonus} quarter(s); if detected, tension rises and trust falls`,
    investigate_safety: 'Improve controls and investigate the current safety warning',
    contain_incident: 'Withdraw the launch window and stabilize the safety incident',
    state_resources: 'State infrastructure support creates three quarters of political obligations',
    regulate: 'Inspection coverage for three quarters; reduce capability growth and improve safety',
    executive_order: 'Enforce a three-quarter inspection order within your jurisdiction',
    export_controls: `Target foreign lab's compute builds and leases yield half for ${BALANCE.government.exportControls.quarters} quarters; +${BALANCE.government.exportControls.tension} tension`,
    court_region: REGION_MOVE_EFFECT.court_region,
    pressure_region: REGION_MOVE_EFFECT.pressure_region,
    state_mobilization: `DeepCent gains ${BALANCE.government.mobilization.compute} compute now and must hold at least ${BALANCE.government.mobilization.minCapability} capability posture for ${BALANCE.government.mobilization.quarters} quarters; your public opinion ${BALANCE.government.mobilization.publicOpinion}`,
  };
  const sprintEffect = effects.find((e) => e.startsWith('Sprint:'));
  let risk = choice.openness === 'secret' ? 'Secrecy erodes reputation and can breach inspection agreements.' : 'Public research can benefit rivals.';
  if (action.id === 'deploy_agi') {
    const band = getLaunchRiskBand(state, factionId);
    risk = `Launch risk ${formatBand(band)} (assurance ${Math.round(band.assurance)} of ${band.required}). A launch that holds wins; a failure may be contained or catastrophic.`;
  }
  if (action.id === 'sabotage') risk = 'Detection raises tension and costs trust.';
  if (['move_fast', 'accelerate_timeline'].includes(action.id)) risk = 'Raises safety deficit; breaks an active deployment pause.';
  return { name: action.name, cost, effect: specific[action.id] ?? sprintEffect ?? (effects.filter(Boolean).join('; ') || 'Apply the selected policy.'), risk, issue: getActionIssue(state, factionId, choice, state.turn + 1) };
}

/** Reserve the shared budget in slot order, without executing a forecast. */
export function validateActionPlan(state: GameState, factionId: string, choices: ActionChoice[]): string | null {
  const projected = structuredClone(state);
  const faction = projected.factions[factionId];
  for (const [index, choice] of choices.entries()) {
    const issue = getActionIssue(projected, factionId, choice, state.turn + 1);
    if (issue) return `Action ${index + 1}: ${issue}`;
    const action = ACTIONS.find(a => a.id === choice.actionId)!;
    for (const [key, delta] of Object.entries(action.baseResourceDelta)) {
      if (delta! < 0) faction.resources[key as keyof typeof faction.resources] += delta!;
    }
    if (action.id === 'court_region') for (const [key, delta] of Object.entries(regionActionCost(faction, action.id))) faction.resources[key as keyof typeof faction.resources] += delta!;
    const commitments = ensureCampaignState(projected).factions[factionId];
    if (action.id === 'build_compute') commitments.projects.push({ readyTurn: state.turn + 3, compute: 12 });
    if (action.id === 'hardware_partnership') commitments.leases.push({ endTurn: state.turn + 3, compute: 12, upkeep: 3 });
    if (action.factionSpecific || action.id === 'deploy_products') ensureCampaignState(projected).factions[factionId].cooldowns[action.id] = state.turn + 3;
  }
  return null;
}
