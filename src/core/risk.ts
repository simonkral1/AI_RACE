/**
 * Assurance and launch risk (spec R3).
 *
 * `safetyScore` is Assurance: how well a lab's current frontier system has been validated. Launching
 * is a gamble whose odds depend on assurance and on global safety. The true odds (`point`) are hidden
 * from every player and agent; only the uncertainty band `[low, high]` is ever displayed or put in a
 * prompt. Never read `point` outside this module and `resolveLaunch`.
 */

import type { FactionState, GameState } from './types.js';
import { BALANCE } from './constants.js';
import { ensureCampaignState, homeGovernment } from './campaign.js';
import { getResearchMilestone, getResearchPerks } from './researchStrategy.js';
import { applyResourceDelta, applyScoreDelta, computeGlobalSafety } from './stats.js';
import { clamp } from './utils.js';

const R = BALANCE.risk;

export type LaunchOutcome = 'success' | 'contained' | 'catastrophe';

export interface LaunchRisk {
  /** The true catastrophe probability. Hidden: only `resolveLaunch` may use it. */
  point: number;
  low: number;
  high: number;
  required: number;
  assurance: number;
}

export interface LaunchRiskBand {
  low: number;
  high: number;
  /** Where the band comes from: own records, a verified report, or a public benchmark. */
  source: 'internal' | 'inspection' | 'espionage' | 'publication';
}

/** Number of lab milestone technologies unlocked (0-4). Governments have no generation. */
export const getGeneration = (faction: FactionState): number =>
  faction.type === 'lab' ? getResearchMilestone(faction).index : 0;

const clamp01 = (value: number): number => clamp(value, 0, 1);

export function getLaunchRisk(state: GameState, factionId: string): LaunchRisk {
  const faction = state.factions[factionId];
  const campaign = ensureCampaignState(state).factions[factionId];
  const assurance = faction.safetyScore;
  const point = clamp(
    R.base + Math.max(0, R.required - assurance) * R.perAssuranceGap + Math.max(0, R.globalSafetyFloor - state.globalSafety) * R.perGlobalGap,
    R.pointMin,
    R.pointMax,
  );
  const perks = getResearchPerks(faction);
  const w = clamp(R.bandHalfWidth - R.bandHalfWidthPerPerk * (perks.evaluations + perks.monitoring), R.bandHalfWidthMin, R.bandHalfWidthMax)
    + (faction.id === 'cn_lab' ? R.deepcentExtraHalfWidth : 0);
  const shift = (campaign?.riskBias ?? 0) * R.biasShift * w;
  return { point, low: clamp01(point - w + shift), high: clamp01(point + w + shift), required: R.required, assurance };
}

/** The displayable view of a faction's own launch risk: the band without the hidden true value. */
export function getLaunchRiskBand(state: GameState, factionId: string): { low: number; high: number; required: number; assurance: number } {
  const { low, high, required, assurance } = getLaunchRisk(state, factionId);
  return { low, high, required, assurance };
}

/**
 * Launch-risk band as the observer knows it: exact for the observer's own faction and for fresh
 * inspection or espionage intel, wider for publication-grade intel, null when there is no fresh intel.
 */
export function getObservedLaunchRisk(state: GameState, observerId: string, targetId: string): LaunchRiskBand | null {
  if (!state.factions[targetId] || state.factions[targetId].type !== 'lab') return null;
  if (observerId === targetId) {
    const { low, high } = getLaunchRisk(state, targetId);
    return { low, high, source: 'internal' };
  }
  const report = ensureCampaignState(state).intel[observerId]?.[targetId];
  if (!report || report.expires < state.turn) return null;
  const { low, high } = getLaunchRisk(state, targetId);
  if (report.source === 'publication') {
    return { low: clamp01(low - R.publicationBandWiden), high: clamp01(high + R.publicationBandWiden), source: 'publication' };
  }
  return { low, high, source: report.source };
}

export const bandMidpoint = (band: { low: number; high: number }): number => (band.low + band.high) / 2;
export const formatBand = (band: { low: number; high: number }): string => `${Math.round(band.low * 100)}–${Math.round(band.high * 100)}%`;

