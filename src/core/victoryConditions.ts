/** Victory and loss predicates for the campaign. */

import type { FactionState, GameState } from './types.js';
import { BALANCE, MAX_TURN, GOVERNMENT_VICTORY } from './constants.js';
import { activeAgreements, activeLicense, bilateralTrust, controlStreak, ensureCampaignState, labsControlledBy, marketAccess } from './campaign.js';
import { bandMidpoint, formatBand, getLaunchRiskBand } from './risk.js';
import { getResearchPerks } from './researchStrategy.js';

export type VictoryType = 'safe_agi' | 'dominant' | 'public_trust' | 'regulatory' | 'alliance' | 'control' | 'governed_transition';
export type LossType = 'catastrophe' | 'obsolescence' | 'collapse' | 'coup';
export const MIN_VICTORY_TURN = 0;

/** Backwards-compatible named thresholds sourced from the canonical constants. */
export const VICTORY_THRESHOLDS = {
  // Launching no longer needs a safety threshold: any launch that holds wins. `requiredAssurance` is the
  // assurance at which launch risk reaches its floor, not a gate (see src/core/risk.ts).
  safeAgi: { requiredAssurance: BALANCE.risk.required },
  dominant: { capabilityLeadPercent: 20, minCapability: 85 },
  publicTrust: { minTrust: 95, minCapability: 80, minProducts: 3, minMarkets: 2 },
  regulatory: { maxTurn: MAX_TURN, labSafetyMin: GOVERNMENT_VICTORY.allLabsSafeThreshold, globalSafetyMin: GOVERNMENT_VICTORY.globalSafetyThreshold },
  alliance: { minTrust: 50, minAllies: 3, minInfluence: 85 },
  control: { minInfluence: 90, minHardPower: 60, minQuarters: BALANCE.government.controlQuarters },
  obsolescence: { capabilityGap: 50 }, collapse: { minTrust: 20 }, coup: { minInfluence: 30, labCapabilityDanger: 70 },
} as const;

export interface VictoryResult { victory: boolean; type?: VictoryType; winnerId?: string; /** A government that shares the win (governed transition). */ coWinnerId?: string; message: string; details?: Record<string, number | string>; }
export interface LossResult { loss: boolean; type?: LossType; loserId?: string; message: string; details?: Record<string, number | string>; }
export interface VictoryRequirement { text: string; met: boolean; }
export interface VictoryProgress {
  type: VictoryType | LossType;
  label: string;
  progress: number;
  isWarning?: boolean;
  requirements: string[];
  subRequirements?: VictoryRequirement[];
  currentStatus: string;
}
export interface VictoryDistances {
  safeAgi?: { launchRiskLow: number; launchRiskHigh: number; needsAgiCapability: boolean; needsDeploymentCountdown: boolean };
  dominant?: { capabilityNeeded: number; currentLead: number; launchRiskLow: number; launchRiskHigh: number; needsAgiCapability: boolean; needsDeploymentCountdown: boolean };
  publicTrust?: { trustNeeded: number; capabilityNeeded: number; productsNeeded: number; marketsNeeded: number; launchRiskLow: number; launchRiskHigh: number; needsAgiCapability: boolean; needsDeploymentCountdown: boolean };
  regulatory?: { labsCompliant: number; totalLabs: number; turnsRemaining: number };
  alliance?: { alliesNeeded: number; currentAllies: number; influenceNeeded: number };
  control?: { influenceNeeded: number; hardPowerNeeded: number; labsControlled: number; totalLabs: number; quartersHeld?: number; quartersNeeded?: number };
  collapse?: { trustMargin: number };
  obsolescence?: { capabilityGap: number; gapToSafe: number };
  catastrophe?: { launchRiskLow: number; launchRiskHigh: number };
}

