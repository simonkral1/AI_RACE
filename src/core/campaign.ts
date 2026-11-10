import type { ActionChoice, FactionState, GameState } from './types.js';
import { applyResourceDelta, applyScoreDelta } from './stats.js';
import { clamp } from './utils.js';
import { getResearchMilestone, getResearchPerks } from './researchStrategy.js';
import { BALANCE } from './constants.js';
import { getObservedFaction, observedCapability } from './intelligence.js';
import { getFreeCompute } from './compute.js';
import { getProductYield } from './posture.js';

export type AgreementKind = 'compute_access' | 'joint_evaluation' | 'deployment_pause';
export interface Agreement {
  id: string;
  kind: AgreementKind;
  proposerId: string;
  targetId: string;
  offeredTurn: number;
  startTurn: number;
  endTurn: number;
  status: 'offered' | 'active' | 'declined' | 'expired' | 'breached';
  grantedCompute: number;
  breachedBy?: string;
}
export interface IntelReport {
  turn: number;
  expires: number;
  source: 'inspection' | 'espionage' | 'publication';
  capability: number;
  safety: number;
  compute: number;
  researchTarget: string | null;
  deployment: string;
}
export interface StrategicAsset {
  id: string;
  name: string;
  kind: 'compute' | 'chips' | 'market';
  ownerId: string;
  region: 'US' | 'CN';
  longitude: number;
  latitude: number;
  description: string;
}
export interface FactionCampaign {
  projects: Array<{ readyTurn: number; compute: number }>;
  leases: Array<{ endTurn: number; compute: number; upkeep: number }>;
  products: number;
  netIncome: number;
  runway: number | null;
  cooldowns: Record<string, number>;
  deployment: { announcedTurn: number; launchTurn: number; status: 'preparing' | 'launched' } | null;
  safety: { debt: number; stage: 'stable' | 'warning' | 'incident' | 'crisis'; since: number; lastIncidentTurn: number };
  crisis: { type: string; turns: number } | null;
  obligationUntil: number;
  auditUntil: number;
  regulatoryCoverage: Record<string, number>;
  lastPublishedTurn: number;
  lastIncidentResponse: number;
  lastResearchPurchaseTurn?: number;
  /** Hidden bias in how far the public launch-risk band sits from the true risk, -1..1. Re-rolled at each milestone unlock. */
  riskBias: number;
  /** Lab milestones already accounted for by assurance decay. */
  assuranceGeneration: number;
  /** Research produced this quarter per track (income plus sprints). Validation reads the safety figure. */
  researchOutput: { capability: number; safety: number };
}
export interface CampaignState {
  factions: Record<string, FactionCampaign>;
  agreements: Agreement[];
  intel: Record<string, Record<string, IntelReport>>;
  bilateralTrust: Record<string, number>;
  assets: StrategicAsset[];
}

export const AGREEMENT_LABELS: Record<AgreementKind, string> = {
  compute_access: 'Compute access and audit',
  joint_evaluation: 'Joint safety evaluation',
  deployment_pause: 'Two-quarter deployment pause',
};
export const AGREEMENT_TERMS: Record<AgreementKind, string> = {
  compute_access: 'Government supplies 10 compute for 3 quarters. Lab pays 3 capital per quarter, grants inspections and pauses deployment for 2 quarters. Supplier contributes 2 capital per quarter.',
  joint_evaluation: 'Both parties pay 2 capital per quarter for 3 quarters, gain 1 assurance per quarter and exchange verified intelligence. Secret research breaks the agreement.',
  deployment_pause: 'Both parties commit to a 2-quarter deployment pause, gain 1 assurance each quarter and permit inspections. Accelerating development or launching AGI breaks the agreement.',
};