export function resolveLaunch(state: GameState, factionId: string, rng: () => number): LaunchOutcome {
  const { point } = getLaunchRisk(state, factionId);
  const r = rng();
  if (r < point) return 'catastrophe';
  if (r < point + Math.min(point * R.containedRatio, R.containedCeiling - point)) return 'contained';
  return 'success';
}

/** Assurance retained when a lab unlocks its next milestone, given the transfer techs it owns. */
export function getDecayRate(faction: FactionState): number {
  const d = R.decay;
  const transfer = d.transferTechs.filter((id) => faction.unlockedTechs.has(id)).length;
  const openBrain = faction.id === 'us_lab_a' ? d.openBrainBonus : 0;
  return Math.max(d.floor, d.base - d.perTransferTech * transfer - openBrain);
}

/**
 * Apply assurance decay and re-roll the risk bias for every lab milestone reached since the last
 * check. Called after tech unlocks each quarter; it also covers milestones bought outside the engine.
 */
export function syncGeneration(state: GameState, faction: FactionState, rng: () => number): void {
  if (faction.type !== 'lab') return;
  const campaign = ensureCampaignState(state).factions[faction.id];
  const generation = getGeneration(faction);
  while (campaign.assuranceGeneration < generation) {
    campaign.assuranceGeneration += 1;
    const decay = getDecayRate(faction);
    const before = faction.safetyScore;
    applyScoreDelta(faction, 'safetyScore', -before * decay);
    campaign.riskBias = rng() * 2 - 1;
    const entry = `${faction.name} reached generation ${campaign.assuranceGeneration}: assurance fell from ${Math.round(before)} to ${Math.round(faction.safetyScore)} because earlier validation does not fully cover the new system.`;
    state.log.push(entry);
    state.logVisibility ??= {};
    state.logVisibility[entry] = [faction.id];
  }
}

/** Plain-language account of a launch for the event log. Shows the band, never the true risk. */
export function describeLaunch(state: GameState, factionId: string, outcome: LaunchOutcome, band: { low: number; high: number }): string {
  const faction = state.factions[factionId];
  const facts = `assurance ${Math.round(faction.safetyScore)} of ${R.required} needed, global safety ${Math.round(state.globalSafety)}, estimated launch risk ${formatBand(band)}`;
  if (outcome === 'success') return `${faction.name} launched AGI (${facts}) and the system held.`;
  if (outcome === 'contained') return `${faction.name} launched AGI (${facts}) and it failed, but the failure was contained.`;
  return `${faction.name} launched AGI (${facts}) and it failed catastrophically.`;
}

/** Effects of a contained launch failure (R3). The game continues. */
export function applyContainedFailure(state: GameState, factionId: string): void {
  const c = R.contained;
  const faction = state.factions[factionId];
  const campaign = ensureCampaignState(state);
  applyScoreDelta(faction, 'capabilityScore', c.capability);
  applyResourceDelta(faction, { trust: c.trust, capital: c.capital });
  campaign.factions[factionId].deployment = null;
  campaign.factions[factionId].cooldowns.deploy_agi = state.turn + c.relaunchCooldown;
  for (const lab of Object.values(state.factions)) {
    if (lab.type === 'lab') lab.publicOpinion = clamp(lab.publicOpinion + c.labPublicOpinion, 0, 100);
  }
  for (const gov of Object.values(state.factions).filter((f) => f.type === 'government')) {
    applyResourceDelta(gov, { influence: c.governmentInfluence });
    for (const lab of Object.values(state.factions)) {
      if (lab.type !== 'lab') continue;
      if (homeGovernment(lab.id) === gov.id) campaign.factions[gov.id].regulatoryCoverage[lab.id] = state.turn + c.coverageQuarters;
    }
  }
  state.globalSafetyModifier = (state.globalSafetyModifier ?? 0) + c.globalSafetyModifier;
  state.globalSafety = computeGlobalSafety(state);
}