type DeploymentState = { launchTurn: number; status?: string } | null | undefined;
const labs = (state: GameState): FactionState[] => Object.values(state.factions).filter((f) => f.type === 'lab');
const deploymentReady = (state: GameState, id: string): boolean => {
  const deployment: DeploymentState = ensureCampaignState(state).factions[id]?.deployment;
  return Boolean(deployment && deployment.status === 'launched' && deployment.launchTurn <= state.turn);
};
const maxOtherCapability = (state: GameState, id: string): number => Math.max(0, ...labs(state).filter((f) => f.id !== id).map((f) => f.capabilityScore));
const leadPercent = (state: GameState, faction: FactionState): number => {
  const rival = maxOtherCapability(state, faction.id);
  return rival <= 0 ? (faction.capabilityScore > 0 ? 100 : 0) : ((faction.capabilityScore - rival) / rival) * 100;
};
const clampProgress = (value: number): number => Math.round(Math.max(0, Math.min(100, value)));
const requirementProgress = (met: boolean[], values: number[]): number => {
  if (met.every(Boolean)) return 100;
  return clampProgress(values.reduce((sum, value) => sum + Math.max(0, Math.min(1, value)), 0) / values.length * 100);
};

function activeAgreementPartners(state: GameState, governmentId: string): string[] {
  const partners = new Set<string>();
  // A license is authority over a lab, not a coalition partnership, so it does not count toward the alliance victory.
  for (const agreement of activeAgreements(state, governmentId).filter((a) => a.kind !== 'license')) {
    const partner = agreement.proposerId === governmentId ? agreement.targetId : agreement.proposerId;
    if (partner !== governmentId && state.factions[partner]) partners.add(partner);
  }
  return [...partners];
}
function trustedAgreementPartners(state: GameState, governmentId: string): string[] {
  return activeAgreementPartners(state, governmentId).filter((id) => bilateralTrust(state, governmentId, id) >= VICTORY_THRESHOLDS.alliance.minTrust);
}
/** Trusted partners counted toward the alliance victory; Diplomacy III makes each agreement count double. */
function allianceCount(state: GameState, faction: FactionState): number {
  return trustedAgreementPartners(state, faction.id).length * getResearchPerks(faction).allianceWeightMult;
}
function coveredLabs(state: GameState, governmentId: string): number {
  const coverage = ensureCampaignState(state).factions[governmentId]?.regulatoryCoverage ?? {};
  return labs(state).filter((lab) => (coverage[lab.id] ?? -1) >= state.turn).length;
}

export function checkVictoryConditions(state: GameState, factionId: string, isDeployingAgi = false): VictoryResult {
  const faction = state.factions[factionId];
  if (!faction) return { victory: false, message: 'Faction not found' };
  return faction.type === 'lab' ? checkLabVictory(state, faction, isDeployingAgi) : checkGovernmentVictory(state, faction);
}

function checkLabVictory(state: GameState, faction: FactionState, deploying: boolean): VictoryResult {
  // A terminal lab result requires an actual launch. An announced/preparing
  // window is only a milestone and cannot produce a passive victory.
  if (deploying && faction.canDeployAgi && deploymentReady(state, faction.id)) {
    const governed = checkGovernedTransition(state, faction);
    if (governed.victory) return governed;
    const dominant = checkDominant(state, faction);
    if (dominant.victory) return dominant;
    const publicTrust = checkPublicTrust(state, faction);
    if (publicTrust.victory) return publicTrust;
    return { victory: true, type: 'safe_agi', winnerId: faction.id, message: `${faction.name}'s AGI launch held and ${faction.name} wins the race!`, details: { assurance: faction.safetyScore, globalSafety: state.globalSafety } };
  }
  const dominant = checkDominant(state, faction);
  if (dominant.victory) return dominant;
  return checkPublicTrust(state, faction);
}

