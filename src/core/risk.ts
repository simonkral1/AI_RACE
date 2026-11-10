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
import { activeLicense, ensureCampaignState, homeGovernment, stagedReleaseLive } from './campaign.js';
import { getResearchMilestone, getResearchPerks } from './researchStrategy.js';
import { applyResourceDelta, applyScoreDelta, computeGlobalSafety } from './stats.js';
import { clamp } from './utils.js';

const R = BALANCE.risk;

export type LaunchOutcome = 'success' | 'contained' | 'catastrophe';

export interface LaunchRisk {
  /** The true catastrophe probability. Hidden: only `resolveLaunch` may use it. */
  point: number;
  /** The true probability that a launch fails at all (catastrophe or contained). Hidden like `point`. Equals `point` without Control bets. */
  failure: number;
  low: number;
  high: number;
  required: number;
  assurance: number;
}

export interface LaunchRiskBand {
  low: number;
  high: number;
  /** Which half of the band holds the true risk. Present only for the lab's own view and only with Interpretability III. */
  half?: 'upper' | 'lower';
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
  const perks = getResearchPerks(faction);
  const failure = clamp(
    R.base + Math.max(0, R.required - assurance) * R.perAssuranceGap + Math.max(0, R.globalSafetyFloor - state.globalSafety) * R.perGlobalGap + perks.launchRiskDelta,
    R.pointMin,
    R.pointMax,
  );
  // Control bets move part of the catastrophe chance into contained failure; the band follows the catastrophe chance.
  const point = failure * (1 - clamp(perks.containedShare, 0, 0.95));
  // Half-width: base plus bets, narrowed by a government's Oversight when it licenses this lab, halved during a staged release.
  const license = activeLicense(state, factionId);
  const narrowing = license && state.factions[license.proposerId] ? getResearchPerks(state.factions[license.proposerId]).licensedBandNarrowing : 0;
  const staged = faction.type === 'lab' && stagedReleaseLive(state, factionId) ? perks.stagedReleaseBandMult : 1;
  const w = Math.max(0.01, clamp(R.bandHalfWidth + perks.bandHalfWidthDelta - narrowing, R.bandHalfWidthMin, R.bandHalfWidthMax) * staged
    + (faction.id === 'cn_lab' ? R.deepcentExtraHalfWidth : 0));
  const shift = (campaign?.riskBias ?? 0) * R.biasShift * w;
  return { point, failure, low: clamp01(point - w + shift), high: clamp01(point + w + shift), required: R.required, assurance };
}

/** The displayable view of a faction's own launch risk: the band without the hidden true value. */
export function getLaunchRiskBand(state: GameState, factionId: string): { low: number; high: number; required: number; assurance: number; half?: 'upper' | 'lower' } {
  const { point, low, high, required, assurance } = getLaunchRisk(state, factionId);
  const half = getResearchPerks(state.factions[factionId]).revealsBandHalf ? (point >= (low + high) / 2 ? 'upper' : 'lower') : undefined;
  return { low, high, required, assurance, ...(half ? { half } : {}) };
}

/**
 * Launch-risk band as the observer knows it: exact for the observer's own faction and for fresh
 * inspection or espionage intel, wider for publication-grade intel, null when there is no fresh intel.
 */
export function getObservedLaunchRisk(state: GameState, observerId: string, targetId: string): LaunchRiskBand | null {
  if (!state.factions[targetId] || state.factions[targetId].type !== 'lab') return null;
  if (observerId === targetId) {
    const { low, high, half } = getLaunchRiskBand(state, targetId);
    return { low, high, ...(half ? { half } : {}), source: 'internal' };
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
  const { point, failure } = getLaunchRisk(state, factionId);
  const r = rng();
  if (r < point) return 'catastrophe';
  if (r < failure + Math.min(failure * R.containedRatio, R.containedCeiling - failure)) return 'contained';
  return 'success';
}

/** Share of assurance lost when a lab unlocks its next milestone: the base, plus the decay of the bets it owns (Alignment lowers it), OpenBrain lower still. */
export function getDecayRate(faction: FactionState): number {
  const d = R.decay;
  const openBrain = faction.id === 'us_lab_a' ? d.openBrainBonus : 0;
  return Math.max(d.floor, d.base + getResearchPerks(faction).assuranceDecayDelta - openBrain);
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
  campaign.factions[factionId].stagedReleaseSince = undefined;
  campaign.factions[factionId].cooldowns.deploy_agi = state.turn + Math.max(1, c.relaunchCooldown + getResearchPerks(faction).relaunchCooldownDelta);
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