const ASSETS: StrategicAsset[] = [
  { id: 'virginia_compute', name: 'Virginia compute corridor', kind: 'compute', ownerId: 'us_gov', region: 'US', longitude: -78, latitude: 37, description: 'Domestic labs can build secure capacity. Cross-border access requires a compute agreement.' },
  { id: 'shanghai_compute', name: 'Shanghai compute cluster', kind: 'compute', ownerId: 'cn_gov', region: 'CN', longitude: 121, latitude: 31, description: 'State infrastructure backs domestic investment and audited compute agreements.' },
  { id: 'chip_supply', name: 'Advanced chip supply', kind: 'chips', ownerId: 'us_gov', region: 'US', longitude: -122, latitude: 45, description: 'Export controls give the US leverage over foreign labs when influence and hard power support enforcement.' },
  { id: 'us_market', name: 'US deployment market', kind: 'market', ownerId: 'us_gov', region: 'US', longitude: -74, latitude: 41, description: 'Products earn revenue with domestic access or a verified safety agreement.' },
  { id: 'cn_market', name: 'China deployment market', kind: 'market', ownerId: 'cn_gov', region: 'CN', longitude: 116, latitude: 40, description: 'Domestic products have access; foreign labs need a verified safety agreement.' },
];
export const homeGovernment = (id: string): string => id.startsWith('cn_') ? 'cn_gov' : 'us_gov';
const pairKey = (a: string, b: string): string => [a, b].sort().join(':');

const milestoneGeneration = (faction: FactionState): number => faction.type === 'lab' ? getResearchMilestone(faction).index : 0;

export function ensureCampaignState(state: GameState): CampaignState {
  state.campaign ??= { factions: {}, agreements: [], intel: {}, bilateralTrust: {}, assets: ASSETS.map(a => ({ ...a })) };
  const campaign = state.campaign;
  for (const id of Object.keys(state.factions)) {
    campaign.factions[id] ??= {
      projects: [], leases: [], products: 0, netIncome: 0, runway: null, cooldowns: {}, deployment: null,
      safety: { debt: 0, stage: 'stable', since: state.turn, lastIncidentTurn: -10 }, crisis: null,
      obligationUntil: -1, auditUntil: -1, regulatoryCoverage: {}, lastPublishedTurn: 0, lastIncidentResponse: -1,
      riskBias: 0, assuranceGeneration: milestoneGeneration(state.factions[id]),
      researchOutput: { capability: 0, safety: 0 },
    };
    // Saves written before the launch-risk model have neither field.
    campaign.factions[id].riskBias ??= 0;
    campaign.factions[id].assuranceGeneration ??= milestoneGeneration(state.factions[id]);
    campaign.factions[id].researchOutput ??= { capability: 0, safety: 0 };
    campaign.intel[id] ??= {};
  }
  return campaign;
}

export function bilateralTrust(state: GameState, a: string, b: string): number {
  return ensureCampaignState(state).bilateralTrust[pairKey(a, b)] ?? (homeGovernment(a) === homeGovernment(b) ? 60 : 45);
}
export function changeBilateralTrust(state: GameState, a: string, b: string, delta: number): void {
  ensureCampaignState(state).bilateralTrust[pairKey(a, b)] = clamp(bilateralTrust(state, a, b) + delta, 0, 100);
}
export function recordIntelligence(state: GameState, observer: string, target: string, source: IntelReport['source']): void {
  const campaign = ensureCampaignState(state);
  const faction = state.factions[target];
  if (!faction || observer === target || !state.factions[observer]) return;
  const existing = campaign.intel[observer][target];
  if (source === 'publication' && existing && existing.source !== 'publication' && existing.expires >= state.turn) return;
  const launch = campaign.factions[target].deployment;
  campaign.intel[observer][target] = {
    turn: state.turn, expires: state.turn + (source === 'publication' ? 1 : 3), source,
    capability: faction.capabilityScore, safety: faction.safetyScore, compute: faction.resources.compute,
    researchTarget: source === 'publication' ? null : faction.researchTarget ?? null,
    deployment: launch ? `Deployment announced for turn ${launch.launchTurn}` : 'No deployment detected',
  };
}
export const activeAgreements = (state: GameState, factionId?: string): Agreement[] =>
  ensureCampaignState(state).agreements.filter(a => a.status === 'active' && a.endTurn >= state.turn && (!factionId || a.proposerId === factionId || a.targetId === factionId));