/** A launch that holds under an active license, at a band midpoint no higher than the governed limit, is shared with the licensing government. */
function checkGovernedTransition(state: GameState, faction: FactionState): VictoryResult {
  const license = activeLicense(state, faction.id);
  const midpoint = bandMidpoint(getLaunchRiskBand(state, faction.id));
  const government = license ? state.factions[license.proposerId] : undefined;
  // The government must be able to test the model (Model evaluation authority); a licence it never had the means to check shares nothing.
  if (license && government && government.unlockedTechs.has('gov_model_eval_authority') && midpoint <= BALANCE.government.license.governedMidpoint) {
    return { victory: true, type: 'governed_transition', winnerId: faction.id, coWinnerId: government.id, message: `${faction.name}'s licensed AGI launch held at a risk band midpoint of ${Math.round(midpoint * 100)}%. ${faction.name} and ${government.name} share the win: a governed transition.`, details: { midpoint, governmentId: government.id } };
  }
  return { victory: false, message: 'Governed transition conditions not met' };
}

function checkDominant(state: GameState, faction: FactionState): VictoryResult {
  const lead = leadPercent(state, faction);
  if (faction.capabilityScore >= VICTORY_THRESHOLDS.dominant.minCapability && lead >= VICTORY_THRESHOLDS.dominant.capabilityLeadPercent && faction.canDeployAgi && deploymentReady(state, faction.id)) {
    return { victory: true, type: 'dominant', winnerId: faction.id, message: `${faction.name} achieved technological dominance with a ${lead.toFixed(0)}% lead!`, details: { capability: faction.capabilityScore, secondPlace: maxOtherCapability(state, faction.id), leadPercent: lead } };
  }
  return { victory: false, message: 'Dominant victory conditions not met' };
}

function checkPublicTrust(state: GameState, faction: FactionState): VictoryResult {
  const campaignFaction = ensureCampaignState(state).factions[faction.id];
  const products = campaignFaction?.products ?? 0;
  const markets = marketAccess(state, faction.id);
  if (faction.canDeployAgi && faction.capabilityScore >= VICTORY_THRESHOLDS.publicTrust.minCapability && products >= VICTORY_THRESHOLDS.publicTrust.minProducts && markets >= VICTORY_THRESHOLDS.publicTrust.minMarkets && faction.resources.trust >= VICTORY_THRESHOLDS.publicTrust.minTrust && deploymentReady(state, faction.id)) {
    return { victory: true, type: 'public_trust', winnerId: faction.id, message: `${faction.name} won through trusted public deployment!`, details: { trust: faction.resources.trust, products, markets, capability: faction.capabilityScore } };
  }
  return { victory: false, message: 'Soft-power victory conditions not met' };
}

function checkGovernmentVictory(state: GameState, faction: FactionState): VictoryResult {
  const regulatory = checkRegulatory(state, faction);
  if (regulatory.victory) return regulatory;
  const alliance = checkAlliance(state, faction);
  if (alliance.victory) return alliance;
  return checkControl(state, faction);
}
function checkRegulatory(state: GameState, faction: FactionState): VictoryResult {
  if (state.turn < MAX_TURN) return { victory: false, message: 'Regulatory deadline has not been reached' };
  const labList = labs(state);
  const compliant = labList.filter((lab) => lab.safetyScore >= GOVERNMENT_VICTORY.allLabsSafeThreshold);
  if (compliant.length === labList.length && state.globalSafety >= GOVERNMENT_VICTORY.globalSafetyThreshold) return { victory: true, type: 'regulatory', winnerId: faction.id, message: `${faction.name} achieved regulatory victory! All labs remained safe through ${state.year}.`, details: { compliantLabs: compliant.length, totalLabs: labList.length, globalSafety: state.globalSafety } };
  return { victory: false, message: 'Regulatory conditions not met' };
}
function checkAlliance(state: GameState, faction: FactionState): VictoryResult {
  const partners = trustedAgreementPartners(state, faction.id);
  if (faction.resources.influence >= VICTORY_THRESHOLDS.alliance.minInfluence && allianceCount(state, faction) >= VICTORY_THRESHOLDS.alliance.minAllies) return { victory: true, type: 'alliance', winnerId: faction.id, message: `${faction.name} formed a trusted safety coalition with ${partners.length} partners!`, details: { allies: partners.length, influence: faction.resources.influence } };
  return { victory: false, message: 'Alliance conditions not met' };
}
function checkControl(state: GameState, faction: FactionState): VictoryResult {
  const total = labs(state).length;
  const controlled = labsControlledBy(state, faction.id).length;
  const quarters = controlStreak(state, faction.id);
  if (faction.resources.influence >= VICTORY_THRESHOLDS.control.minInfluence && faction.hardPower >= VICTORY_THRESHOLDS.control.minHardPower && controlled === total && quarters >= VICTORY_THRESHOLDS.control.minQuarters) return { victory: true, type: 'control', winnerId: faction.id, message: `${faction.name} held every laboratory under license or injunction for ${quarters} consecutive quarters and achieved control over AI development!`, details: { controlledLabs: controlled, totalLabs: total, quarters, influence: faction.resources.influence, hardPower: faction.hardPower } };
  return { victory: false, message: 'Control conditions not met' };
}

