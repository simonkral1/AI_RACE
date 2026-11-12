import type { ActionChoice, FactionState, GameState } from './types.js';
import { applyResourceDelta, applyScoreDelta } from './stats.js';
import { clamp } from './utils.js';
import { getResearchMilestone, getResearchPerks } from './researchStrategy.js';
import { BALANCE } from './constants.js';
import { getObservedFaction, observedCapability } from './intelligence.js';
import { getFreeCompute } from './compute.js';
import { getProductYield } from './posture.js';
import { bandMidpoint, getLaunchRiskBand } from './risk.js';
import type { TrainingRun } from './trainingRuns.js';
import type { Situation } from './adjudication/types.js';
import { contestedMarketAccess, gulfLeaseDiscount, migrateRegions, newRegionState, regionComputeYield, type RegionState } from './regions.js';

export type AgreementKind = 'compute_access' | 'joint_evaluation' | 'deployment_pause' | 'license';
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
  /** License only: last quarter (inclusive) in which the assurance floor is not enforced. */
  graceUntil?: number;
  /** License only: the lab's generation when the grace was last set; a change starts a new grace quarter. */
  generation?: number;
}
/** An injunction a government obtained against a launching lab (spec R5), kept for the control victory and the scripted AI. */
export interface InjunctionRecord { governmentId: string; labId: string; turn: number; until: number; windowTurn: number }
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
  kind: 'compute' | 'chips' | 'market' | 'fab' | 'lithography';
  /** For contested assets, the bloc government it currently leans toward (shown on the map); otherwise its owner. */
  ownerId: string;
  region: string;
  longitude: number;
  latitude: number;
  description: string;
  /** R8: -100 (PRC bloc) to +100 (US bloc). Present on contested assets. */
  alignment?: number;
  contested?: boolean;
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
  /** Fork choices and irreversible bets this faction has taken. Public: any observer may see them. */
  publicResearch: Array<{ betId: string; turn: number }>;
  /** Turn a staged release began (cap_staged_release), cleared at launch. */
  stagedReleaseSince?: number;
  /** R4: the lab milestone run in progress, or null. Locked compute is subtracted by `getFreeCompute`. */
  trainingRun: TrainingRun | null;
  /** Per-faction seed for scripted research choices, drawn once so games differ. */
  researchSeed?: number;
}
export interface CampaignState {
  factions: Record<string, FactionCampaign>;
  agreements: Agreement[];
  intel: Record<string, Record<string, IntelReport>>;
  bilateralTrust: Record<string, number>;
  assets: StrategicAsset[];
  /** R6: lab id -> export controls in force (compute builds and leases yield half until `until`). */
  exportControls: Record<string, { until: number; by: string }>;
  /** R6: PRC state mobilisation; enforced on `posture` when that field exists (see `enforcePostureDirectives`). */
  mobilization: { until: number; by: string; labId: string } | null;
  injunctions: InjunctionRecord[];
  /** R6: government id -> consecutive quarters in which it controlled every lab. */
  controlStreak: Record<string, number>;
  /** R8: contested-region bookkeeping (lean levels, public failures this quarter, move cooldowns, market gates). See regions.ts. */
  regions: RegionState;
  /** GM1: ongoing situations opened by gamemaster rulings (src/core/adjudication/situations.ts). */
  situations: Situation[];
}

