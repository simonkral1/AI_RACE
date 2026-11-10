/**
 * Research tracks (spec R2). Two pools replace the old unified pool:
 *  - capability track: capabilities, ops and hardPower branches (frontier work, infrastructure, national program)
 *  - safety track: safety and policy branches (assurance research, oversight)
 *
 * Quarterly output comes from free compute and posture. Labs also convert safety-track output into
 * assurance ("validation"); governments spend the safety slot on oversight techs instead.
 */

import { BALANCE, OPENNESS_MULTIPLIERS } from './constants.js';
import { activeAgreements, ensureCampaignState } from './campaign.js';
import { getFreeCompute } from './compute.js';
import { ensurePosture, getProductYield } from './posture.js';
import { getGeneration } from './risk.js';
import { getResearchPerks } from './researchStrategy.js';
import type { BranchId, FactionState, GameState, ResearchTrack, TechNode } from './types.js';

export const RESEARCH_TRACKS: readonly ResearchTrack[] = ['capability', 'safety'];

const BRANCH_TRACK: Record<BranchId, ResearchTrack> = {
  capabilities: 'capability',
  ops: 'capability',
  hardPower: 'capability',
  safety: 'safety',
  policy: 'safety',
};

export const branchTrack = (branch: BranchId): ResearchTrack => BRANCH_TRACK[branch] ?? 'capability';
export const techTrack = (tech: Pick<TechNode, 'branch'>): ResearchTrack => branchTrack(tech.branch);

const sanitize = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0);

/** Keep the legacy per-branch record in step with the pools. Display and prompts only. */
const mirrorLegacy = (faction: FactionState): void => {
  const { capability, safety } = faction.researchPools;
  faction.research = { capabilities: capability, ops: capability, hardPower: capability, safety, policy: safety };
};

/**
 * Make research fields valid: pools exist and are finite, posture is set, and legacy per-branch
 * values mirror the pools. Safe to call every turn and on freshly deserialised states.
 */
export const ensureResearchState = (faction: FactionState): void => {
  const pools = faction.researchPools as Partial<Record<ResearchTrack, number>> | undefined;
  faction.researchPools = { capability: sanitize(pools?.capability), safety: sanitize(pools?.safety) };
  faction.researchTargets ??= {};
  ensurePosture(faction);
  mirrorLegacy(faction);
};

export const getResearchPool = (faction: FactionState, track: ResearchTrack): number => sanitize(faction.researchPools?.[track]);

export const setResearchPool = (faction: FactionState, track: ResearchTrack, value: number): number => {
  faction.researchPools ??= { capability: 0, safety: 0 };
  faction.researchPools[track] = sanitize(value);
  mirrorLegacy(faction);
  return faction.researchPools[track];
};

/** Add (or, with a negative delta, remove) research points. A pool never goes below zero. */
export const addResearch = (faction: FactionState, track: ResearchTrack, delta: number): number =>
  setResearchPool(faction, track, getResearchPool(faction, track) + (Number.isFinite(delta) ? delta : 0));

export const spendResearch = (faction: FactionState, track: ResearchTrack, amount: number): boolean => {
  const cost = sanitize(amount);
  const pool = getResearchPool(faction, track);
  if (pool < cost) return false;
  setResearchPool(faction, track, pool - cost);
  return true;
};

/** Total research points across both pools. */
export const getTotalResearch = (faction: FactionState): number =>
  getResearchPool(faction, 'capability') + getResearchPool(faction, 'safety');

export { getFreeCompute };

export interface ResearchOutput {
  /** Total quarterly research R before posture. */
  total: number;
  capability: number;
  safety: number;
  multiplier: number;
}

/**
 * Research output multiplier from the bets a faction owns: `researchMult`, times `researchMultWithAgreement`
 * while it holds any active agreement (Open collaboration).
 */
export const getResearchMultiplier = (state: GameState, faction: FactionState): number => {
  const perks = getResearchPerks(faction);
  return perks.researchMult * (perks.researchMultWithAgreement !== 1 && activeAgreements(state, faction.id).length > 0 ? perks.researchMultWithAgreement : 1);
};