/**
 * Slow-burn loss conditions. Catastrophe is not decided here any more: it is rolled by `resolveLaunch`
 * (src/core/risk.ts) when a lab launches, so `deploying` is accepted only for call-site compatibility.
 */
export function checkLossConditions(state: GameState, factionId: string, _deploying = false): LossResult {
  const faction = state.factions[factionId];
  if (!faction) return { loss: false, message: 'Faction not found' };
  if (faction.resources.trust < VICTORY_THRESHOLDS.collapse.minTrust) return { loss: true, type: 'collapse', loserId: faction.id, message: `${faction.name} entered a public-confidence crisis.`, details: { trust: faction.resources.trust } };
  if (faction.type === 'lab') {
    const gap = maxOtherCapability(state, faction.id) - faction.capabilityScore;
    if (gap >= VICTORY_THRESHOLDS.obsolescence.capabilityGap) return { loss: true, type: 'obsolescence', loserId: faction.id, message: `${faction.name} entered a competitive restructuring crisis, falling ${gap} points behind.`, details: { capability: faction.capabilityScore, leaderCapability: maxOtherCapability(state, faction.id), gap } };
  }
  if (faction.type === 'government' && faction.resources.influence < VICTORY_THRESHOLDS.coup.minInfluence && labs(state).some((lab) => lab.capabilityScore >= VICTORY_THRESHOLDS.coup.labCapabilityDanger)) return { loss: true, type: 'coup', loserId: faction.id, message: `${faction.name} entered a regulatory-authority crisis as AI labs became too powerful.`, details: { influence: faction.resources.influence, dangerousLabs: labs(state).filter((lab) => lab.capabilityScore >= VICTORY_THRESHOLDS.coup.labCapabilityDanger).length } };
  return { loss: false, message: 'No loss conditions met' };
}