export const AGREEMENT_LABELS: Record<AgreementKind, string> = {
  compute_access: 'Compute access and audit',
  joint_evaluation: 'Joint safety evaluation',
  deployment_pause: 'Two-quarter deployment pause',
  license: 'Government license',
};
export const AGREEMENT_TERMS: Record<AgreementKind, string> = {
  compute_access: 'Government supplies 10 compute for 3 quarters. Lab pays 3 capital per quarter, grants inspections and pauses deployment for 2 quarters. Supplier contributes 2 capital per quarter.',
  joint_evaluation: 'Both parties pay 2 capital per quarter for 3 quarters, gain 1 assurance per quarter and exchange verified intelligence. Secret research breaks the agreement.',
  deployment_pause: 'Both parties commit to a 2-quarter deployment pause, gain 1 assurance each quarter and permit inspections. Accelerating development or launching AGI breaks the agreement.',
  license: `A government licenses a lab in its jurisdiction for ${BALANCE.government.license.duration} quarters. The lab gains ${BALANCE.government.license.compute} compute and ${BALANCE.government.license.marketAccess} market access, and must keep assurance at ${BALANCE.government.license.assuranceFloor} or more (${BALANCE.government.license.highGenerationFloor} from generation ${BALANCE.government.license.highGeneration}), with one grace quarter after signing and after each generation change. Falling short after grace, or launching with a risk band midpoint above ${Math.round(BALANCE.government.license.breachMidpoint * 100)}%, breaches it. A launch that holds under a license with a midpoint of ${Math.round(BALANCE.government.license.governedMidpoint * 100)}% or less is a governed transition that the government shares.`,
};

const ASSETS: StrategicAsset[] = [
  { id: 'virginia_compute', name: 'Virginia compute corridor', kind: 'compute', ownerId: 'us_gov', region: 'US', longitude: -78, latitude: 37, description: 'Domestic labs can build secure capacity. Cross-border access requires a compute agreement.' },
  { id: 'shanghai_compute', name: 'Shanghai compute cluster', kind: 'compute', ownerId: 'cn_gov', region: 'CN', longitude: 121, latitude: 31, description: 'State infrastructure backs domestic investment and audited compute agreements.' },
  { id: 'chip_supply', name: 'Advanced chip supply', kind: 'chips', ownerId: 'us_gov', region: 'US', longitude: -122, latitude: 45, description: 'Export controls give the US leverage over foreign labs when influence and hard power support enforcement.' },
  { id: 'us_market', name: 'US deployment market', kind: 'market', ownerId: 'us_gov', region: 'US', longitude: -74, latitude: 41, description: 'Products earn revenue with domestic access or a verified safety agreement.' },
  { id: 'cn_market', name: 'China deployment market', kind: 'market', ownerId: 'cn_gov', region: 'CN', longitude: 116, latitude: 40, description: 'Domestic products have access; foreign labs need a verified safety agreement.' },
  // R8 contested regions: alignment decides who benefits (see regions.ts). `ownerId` follows the lean.
  { id: 'taiwan_fabs', name: 'Taiwan chip fabs', kind: 'fab', ownerId: 'us_gov', region: 'TW', longitude: 121, latitude: 24, description: 'The most advanced chip fabrication in the world. The bloc Taiwan leans toward gets more compute out of every build and lease.', contested: true, alignment: BALANCE.regions.start.taiwan_fabs },
  { id: 'netherlands_litho', name: 'Dutch lithography', kind: 'lithography', ownerId: 'us_gov', region: 'NL', longitude: 5, latitude: 52, description: 'The only machines that print leading-edge chips. Their export rules set how fast each bloc can build compute.', contested: true, alignment: BALANCE.regions.start.netherlands_litho },
  { id: 'gulf_compute', name: 'Gulf sovereign compute', kind: 'compute', ownerId: 'us_gov', region: 'AE', longitude: 54, latitude: 24, description: 'Sovereign data centres with spare capacity. The bloc the Gulf leans toward leases it for 2 less capital per quarter.', contested: true, alignment: BALANCE.regions.start.gulf_compute },
  { id: 'eu_market', name: 'EU market', kind: 'market', ownerId: 'us_gov', region: 'EU', longitude: 10, latitude: 50, description: 'A large regulated market. Labs from the bloc it leans toward, or licensed labs, earn deployment revenue here.', contested: true, alignment: BALANCE.regions.start.eu_market },
  { id: 'india_market', name: 'Indian market', kind: 'market', ownerId: 'cn_gov', region: 'IN', longitude: 78, latitude: 21, description: 'The fastest-growing user base. It counts as a market for the bloc it leans toward, or for licensed labs.', contested: true, alignment: BALANCE.regions.start.india_market },
];
export const homeGovernment = (id: string): string => id.startsWith('cn_') ? 'cn_gov' : 'us_gov';
const pairKey = (a: string, b: string): string => [a, b].sort().join(':');
export const agreementDuration = (kind: AgreementKind): number => kind === 'license' ? BALANCE.government.license.duration : kind === 'deployment_pause' ? 2 : 3;