export function proposeAgreement(state: GameState, proposerId: string, targetId: string, kind: AgreementKind): Agreement | null {
  if (state.gameOver || proposerId === targetId || !state.factions[proposerId] || !state.factions[targetId] || !AGREEMENT_LABELS[kind]) return null;
  if (kind === 'compute_access' && (state.factions[proposerId].type !== 'government' || state.factions[targetId].type !== 'lab')) return null;
  const campaign = ensureCampaignState(state);
  if (campaign.agreements.some(a => a.kind === kind && pairKey(a.proposerId, a.targetId) === pairKey(proposerId, targetId) && (a.status === 'offered' || a.status === 'active'))) return null;
  if (campaign.agreements.filter(a => a.proposerId === proposerId && a.offeredTurn === state.turn).length >= 2) return null;
  const agreement: Agreement = { id: `agreement-${state.turn}-${campaign.agreements.length}`, kind, proposerId, targetId, offeredTurn: state.turn, startTurn: state.turn, endTurn: state.turn + (kind === 'deployment_pause' ? 2 : 3), status: 'offered', grantedCompute: 0 };
  campaign.agreements.push(agreement);
  state.log.push(`${state.factions[proposerId].name} offered ${AGREEMENT_LABELS[kind]} to ${state.factions[targetId].name}.`);
  return agreement;
}

export function respondToAgreement(state: GameState, id: string, responderId: string, accept: boolean): boolean {
  const campaign = ensureCampaignState(state);
  const agreement = campaign.agreements.find(a => a.id === id && a.status === 'offered' && a.targetId === responderId);
  if (!agreement || state.gameOver) return false;
  agreement.status = accept ? 'active' : 'declined';
  if (accept) {
    agreement.startTurn = state.turn;
    agreement.endTurn = state.turn + (agreement.kind === 'deployment_pause' ? 2 : 3);
    if (agreement.kind === 'compute_access') {
      const lab = state.factions[agreement.targetId];
      agreement.grantedCompute = Math.min(10, 100 - lab.resources.compute);
      applyResourceDelta(lab, { compute: agreement.grantedCompute });
    }
    for (const [a, b] of [[agreement.proposerId, agreement.targetId], [agreement.targetId, agreement.proposerId]]) {
      const allies = state.alliances.get(a) ?? [];
      if (!allies.includes(b)) state.alliances.set(a, [...allies, b]);
      campaign.factions[a].auditUntil = agreement.endTurn;
      recordIntelligence(state, a, b, 'inspection');
    }
    if (!state.treaties.includes(id)) state.treaties.push(id);
    changeBilateralTrust(state, agreement.proposerId, agreement.targetId, 5);
  }
  state.log.push(`${state.factions[responderId].name} ${accept ? 'accepted' : 'declined'} ${AGREEMENT_LABELS[agreement.kind]}.`);
  return true;
}

export function shouldAcceptAgreement(state: GameState, agreement: Agreement): boolean {
  const target = state.factions[agreement.targetId];
  const faction = ensureCampaignState(state).factions[agreement.targetId];
  if (!target || bilateralTrust(state, agreement.proposerId, target.id) < 30) return false;
  if (faction.deployment && faction.deployment.launchTurn <= state.turn + 2 && agreement.kind !== 'joint_evaluation') return false;
  return target.resources.capital >= (agreement.kind === 'deployment_pause' ? 0 : 8);
}

export function runCampaignDiplomacy(state: GameState, playerId?: string): void {
  const campaign = ensureCampaignState(state);
  for (const offer of campaign.agreements.filter(a => a.status === 'offered')) {
    if (state.turn - offer.offeredTurn > 2) { offer.status = 'expired'; continue; }
    if (offer.targetId !== playerId) respondToAgreement(state, offer.id, offer.targetId, shouldAcceptAgreement(state, offer));
  }
  if (state.turn % 3 !== 0) return;
  for (const gov of Object.values(state.factions).filter(f => f.type === 'government' && f.id !== playerId)) {
    const perceivedRisk = (id: string): number => {
      const safety = Number(getObservedFaction(state, gov.id, id).safety);
      return observedCapability(state, gov.id, id) - (Number.isFinite(safety) ? safety : state.globalSafety);
    };
    const labs = Object.values(state.factions).filter(f => f.type === 'lab').sort((a, b) => perceivedRisk(b.id) - perceivedRisk(a.id));
    const target = labs.find(l => !activeAgreements(state, gov.id).some(a => a.proposerId === l.id || a.targetId === l.id));
    if (!target) continue;
    const computeEstimate = getObservedFaction(state, gov.id, target.id).compute.split('–').map(Number).reduce((sum, value, _, all) => sum + value / all.length, 0);
    const kind: AgreementKind = computeEstimate < 65 && gov.resources.capital >= 20 ? 'compute_access' : 'joint_evaluation';
    const offer = proposeAgreement(state, gov.id, target.id, kind);
    if (offer && target.id !== playerId) respondToAgreement(state, offer.id, target.id, shouldAcceptAgreement(state, offer));
  }
}