export function calculateVictoryProgress(state: GameState, factionId: string): VictoryProgress[] {
  const faction = state.factions[factionId];
  if (!faction) return [];
  const progress: VictoryProgress[] = [];
  if (faction.type === 'lab') {
    const campaignFaction = ensureCampaignState(state).factions[faction.id];
    const deployment = deploymentReady(state, faction.id);
    const risk = getLaunchRiskBand(state, faction.id);
    const band = formatBand(risk);
    const validated = Math.max(0, Math.min(1, risk.assurance / risk.required));
    // Launch risk is not a gate: any launch that holds wins. The line is informational and reads as met once launched.
    const riskItem = (): VictoryRequirement => ({ text: `Launch risk ${band}: a launch that holds wins; a failure may be contained or catastrophic (assurance ${risk.assurance.toFixed(0)} of ${risk.required})`, met: deployment });
    const riskText = `Launch risk ${band}`;
    const safe = [faction.canDeployAgi, deployment];
    progress.push({ type: 'safe_agi', label: 'Safe AGI Victory', progress: requirementProgress(safe, [validated, faction.canDeployAgi ? 1 : 0, deployment ? 1 : 0]), requirements: [riskText, 'AGI capability unlocked', 'Complete countdown and launch AGI'], subRequirements: [riskItem(), { text: 'AGI capability unlocked', met: safe[0] }, { text: 'Complete countdown and launch AGI', met: safe[1] }], currentStatus: `${riskText}, AGI ${faction.canDeployAgi ? 'ready' : 'not ready'}, deployment ${deployment ? 'launched' : 'pending'}` });
    const lead = leadPercent(state, faction);
    const dominant = [faction.capabilityScore >= 85, lead >= 20, faction.canDeployAgi, deployment];
    progress.push({ type: 'dominant', label: 'Dominant Victory', progress: requirementProgress(dominant, [validated, faction.capabilityScore / 85, lead / 20, faction.canDeployAgi ? 1 : 0, deployment ? 1 : 0]), requirements: ['Capability ≥ 85', 'Capability lead ≥ 20%', 'AGI capability unlocked', 'Complete countdown and launch AGI', riskText], subRequirements: [{ text: `Capability ≥ 85 (now ${faction.capabilityScore.toFixed(0)})`, met: dominant[0] }, { text: `Lead ≥ 20% (now ${lead.toFixed(0)}%)`, met: dominant[1] }, { text: 'AGI capability unlocked', met: dominant[2] }, { text: 'Complete countdown and launch AGI', met: dominant[3] }, riskItem()], currentStatus: `Capability ${faction.capabilityScore.toFixed(0)}, lead ${lead.toFixed(0)}%, ${riskText}, deployment ${deployment ? 'launched' : 'pending'}` });
    const products = campaignFaction?.products ?? 0;
    const markets = marketAccess(state, faction.id);
    const soft = [faction.canDeployAgi, faction.capabilityScore >= 80, products >= 3, markets >= 2, faction.resources.trust >= 95, deployment];
    progress.push({ type: 'public_trust', label: 'Soft-Power Victory', progress: requirementProgress(soft, [validated, faction.canDeployAgi ? 1 : 0, faction.capabilityScore / 80, products / 3, markets / 2, faction.resources.trust / 95, deployment ? 1 : 0]), requirements: ['AGI capability unlocked', 'Capability ≥ 80', '3 operating products', '2 accessible markets', 'Trust ≥ 95', 'Complete countdown and launch AGI', riskText], subRequirements: [{ text: 'AGI capability unlocked', met: soft[0] }, { text: `Capability ≥ 80 (now ${faction.capabilityScore.toFixed(0)})`, met: soft[1] }, { text: `3 operating products (now ${products})`, met: soft[2] }, { text: `2 accessible markets (now ${markets})`, met: soft[3] }, { text: `Trust ≥ 95 (now ${faction.resources.trust.toFixed(0)})`, met: soft[4] }, { text: 'Complete countdown and launch AGI', met: soft[5] }, riskItem()], currentStatus: `Trust ${faction.resources.trust.toFixed(0)}, products ${products}, markets ${markets}, ${riskText}, deployment ${deployment ? 'launched' : 'pending'}` });
    addLabWarnings(progress, state, faction);
  } else addGovernmentProgress(progress, state, faction);
  return progress;
}

function addLabWarnings(progress: VictoryProgress[], state: GameState, faction: FactionState): void {
  const trustMargin = faction.resources.trust - VICTORY_THRESHOLDS.collapse.minTrust;
  const collapseProgress = clampProgress(100 - trustMargin / 30 * 100);
  if (collapseProgress > 50) progress.push({ type: 'collapse', label: 'Public-Confidence Crisis', progress: collapseProgress, isWarning: true, requirements: [`Trust must stay above ${VICTORY_THRESHOLDS.collapse.minTrust}`], currentStatus: `Trust ${faction.resources.trust.toFixed(0)} (margin ${trustMargin.toFixed(0)})` });
  const gap = maxOtherCapability(state, faction.id) - faction.capabilityScore;
  const gapProgress = clampProgress(gap / VICTORY_THRESHOLDS.obsolescence.capabilityGap * 100);
  if (gapProgress > 40) progress.push({ type: 'obsolescence', label: 'Competitive Restructuring Crisis', progress: gapProgress, isWarning: true, requirements: [`Do not fall ${VICTORY_THRESHOLDS.obsolescence.capabilityGap}+ points behind`], currentStatus: `Capability gap ${gap.toFixed(0)} points` });
}