const milestoneGeneration = (faction: FactionState): number => faction.type === 'lab' ? getResearchMilestone(faction).index : 0;

/** Capital a faction pays per quarter for an agreement, after research-bet changes (never below 0). */
export function agreementCostFor(state: GameState, agreement: Agreement, factionId: string): number {
  if (agreement.kind === 'deployment_pause' || agreement.kind === 'license') return 0;
  const faction = state.factions[factionId];
  if (!faction) return 0;
  const base = agreement.kind === 'compute_access' && agreement.targetId === factionId ? 3 : 2;
  const perks = getResearchPerks(faction);
  const other = agreement.proposerId === factionId ? agreement.targetId : agreement.proposerId;
  const foreign = homeGovernment(other) !== homeGovernment(factionId);
  return Math.max(0, base + perks.agreementUpkeepDelta + (foreign ? perks.foreignAgreementUpkeepDelta : 0));
}

/** True while a staged release (cap_staged_release) is live for this lab: from its start until it launches. */
export function stagedReleaseLive(state: GameState, factionId: string): boolean {
  const f = ensureCampaignState(state).factions[factionId];
  return f?.stagedReleaseSince !== undefined && f.deployment?.status !== 'launched' && getResearchPerks(state.factions[factionId]).stagedRelease;
}