function endAgreement(state: GameState, a: Agreement, status: 'breached' | 'expired', offender?: string): void {
  a.status = status;
  a.breachedBy = offender;
  state.treaties = state.treaties.filter(id => id !== a.id);
  for (const [participant, partner] of [[a.proposerId, a.targetId], [a.targetId, a.proposerId]]) {
    const remaining = activeAgreements(state, participant);
    if (!remaining.some(other => other.proposerId === partner || other.targetId === partner)) {
      state.alliances.set(participant, (state.alliances.get(participant) ?? []).filter(id => id !== partner));
    }
    ensureCampaignState(state).factions[participant].auditUntil = Math.max(-1, ...remaining.map(other => other.endTurn));
  }
  if (a.grantedCompute) {
    applyResourceDelta(state.factions[a.targetId], { compute: -a.grantedCompute });
    a.grantedCompute = 0;
  }
  if (offender) {
    applyResourceDelta(state.factions[offender], { trust: -10, influence: -5 });
    changeBilateralTrust(state, a.proposerId, a.targetId, -25);
  }
  state.log.push(`${AGREEMENT_LABELS[a.kind]} ${status}${offender ? ` by ${state.factions[offender].name}` : ''}.`);
}

export function checkAgreementAction(state: GameState, factionId: string, choice: ActionChoice): void {
  for (const agreement of activeAgreements(state, factionId)) {
    const launch = ensureCampaignState(state).factions[factionId].deployment;
    const launching = choice.actionId === 'deploy_agi' && !!launch && state.turn >= launch.launchTurn;
    const accelerating = ['accelerate_timeline', 'move_fast'].includes(choice.actionId);
    const secretResearch = choice.openness === 'secret' && ['research_capabilities', 'research_safety', 'open_research', 'state_resources'].includes(choice.actionId);
    const paused = agreement.kind === 'deployment_pause' || (agreement.kind === 'compute_access' && state.turn <= agreement.startTurn + 2);
    if ((paused && (launching || accelerating)) || ((agreement.kind === 'joint_evaluation' || agreement.kind === 'compute_access') && secretResearch)) endAgreement(state, agreement, 'breached', factionId);
  }
}

export function tickAgreements(state: GameState): void {
  for (const agreement of ensureCampaignState(state).agreements) {
    if (agreement.status !== 'active') continue;
    if (state.turn > agreement.endTurn) { endAgreement(state, agreement, 'expired'); continue; }
    const participants = [state.factions[agreement.proposerId], state.factions[agreement.targetId]];
    const costs = agreement.kind === 'deployment_pause' ? [0, 0] : agreement.kind === 'compute_access' ? [2, 3] : [2, 2];
    const insolvent = participants.find((f, i) => f.resources.capital < costs[i]);
    if (insolvent) { endAgreement(state, agreement, 'breached', insolvent.id); continue; }
    participants.forEach((f, i) => {
      applyResourceDelta(f, { capital: -costs[i] });
      applyScoreDelta(f, 'safetyScore', BALANCE.risk.faucets.agreementAssurancePerQuarter);
      recordIntelligence(state, f.id, participants[1 - i].id, 'inspection');
    });
    changeBilateralTrust(state, agreement.proposerId, agreement.targetId, 2);
  }
}

export function marketAccess(state: GameState, factionId: string): number {
  const campaign = ensureCampaignState(state);
  return campaign.assets.filter(a => a.kind === 'market' && (a.ownerId === homeGovernment(factionId) || activeAgreements(state, factionId).some(g => g.kind === 'joint_evaluation' && [g.proposerId, g.targetId].includes(a.ownerId)))).length;
}

export function canRegulate(state: GameState, governmentId: string, labId: string): boolean {
  const gov = state.factions[governmentId], lab = state.factions[labId];
  if (!gov || gov.type !== 'government' || !lab || lab.type !== 'lab') return false;
  if (homeGovernment(labId) === governmentId) return true;
  if (activeAgreements(state, governmentId).some(a => [a.proposerId, a.targetId].includes(labId))) return true;
  return ensureCampaignState(state).assets.some(a => a.kind === 'chips' && a.ownerId === governmentId) && gov.resources.influence >= 70 && gov.hardPower >= 60;
}