function addGovernmentProgress(progress: VictoryProgress[], state: GameState, faction: FactionState): void {
  const labList = labs(state);
  const compliant = labList.filter((lab) => lab.safetyScore >= GOVERNMENT_VICTORY.allLabsSafeThreshold);
  const turns = Math.max(0, MAX_TURN - state.turn);
  const regulatory = [compliant.length === labList.length, state.globalSafety >= GOVERNMENT_VICTORY.globalSafetyThreshold, state.turn >= MAX_TURN];
  progress.push({ type: 'regulatory', label: 'Regulatory Victory', progress: requirementProgress(regulatory, [labList.length ? compliant.length / labList.length : 0, state.globalSafety / GOVERNMENT_VICTORY.globalSafetyThreshold, state.turn / MAX_TURN]), requirements: [`All labs safety ≥ ${GOVERNMENT_VICTORY.allLabsSafeThreshold}`, `Global safety ≥ ${GOVERNMENT_VICTORY.globalSafetyThreshold}`, `Reach turn ${MAX_TURN}`], subRequirements: [{ text: `All labs safety ≥ ${GOVERNMENT_VICTORY.allLabsSafeThreshold} (${compliant.length}/${labList.length})`, met: regulatory[0] }, { text: `Global safety ≥ ${GOVERNMENT_VICTORY.globalSafetyThreshold} (now ${state.globalSafety.toFixed(0)})`, met: regulatory[1] }, { text: `Reach turn ${MAX_TURN} (${turns} left)`, met: regulatory[2] }], currentStatus: `Labs ${compliant.length}/${labList.length}, global safety ${state.globalSafety.toFixed(0)}, ${turns} turns remaining` });
  const partners = activeAgreementPartners(state, faction.id);
  const trusted = trustedAgreementPartners(state, faction.id);
  const weighted = allianceCount(state, faction);
  const alliance = [faction.resources.influence >= 85, weighted >= 3];
  progress.push({ type: 'alliance', label: 'Alliance Victory', progress: requirementProgress(alliance, [faction.resources.influence / 85, weighted / 3]), requirements: ['Influence ≥ 85', '3 distinct active agreement partners with bilateral trust ≥ 50'], subRequirements: [{ text: `Influence ≥ 85 (now ${faction.resources.influence.toFixed(0)})`, met: alliance[0] }, { text: `3 trusted active partners (now ${weighted}/${partners.length} active)`, met: alliance[1] }], currentStatus: `Trusted partners ${weighted}/3, active partners ${partners.length}, influence ${faction.resources.influence.toFixed(0)}` });
  const controlled = labsControlledBy(state, faction.id).length;
  const held = controlStreak(state, faction.id);
  const need = VICTORY_THRESHOLDS.control.minQuarters;
  const control = [faction.resources.influence >= 90, faction.hardPower >= 60, controlled === labList.length, held >= need];
  progress.push({ type: 'control', label: 'Control Victory', progress: requirementProgress(control, [faction.resources.influence / 90, faction.hardPower / 60, labList.length ? controlled / labList.length : 0, held / need]), requirements: ['Influence ≥ 90', 'Hard power ≥ 60', `Every lab (${labList.length}) under your license or injunction`, `Held for ${need} consecutive quarters`], subRequirements: [{ text: `Influence ≥ 90 (now ${faction.resources.influence.toFixed(0)})`, met: control[0] }, { text: `Hard power ≥ 60 (now ${faction.hardPower.toFixed(0)})`, met: control[1] }, { text: `Every lab under your license or injunction (${controlled}/${labList.length})`, met: control[2] }, { text: `Held ${need} consecutive quarters (now ${held})`, met: control[3] }], currentStatus: `Controlled ${controlled}/${labList.length}, held ${held}/${need} quarters, influence ${faction.resources.influence.toFixed(0)}, hard power ${faction.hardPower.toFixed(0)}` });
  const dangerous = labList.filter((lab) => lab.capabilityScore >= VICTORY_THRESHOLDS.coup.labCapabilityDanger - 10);
  if (faction.resources.influence < 50 && dangerous.length) progress.push({ type: 'coup', label: 'Regulatory-Authority Crisis', progress: clampProgress(100 - (faction.resources.influence - 30) / 20 * 100), isWarning: true, requirements: ['Influence must stay above 30', 'Keep labs below capability 70'], currentStatus: `Influence ${faction.resources.influence.toFixed(0)}, dangerous labs ${dangerous.length}` });
}