export function ensureCampaignState(state: GameState): CampaignState {
  state.campaign ??= { factions: {}, agreements: [], intel: {}, bilateralTrust: {}, assets: ASSETS.map(a => ({ ...a })), exportControls: {}, mobilization: null, injunctions: [], controlStreak: {}, regions: newRegionState(), situations: [] };
  const campaign = state.campaign;
  // Saves written before the government package lack these.
  campaign.exportControls ??= {};
  campaign.mobilization ??= null;
  campaign.injunctions ??= [];
  campaign.controlStreak ??= {};
  campaign.situations ??= [];
  // Saves written before the contested regions lack their assets and bookkeeping.
  if (!campaign.regions) migrateRegions(campaign, ASSETS);
  for (const id of Object.keys(state.factions)) {
    campaign.factions[id] ??= {
      projects: [], leases: [], products: 0, netIncome: 0, runway: null, cooldowns: {}, deployment: null,
      safety: { debt: 0, stage: 'stable', since: state.turn, lastIncidentTurn: -10 }, crisis: null,
      obligationUntil: -1, auditUntil: -1, regulatoryCoverage: {}, lastPublishedTurn: 0, lastIncidentResponse: -1,
      riskBias: 0, assuranceGeneration: milestoneGeneration(state.factions[id]),
      researchOutput: { capability: 0, safety: 0 }, publicResearch: [], trainingRun: null,
    };
    // Saves written before training runs have no run.
    campaign.factions[id].trainingRun ??= null;
    // Saves written before the launch-risk model have neither field.
    campaign.factions[id].riskBias ??= 0;
    campaign.factions[id].assuranceGeneration ??= milestoneGeneration(state.factions[id]);
    campaign.factions[id].researchOutput ??= { capability: 0, safety: 0 };
    campaign.factions[id].publicResearch ??= [];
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
  if (kind === 'license' && (state.factions[proposerId].type !== 'government' || state.factions[targetId].type !== 'lab' || !canRegulate(state, proposerId, targetId))) return null;
  // Only labs that have invested in evaluations (safe_evals_1) can be licensed.
  if (kind === 'license' && !getResearchPerks(state.factions[targetId]).licenceEligible) return null;
  const campaign = ensureCampaignState(state);
  if (kind === 'license' && campaign.agreements.some(a => a.kind === 'license' && a.targetId === targetId && (a.status === 'offered' || a.status === 'active'))) return null;
  if (campaign.agreements.some(a => a.kind === kind && pairKey(a.proposerId, a.targetId) === pairKey(proposerId, targetId) && (a.status === 'offered' || a.status === 'active'))) return null;
  if (campaign.agreements.filter(a => a.proposerId === proposerId && a.offeredTurn === state.turn).length >= 2) return null;
  const agreement: Agreement = { id: `agreement-${state.turn}-${campaign.agreements.length}`, kind, proposerId, targetId, offeredTurn: state.turn, startTurn: state.turn, endTurn: state.turn + agreementDuration(kind), status: 'offered', grantedCompute: 0 };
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
    agreement.endTurn = state.turn + agreementDuration(agreement.kind);
    if (agreement.kind === 'license') {
      const lab = state.factions[agreement.targetId];
      agreement.grantedCompute = Math.min(BALANCE.government.license.compute, 100 - lab.resources.compute);
      applyResourceDelta(lab, { compute: agreement.grantedCompute });
      agreement.generation = milestoneGeneration(lab);
      agreement.graceUntil = state.turn + BALANCE.government.license.graceQuarters;
    }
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

/** The active license a lab holds, if any. */
export const activeLicense = (state: GameState, labId: string): Agreement | undefined =>
  activeAgreements(state, labId).find(a => a.kind === 'license' && a.targetId === labId);

/** Assurance a licensed lab must keep: 60, or 75 from generation 3, plus the issuing government's Oversight floor. */
export const licenseFloor = (lab: FactionState, governmentId?: string, state?: GameState): number => {
  const L = BALANCE.government.license;
  const base = milestoneGeneration(lab) >= L.highGeneration ? L.highGenerationFloor : L.assuranceFloor;
  const gov = governmentId && state ? state.factions[governmentId] : undefined;
  return base + (gov ? getResearchPerks(gov).licenceFloorDelta : 0);
};

/**
 * Scripted lab decision on a license offer. The lab signs when the compute and market access are worth the
 * assurance floor to it, it trusts the licensing government, and it is not about to launch above the breach line.
 */
function shouldAcceptLicense(state: GameState, agreement: Agreement): boolean {
  const L = BALANCE.government.license;
  const lab = state.factions[agreement.targetId];
  const faction = ensureCampaignState(state).factions[lab.id];
  const domestic = homeGovernment(lab.id) === agreement.proposerId;
  // Light touch (government perk): labs accept more readily.
  const bonus = state.factions[agreement.proposerId] ? getResearchPerks(state.factions[agreement.proposerId]).licenceAcceptanceBonus : 0;
  const A = BALANCE.bets.licenceAcceptance;
  if (bilateralTrust(state, agreement.proposerId, lab.id) < (domestic ? L.aiAcceptTrust : L.aiAcceptForeignTrust) - bonus * A.trustPerBonus) return false;
  if (faction.deployment && bandMidpoint(getLaunchRiskBand(state, lab.id)) > L.breachMidpoint) return false;
  const shortfall = Math.max(0, licenseFloor(lab, agreement.proposerId, state) - lab.safetyScore);
  if (shortfall > L.aiAcceptAssuranceMargin) return false;
  const gain = bonus * A.gainPerBonus + (lab.resources.compute <= 100 - L.compute ? L.compute * 0.5 : 0) + (marketAccess(state, lab.id) < 2 ? 4 : 1.5);
  const cost = shortfall * 0.5 + 1;
  return gain >= cost;
}

export function shouldAcceptAgreement(state: GameState, agreement: Agreement): boolean {
  const target = state.factions[agreement.targetId];
  const faction = ensureCampaignState(state).factions[agreement.targetId];
  if (agreement.kind === 'license') return !!target && shouldAcceptLicense(state, agreement);
  if (!target || bilateralTrust(state, agreement.proposerId, target.id) < 30) return false;
  if (faction.deployment && faction.deployment.launchTurn <= state.turn + 2 && agreement.kind !== 'joint_evaluation') return false;
  return target.resources.capital >= (agreement.kind === 'deployment_pause' ? 0 : 8);
}

/**
 * Scripted governments offer licenses: domestic labs early, foreign labs once bilateral trust allows.
 * A refused or expired offer is not repeated for a few quarters.
 */
function offerLicenses(state: GameState, playerId?: string): void {
  const L = BALANCE.government.license;
  const campaign = ensureCampaignState(state);
  if (state.turn < L.aiOfferFromTurn) return;
  for (const gov of Object.values(state.factions).filter(f => f.type === 'government' && f.id !== playerId)) {
    const labList = Object.values(state.factions).filter(f => f.type === 'lab').sort((a, b) => Number(homeGovernment(b.id) === gov.id) - Number(homeGovernment(a.id) === gov.id));
    for (const lab of labList) {
      if (homeGovernment(lab.id) !== gov.id && bilateralTrust(state, gov.id, lab.id) < L.aiForeignOfferTrust) continue;
      if (campaign.agreements.some(a => a.kind === 'license' && a.targetId === lab.id && (a.status === 'offered' || a.status === 'active'))) continue;
      if (campaign.agreements.some(a => a.kind === 'license' && a.proposerId === gov.id && a.targetId === lab.id && (a.status === 'declined' || a.status === 'expired') && state.turn - a.offeredTurn < L.aiReofferAfter)) continue;
      const offer = proposeAgreement(state, gov.id, lab.id, 'license');
      if (offer && lab.id !== playerId) respondToAgreement(state, offer.id, lab.id, shouldAcceptAgreement(state, offer));
    }
  }
}

/** `agentsDecide`: agents make and answer every AI offer (before the quarter resolves), so the scripted proposals and answers below are off. Stale offers still expire. */
export interface DiplomacyOptions { agentsDecide?: boolean }

export function runCampaignDiplomacy(state: GameState, playerId?: string, options: DiplomacyOptions = {}): void {
  const campaign = ensureCampaignState(state);
  for (const offer of campaign.agreements.filter(a => a.status === 'offered')) {
    if (state.turn - offer.offeredTurn > 2) { offer.status = 'expired'; continue; }
    if (!options.agentsDecide && offer.targetId !== playerId) respondToAgreement(state, offer.id, offer.targetId, shouldAcceptAgreement(state, offer));
  }
  if (options.agentsDecide) return;
  offerLicenses(state, playerId);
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

export function endAgreement(state: GameState, a: Agreement, status: 'breached' | 'expired', offender?: string): void {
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
    const costs = participants.map((f) => agreementCostFor(state, agreement, f.id));
    if (agreement.kind === 'license') {
      // The assurance floor binds after the grace quarter; a new generation restarts the grace.
      const lab = state.factions[agreement.targetId];
      const generation = milestoneGeneration(lab);
      if (agreement.generation !== undefined && generation !== agreement.generation) {
        agreement.generation = generation;
        agreement.graceUntil = Math.max(agreement.graceUntil ?? -1, state.turn + BALANCE.government.license.graceQuarters - 1);
      }
      const floor = licenseFloor(lab, agreement.proposerId, state);
      if (lab.safetyScore < floor && state.turn > (agreement.graceUntil ?? -1)) {
        state.log.push(`${lab.name}'s assurance (${Math.round(lab.safetyScore)}) fell below its license floor of ${floor}.`);
        endAgreement(state, agreement, 'breached', lab.id);
      } else {
        // Inspection-grade intel on licensed labs is the Oversight bet's perk (gov_oversight_1).
        if (getResearchPerks(state.factions[agreement.proposerId]).inspectionIntelOnLicensed) recordIntelligence(state, agreement.proposerId, lab.id, 'inspection');
        changeBilateralTrust(state, agreement.proposerId, lab.id, 2);
      }
      continue;
    }
    const insolvent = participants.find((f, i) => f.resources.capital < costs[i]);
    if (insolvent) { endAgreement(state, agreement, 'breached', insolvent.id); continue; }
    participants.forEach((f, i) => {
      applyResourceDelta(f, { capital: -costs[i] });
      applyScoreDelta(f, 'safetyScore', BALANCE.risk.faucets.agreementAssurancePerQuarter * (agreement.kind === 'joint_evaluation' ? getResearchPerks(f).jointEvalMult : 1));
      recordIntelligence(state, f.id, participants[1 - i].id, 'inspection');
    });
    changeBilateralTrust(state, agreement.proposerId, agreement.targetId, 2);
  }
}

export function marketAccess(state: GameState, factionId: string): number {
  const campaign = ensureCampaignState(state);
  // A foreign market counts only for a lab that has earned foreign-market eligibility (Evaluations I) and has a joint evaluation with its owner.
  const foreignOk = !!state.factions[factionId] && getResearchPerks(state.factions[factionId]).foreignMarketEligible;
  const markets = campaign.assets.filter(a => a.kind === 'market' && !a.contested && (a.ownerId === homeGovernment(factionId) || (foreignOk && activeAgreements(state, factionId).some(g => g.kind === 'joint_evaluation' && [g.proposerId, g.targetId].includes(a.ownerId))))).length;
  // Contested markets (EU, India) count when aligned to the lab's bloc or under a licence (regions.ts).
  return markets + contestedMarketAccess(state, factionId) + (activeLicense(state, factionId) ? BALANCE.government.license.marketAccess : 0);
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
  const staged = faction.type === 'lab' && stagedReleaseIncomeActive(state, faction.id, atTurn) ? BALANCE.bets.stagedRelease.incomePerQuarter : 0;
  const E = BALANCE.economy;
  const income = (faction.type === 'lab'
    ? E.labBaseIncome + faction.resources.trust * E.labTrustIncome + f.products * (E.productIncome + marketAccess(state, faction.id) + perks.productIncomePerProduct) * perks.productIncomeMult + staged
    : E.govBaseIncome + faction.resources.influence * E.govInfluenceIncome) + (product.resource === 'capital' ? product.amount : 0);
  // Owned compute costs more per unit the more of it a lab runs (R4): locked compute still has to be paid for.
  const computeUpkeep = Math.pow(Math.max(0, faction.resources.compute), E.computeUpkeepExponent) * E.computeUpkeepCoefficient * perks.computeUpkeepMult;
  const upkeep = (faction.type === 'lab'
    ? computeUpkeep + faction.resources.cybersecurity * E.cybersecurityUpkeep + f.products * E.productUpkeep + leases.reduce((n, l) => n + Math.max(0, l.upkeep - gulfLeaseDiscount(state, faction.id)), 0) + (f.obligationUntil >= atTurn ? 2 : 0)
    : faction.hardPower * E.hardPowerUpkeep) + perks.upkeepPerQuarter;
  const agreementUpkeep = activeAgreements(state, faction.id).reduce((sum, a) => sum + agreementCostFor(state, a, faction.id), 0);
  return { income, upkeep, agreementUpkeep, net: income - upkeep - agreementUpkeep, product };
}

/** The two quarters after a staged release begins pay extra product income. */
function stagedReleaseIncomeActive(state: GameState, factionId: string, atTurn: number): boolean {
  const since = ensureCampaignState(state).factions[factionId]?.stagedReleaseSince;
  return since !== undefined && stagedReleaseLive(state, factionId) && atTurn > since && atTurn <= since + BALANCE.bets.stagedRelease.quarters;
}

export function tickEconomy(state: GameState, faction: FactionState): void {
  const f = ensureCampaignState(state).factions[faction.id];
  for (const project of f.projects.filter(p => p.readyTurn <= state.turn)) {
    const yielded = Math.round(project.compute * exportControlYield(state, faction.id) * regionComputeYield(state, faction.id) * getResearchPerks(faction).computeBuildYieldMult * 10) / 10;
    applyResourceDelta(faction, { compute: yielded });
    state.log.push(`${faction.name} completed ${yielded} owned compute capacity${exportControlYield(state, faction.id) < 1 ? ' (halved by export controls)' : yielded < project.compute ? ' (reduced by chip-supply alignment)' : ''}.`);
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
  const perkInfluence = getResearchPerks(faction).influencePerQuarter;
  if (perkInfluence) applyResourceDelta(faction, { influence: perkInfluence });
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
  // Trust and influence erode toward an anchor (BALANCE.economy), so neither piles up to 100.
  const E = BALANCE.economy;
  applyResourceDelta(faction, {
    trust: -Math.max(0, faction.resources.trust - E.trustAnchor) * E.trustDrift,
    influence: -Math.max(0, faction.resources.influence - E.influenceAnchor) * E.influenceDrift,
    cybersecurity: -Math.max(0, faction.resources.cybersecurity - E.cyberAnchor) * E.cyberDrift,
  });
}

/**
 * The pre-AGI safety-deficit ladder. The deficit is capability and product exposure beyond assurance, plus the
 * research-bet `safetyDeficitDelta`. An eligible quarter becomes an incident with probability
 * `BALANCE.bets.incidentBaseChance * incidentChanceMult` (capped at 1); without an `rng` it always does.
 */
export function updateSafetyPressure(state: GameState, faction: FactionState, rng?: () => number): void {
  if (faction.type !== 'lab') return;
  const f = ensureCampaignState(state).factions[faction.id];
  const perks = getResearchPerks(faction);
  const autonomy = faction.unlockedTechs.has('cap_reliable_agent') ? 8 : 0;
  const debt = clamp(faction.capabilityScore + f.products * 5 + autonomy - faction.safetyScore + perks.safetyDeficitDelta, 0, 100);
  f.safety.debt = Math.round(debt);
  if (debt < 15) { f.safety.stage = 'stable'; f.safety.since = state.turn; return; }
  if (f.safety.stage === 'stable') {
    f.safety.stage = 'warning'; f.safety.since = state.turn;
    state.log.push(`${faction.name}: evaluation coverage is falling behind deployment. Investigate or pause before incidents escalate.`);
    return;
  }
  const chance = Math.min(1, BALANCE.bets.incidentBaseChance * perks.incidentChanceMult);
  if (state.turn - f.safety.since >= 2 && debt >= 25 && state.turn - f.safety.lastIncidentTurn >= 3 && (!rng || rng() < chance)) {
    const severe = debt >= 45 && f.safety.stage === 'incident';
    f.safety.stage = severe ? 'crisis' : 'incident';
    f.safety.lastIncidentTurn = state.turn;
    f.safety.since = state.turn;
    const damage = perks.incidentDamageMult;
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

// ---------------------------------------------------------------------------
// R6 governments: export controls, state mobilisation, injunction records, control streaks
// ---------------------------------------------------------------------------

/** Share of compute a lab's builds and leases yield: halved while export controls are in force. */
export function exportControlYield(state: GameState, labId: string): number {
  const control = ensureCampaignState(state).exportControls[labId];
  return control && control.until >= state.turn ? BALANCE.government.exportControls.yield : 1;
}

export const exportControlsActive = (state: GameState, labId: string): boolean => exportControlYield(state, labId) < 1;

export const ownsChipAsset = (state: GameState, governmentId: string): boolean =>
  ensureCampaignState(state).assets.some(a => a.kind === 'chips' && a.ownerId === governmentId);

export function applyExportControls(state: GameState, governmentId: string, labId: string): void {
  const E = BALANCE.government.exportControls;
  const quarters = E.quarters + getResearchPerks(state.factions[governmentId]).exportControlDurationDelta;
  ensureCampaignState(state).exportControls[labId] = { until: state.turn + quarters, by: governmentId };
  const key = [governmentId, labId].sort().join(':');
  state.tensions.set(key, clamp((state.tensions.get(key) ?? 0) + E.tension, 0, 100));
  state.log.push(`${state.factions[governmentId].name} imposed export controls on ${state.factions[labId].name}: its compute builds and leases yield half for ${quarters} quarters.`);
}

type PostureLike = Record<'capability' | 'safety' | 'products', number>;

/**
 * Force posture floors set by directives. The posture mechanic (`FactionState.posture`) is added by another
 * package; while the field does not exist this does nothing. Called at the start of each quarter and when a directive is issued.
 */
export function enforcePostureDirectives(state: GameState): void {
  const mobilization = ensureCampaignState(state).mobilization;
  if (!mobilization || mobilization.until < state.turn) return;
  const posture = (state.factions[mobilization.labId] as { posture?: PostureLike } | undefined)?.posture;
  if (!posture || typeof posture.capability !== 'number') return;
  const floor = BALANCE.government.mobilization.minCapability;
  if (posture.capability >= floor) return;
  const rest = posture.safety + posture.products;
  const safety = rest > 0 ? Math.round(posture.safety / rest * (100 - floor)) : Math.round((100 - floor) / 2);
  posture.capability = floor;
  posture.safety = safety;
  posture.products = 100 - floor - safety;
}

export function activateMobilization(state: GameState, governmentId: string, labId: string): void {
  const M = BALANCE.government.mobilization;
  const lab = state.factions[labId];
  applyResourceDelta(lab, { compute: M.compute });
  state.factions[governmentId].publicOpinion = clamp(state.factions[governmentId].publicOpinion + M.publicOpinion, 0, 100);
  ensureCampaignState(state).mobilization = { until: state.turn + M.quarters, by: governmentId, labId };
  enforcePostureDirectives(state);
  state.log.push(`${state.factions[governmentId].name} ordered state mobilisation: ${lab.name} gained ${M.compute} compute and must hold at least ${M.minCapability} capability posture for ${M.quarters} quarters.`);
}

export function recordInjunction(state: GameState, governmentId: string, labId: string, windowTurn: number, until: number): void {
  ensureCampaignState(state).injunctions.push({ governmentId, labId, turn: state.turn, until, windowTurn });
}

/** Whether `governmentId` has already obtained an injunction against this lab's current deployment window. */
export const injunctionFiledForWindow = (state: GameState, governmentId: string, labId: string): boolean => {
  const window = ensureCampaignState(state).factions[labId]?.deployment;
  return !!window && ensureCampaignState(state).injunctions.some(i => i.governmentId === governmentId && i.labId === labId && i.windowTurn === window.announcedTurn);
};

/** Labs a government holds under consented or court-ordered authority: an active license from it, or an injunction it imposed. */
export function labsControlledBy(state: GameState, governmentId: string): string[] {
  const campaign = ensureCampaignState(state);
  return Object.values(state.factions).filter(f => f.type === 'lab').map(f => f.id).filter(labId =>
    activeAgreements(state, labId).some(a => a.kind === 'license' && a.proposerId === governmentId && a.targetId === labId)
    || campaign.injunctions.some(i => i.governmentId === governmentId && i.labId === labId && i.until >= state.turn));
}

/** Advance each government's consecutive-quarters-of-control counter. Called once per quarter. */
export function updateControlStreaks(state: GameState): void {
  const campaign = ensureCampaignState(state);
  const total = Object.values(state.factions).filter(f => f.type === 'lab').length;
  for (const gov of Object.values(state.factions).filter(f => f.type === 'government')) {
    campaign.controlStreak[gov.id] = total > 0 && labsControlledBy(state, gov.id).length === total ? (campaign.controlStreak[gov.id] ?? 0) + 1 : 0;
  }
}
export const controlStreak = (state: GameState, governmentId: string): number => ensureCampaignState(state).controlStreak[governmentId] ?? 0;

/** Record a license breach caused by launching above the breach midpoint. Returns true when a license was breached. */
export function breachLicenseOnLaunch(state: GameState, labId: string, midpoint: number): boolean {
  const license = activeLicense(state, labId);
  if (!license || midpoint <= BALANCE.government.license.breachMidpoint) return false;
  state.log.push(`${state.factions[labId].name} launched with a risk band midpoint of ${Math.round(midpoint * 100)}%, above its license limit of ${Math.round(BALANCE.government.license.breachMidpoint * 100)}%.`);
  endAgreement(state, license, 'breached', labId);
  return true;
}