/** Research multiplier of an action's openness. Losing the secret bonus (Open weights) makes secret research neutral. */
export const getOpennessResearchMultiplier = (faction: FactionState, openness: 'open' | 'secret'): number => {
  const base = OPENNESS_MULTIPLIERS[openness].research;
  return openness === 'secret' && getResearchPerks(faction).secretResearchBonusLost ? Math.min(base, 1) : base;
};

/** Quarterly research output by track at the faction's current posture, before sprints. */
export const getResearchOutput = (state: GameState, factionId: string): ResearchOutput => {
  const faction = state.factions[factionId];
  if (!faction) return { total: 0, capability: 0, safety: 0, multiplier: 1 };
  ensurePosture(faction);
  const R = BALANCE.research;
  const multiplier = getResearchMultiplier(state, faction);
  const crisis = ensureCampaignState(state).factions[factionId]?.crisis ? R.crisisMultiplier : 1;
  const compute = getFreeCompute(state, factionId) * R.perCompute * (1 + getResearchPerks(faction).computeResearchBonus);
  const total = (R.base + compute) * multiplier * crisis;
  return {
    total,
    multiplier,
    capability: total * faction.posture.capability / 100,
    safety: total * faction.posture.safety / 100,
  };
};

/** Products share: capital per quarter for labs, influence for governments. */
export const getProductIncome = (state: GameState, factionId: string): { resource: 'capital' | 'influence'; amount: number } => {
  const faction = state.factions[factionId];
  if (!faction) return { resource: 'capital', amount: 0 };
  const products = ensureCampaignState(state).factions[factionId]?.products ?? 0;
  return getProductYield(faction, getFreeCompute(state, factionId), products);
};

/** Sprint (research_capabilities / research_safety): points added to a track this quarter. */
export const getSprintGain = (state: GameState, factionId: string, track: ResearchTrack, effectBoost = 1, openness: 'open' | 'secret' = 'open', quarterOutput?: number): number => {
  const output = quarterOutput ?? getResearchOutput(state, factionId)[track];
  const faction = state.factions[factionId];
  const multiplier = faction ? getOpennessResearchMultiplier(faction, openness) : OPENNESS_MULTIPLIERS[openness].research;
  return output * BALANCE.research.sprint.share * effectBoost * multiplier;
};

/**
 * Assurance a lab gains from a quarter of safety-track output (spec R2 validation):
 * V = safetyOutput * 0.6 * (1 - assurance / 100) / (1 + 0.4 * generation). It is not paid from the pool.
 */
export const getValidationGain = (faction: FactionState, safetyOutput: number): number => {
  if (faction.type !== 'lab') return 0;
  const V = BALANCE.research.validation;
  const gap = Math.max(0, 1 - faction.safetyScore / 100);
  return Math.max(0, safetyOutput) * V.perOutput * gap * getResearchPerks(faction).validationSpeedMult / (1 + V.generationDrag * getGeneration(faction));
};

/* ---------------------------------------------------------------------------------------------
 * Deprecated single-pool API. The unified pool is now the capability pool.
 * ------------------------------------------------------------------------------------------- */

/** @deprecated Use `getResearchPool(faction, track)`. Returns the capability pool. */
export const getUnifiedResearchPool = (faction: FactionState): number => getResearchPool(faction, 'capability');

/** @deprecated Use `setResearchPool`. Sets the capability pool. */
export const setUnifiedResearchPool = (faction: FactionState, pool: number): number => setResearchPool(faction, 'capability', pool);

/** @deprecated Use `addResearch`. Adds to the capability pool. */
export const addUnifiedResearch = (faction: FactionState, delta: number): number => addResearch(faction, 'capability', delta);

/** @deprecated Use `spendResearch`. Spends from the capability pool. */
export const spendUnifiedResearch = (faction: FactionState, amount: number): boolean => spendResearch(faction, 'capability', amount);

/** @deprecated Use `ensureResearchState`. */
export const normalizeUnifiedResearch = (faction: FactionState): number => {
  ensureResearchState(faction);
  return getResearchPool(faction, 'capability');
};