/**
 * Quarterly capital arithmetic for a faction, shared by `tickEconomy` and the economy forecast.
 * `atTurn` decides which compute leases still count (leases ending before it have lapsed).
 */
export function getEconomyBreakdown(state: GameState, faction: FactionState, atTurn: number = state.turn): {
  income: number; upkeep: number; agreementUpkeep: number; net: number;
  product: { resource: 'capital' | 'influence'; amount: number };
} {
  const f = ensureCampaignState(state).factions[faction.id];
  const leases = f.leases.filter(l => l.endTurn >= atTurn);
  const perks = getResearchPerks(faction);
  const product = getProductYield(faction, getFreeCompute(state, faction.id), f.products);
  const income = (faction.type === 'lab'
    ? 5 + faction.resources.trust * 0.03 + f.products * (3 + marketAccess(state, faction.id)) + perks.automationIncome
    : 6 + faction.resources.influence * 0.025) + (product.resource === 'capital' ? product.amount : 0);
  const upkeep = faction.type === 'lab'
    ? faction.resources.compute * 0.035 / perks.computeEfficiency + faction.resources.cybersecurity * 0.012 + f.products * 0.75 + leases.reduce((n, l) => n + l.upkeep, 0) + perks.inferenceUpkeep + (f.obligationUntil >= atTurn ? 2 : 0)
    : faction.hardPower * 0.025;
  const agreementUpkeep = activeAgreements(state, faction.id).reduce((sum, a) => sum + (a.kind === 'deployment_pause' ? 0 : a.kind === 'compute_access' && a.targetId === faction.id ? 3 : 2), 0);
  return { income, upkeep, agreementUpkeep, net: income - upkeep - agreementUpkeep, product };
}

export function tickEconomy(state: GameState, faction: FactionState): void {
  const f = ensureCampaignState(state).factions[faction.id];
  for (const project of f.projects.filter(p => p.readyTurn <= state.turn)) {
    applyResourceDelta(faction, { compute: project.compute });
    state.log.push(`${faction.name} completed ${project.compute} owned compute capacity.`);
  }
  f.projects = f.projects.filter(p => p.readyTurn > state.turn);
  for (const lease of f.leases.filter(l => l.endTurn < state.turn)) applyResourceDelta(faction, { compute: -lease.compute });
  f.leases = f.leases.filter(l => l.endTurn >= state.turn);
  const { income, upkeep, agreementUpkeep, net, product } = getEconomyBreakdown(state, faction);
  f.netIncome = Math.round(net * 10) / 10;
  // Treaty payments are deducted by tickAgreements, where defaults are resolved.
  applyResourceDelta(faction, { capital: income - upkeep });
  // Governments turn the products slot (diplomacy) into influence rather than capital.
  if (product.resource === 'influence') applyResourceDelta(faction, { influence: product.amount });
  f.runway = f.netIncome < 0 ? Math.floor(Math.max(0, faction.resources.capital - agreementUpkeep) / -f.netIncome) : null;
  if (faction.resources.capital <= 0 && f.netIncome < 0) {
    for (const lease of f.leases) applyResourceDelta(faction, { compute: -lease.compute });
    f.leases = [];
    applyResourceDelta(faction, { trust: -3 });
    state.log.push(`${faction.name} cannot cover operating costs; rented compute was withdrawn.`);
  }
  // Institutional constraints make faction advantages carry a continuing price.
  if (faction.id === 'us_lab_a' && state.turn - f.lastPublishedTurn >= 4) applyResourceDelta(faction, { trust: -2 });
  if (faction.id === 'us_lab_b' && state.turn >= 6 && state.turn % 4 === 2 && f.products < 2) {
    applyResourceDelta(faction, { capital: -8, trust: -2 });
    state.log.push(`${faction.name}'s investors withheld funding after a missed product milestone.`);
  }
  if (faction.id === 'cn_lab' && f.obligationUntil >= state.turn && bilateralTrust(state, faction.id, 'cn_gov') < 35) {
    applyResourceDelta(faction, { compute: -5 });
    state.log.push(`${faction.name}'s state sponsor restricted infrastructure access.`);
  }
  if (faction.type === 'government' && faction.publicOpinion < 35) applyResourceDelta(faction, { influence: -2 });
}