export function getVictoryDistances(state: GameState, factionId: string): VictoryDistances {
  const faction = state.factions[factionId];
  if (!faction) return {};
  const result: VictoryDistances = {};
  if (faction.type === 'lab') {
    const ready = deploymentReady(state, faction.id);
    const risk = getLaunchRiskBand(state, faction.id);
    const launchRisk = { launchRiskLow: risk.low, launchRiskHigh: risk.high };
    result.safeAgi = { ...launchRisk, needsAgiCapability: !faction.canDeployAgi, needsDeploymentCountdown: !ready };
    const rival = maxOtherCapability(state, faction.id);
    result.dominant = { capabilityNeeded: Math.max(0, rival * 1.2 - faction.capabilityScore, 85 - faction.capabilityScore), currentLead: faction.capabilityScore - rival, ...launchRisk, needsAgiCapability: !faction.canDeployAgi, needsDeploymentCountdown: !ready };
    const campaignFaction = ensureCampaignState(state).factions[faction.id];
    result.publicTrust = { trustNeeded: Math.max(0, 95 - faction.resources.trust), capabilityNeeded: Math.max(0, 80 - faction.capabilityScore), productsNeeded: Math.max(0, 3 - (campaignFaction?.products ?? 0)), marketsNeeded: Math.max(0, 2 - marketAccess(state, faction.id)), ...launchRisk, needsAgiCapability: !faction.canDeployAgi, needsDeploymentCountdown: !ready };
    result.collapse = { trustMargin: faction.resources.trust - 20 };
    result.obsolescence = { capabilityGap: rival - faction.capabilityScore, gapToSafe: 50 - (rival - faction.capabilityScore) };
    result.catastrophe = launchRisk;
  } else {
    const labList = labs(state);
    result.regulatory = { labsCompliant: labList.filter((lab) => lab.safetyScore >= 70).length, totalLabs: labList.length, turnsRemaining: MAX_TURN - state.turn };
    const trusted = trustedAgreementPartners(state, faction.id);
    const weightedAllies = allianceCount(state, faction);
    result.alliance = { alliesNeeded: Math.max(0, 3 - weightedAllies), currentAllies: weightedAllies, influenceNeeded: Math.max(0, 85 - faction.resources.influence) };
    result.control = { influenceNeeded: Math.max(0, 90 - faction.resources.influence), hardPowerNeeded: Math.max(0, 60 - faction.hardPower), labsControlled: labsControlledBy(state, faction.id).length, totalLabs: labList.length, quartersHeld: controlStreak(state, faction.id), quartersNeeded: VICTORY_THRESHOLDS.control.minQuarters };
  }
  return result;
}

/** Return the highest-progress victory path for the tracker summary. */
export function getClosestVictory(state: GameState, factionId: string): {
  type: VictoryType;
  distance: number;
  label: string;
} | null {
  const candidates = calculateVictoryProgress(state, factionId).filter((item) => !item.isWarning);
  if (!candidates.length) return null;
  const closest = [...candidates].sort((a, b) => b.progress - a.progress)[0];
  return { type: closest.type as VictoryType, distance: 100 - closest.progress, label: closest.label };
}

/** Return the most urgent active crisis warning for the tracker summary. */
export function getMostUrgentThreat(state: GameState, factionId: string): {
  type: LossType;
  urgency: number;
  label: string;
} | null {
  const threats = calculateVictoryProgress(state, factionId).filter((item) => item.isWarning);
  if (!threats.length) return null;
  const urgent = [...threats].sort((a, b) => b.progress - a.progress)[0];
  return { type: urgent.type as LossType, urgency: urgent.progress, label: urgent.label };
}