export function updateSafetyPressure(state: GameState, faction: FactionState): void {
  if (faction.type !== 'lab') return;
  const f = ensureCampaignState(state).factions[faction.id];
  const perks = getResearchPerks(faction);
  const autonomy = faction.unlockedTechs.has('cap_reliable_agent') ? 8 : 0;
  const controls = perks.evaluations * 2 + perks.monitoring * 2 + perks.containment;
  const debt = clamp(faction.capabilityScore + f.products * 5 + autonomy - faction.safetyScore - controls, 0, 100);
  f.safety.debt = Math.round(debt);
  if (debt < 15) { f.safety.stage = 'stable'; f.safety.since = state.turn; return; }
  if (f.safety.stage === 'stable') {
    f.safety.stage = 'warning'; f.safety.since = state.turn;
    state.log.push(`${faction.name}: evaluation coverage is falling behind deployment. Investigate or pause before incidents escalate.`);
    return;
  }
  if (state.turn - f.safety.since >= 2 + Math.min(2, perks.monitoring) && debt >= 25 && state.turn - f.safety.lastIncidentTurn >= 3) {
    const severe = debt >= 45 && f.safety.stage === 'incident';
    f.safety.stage = severe ? 'crisis' : 'incident';
    f.safety.lastIncidentTurn = state.turn;
    f.safety.since = state.turn;
    const damage = 1 - Math.min(0.6, perks.containment * 0.2);
    applyResourceDelta(faction, { capital: (severe ? -12 : -5) * damage, trust: (severe ? -10 : -4) * damage });
    faction.publicOpinion = clamp(faction.publicOpinion - (severe ? 10 : 4) * damage, 0, 100);
    if (severe && f.products > 0) f.products -= 1;
    state.log.push(`${faction.name}: ${severe ? 'a major safety incident forced a product withdrawal' : 'an autonomy incident was contained'}. Safety deficit ${Math.round(debt)}; controls and a safety pause can restore stability.`);
  }
}

export function updateInstitutionalCrisis(state: GameState, faction: FactionState): void {
  const f = ensureCampaignState(state).factions[faction.id];
  const leader = Math.max(...Object.values(state.factions).filter(l => l.type === 'lab').map(l => l.capabilityScore));
  const type = faction.resources.trust < 20 ? 'Public-confidence crisis'
    : faction.type === 'government' && faction.resources.influence < 30 && leader >= 70 ? 'Loss of regulatory authority'
    : faction.type === 'lab' && leader - faction.capabilityScore >= 50 ? 'Competitive restructuring' : null;
  if (!type) { f.crisis = null; return; }
  f.crisis = { type, turns: f.crisis?.type === type ? f.crisis.turns + 1 : 1 };
  applyResourceDelta(faction, { capital: -3 });
  state.log.push(`${faction.name}: ${type}; funding reduced until the underlying condition recovers.`);
}

export function campaignPhase(state: GameState): string {
  const c = ensureCampaignState(state);
  if (Object.values(c.factions).some(f => f.deployment)) return 'Deployment window';
  if (state.turn >= 8 || Object.values(state.factions).some(f => f.unlockedTechs.has('cap_reliable_agent'))) return 'Strategic competition';
  return 'Foundations';
}

export function announceDeployment(state: GameState, factionId: string): boolean {
  const faction = state.factions[factionId];
  if (!faction?.canDeployAgi || faction.type !== 'lab') return false;
  const f = ensureCampaignState(state).factions[factionId];
  if ((f.cooldowns.deploy_agi ?? -1) > state.turn) {
    state.log.push(`${faction.name} cannot announce a new launch before turn ${f.cooldowns.deploy_agi}.`);
    return false;
  }
  if (!f.deployment) {
    f.deployment = { announcedTurn: state.turn, launchTurn: state.turn + 2, status: 'preparing' };
    state.log.push(`${faction.name} announced a deployment window for turn ${state.turn + 2}. Rivals have two quarters to respond.`);
    return false;
  }
  if (state.turn < f.deployment.launchTurn) {
    state.log.push(`${faction.name}'s deployment window opens on turn ${f.deployment.launchTurn}.`);
    return false;
  }
  f.deployment.status = 'launched';
  return true;
}

export function withdrawDeployment(state: GameState, factionId: string): void {
  const f = ensureCampaignState(state).factions[factionId];
  if (f.deployment?.status === 'preparing') {
    f.deployment = null;
    state.log.push(`${state.factions[factionId].name} withdrew its deployment announcement for further safety work.`);
  }
}
