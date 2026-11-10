/**
 * Compatibility layer over the research-bet engine (src/core/researchChoice.ts). The old goal-and-auto-buy
 * model is gone: nothing here chooses for a faction. These wrappers exist so older callers keep working.
 */
import { getBet } from './researchBets.js';
import type { ResearchBet } from './researchBets.js';
import { getResearchPool, spendResearch } from './research.js';
import {
  applyTechEffects,
  completeBet,
  completeDueProjects,
  ensureResearchProjects,
  startProject,
  whyCannotStart,
} from './researchChoice.js';
import type { FactionState, GameState, ResearchTrack, TechNode } from './types.js';
import { TECH_TREE } from '../data/techTree.js';

export { applyTechEffects };

const byId = new Map(TECH_TREE.map((node) => [node.id, node]));

/** Make research fields valid: drops projects that can no longer run. It never starts a project. */
export const ensureResearchGoals = (faction: FactionState): void => ensureResearchProjects(faction);

/** The bet the faction is researching on a track, or undefined when it has not chosen one. */
export const getResearchTarget = (faction: FactionState, track: ResearchTrack): string | undefined => {
  ensureResearchProjects(faction);
  return faction.researchProjects?.[track]?.betId;
};

/** The current project as the "next step" (there is no path any more: a project is one bet). */
export const getNextStep = (faction: FactionState, track: ResearchTrack): TechNode | null => {
  const id = getResearchTarget(faction, track);
  return (id && byId.get(id)) || null;
};

/** The bets still to buy to reach a goal, cheapest legal route (forks on the route are not chosen for you: only reachable nodes are listed). */
export const getResearchPath = (faction: FactionState, targetId: string): TechNode[] => {
  const node = byId.get(targetId);
  return node && !faction.unlockedTechs.has(targetId) && whyCannotStart(faction, targetId) === null ? [node] : [];
};

/** Remaining cost of the current project on a track, or null with no project. */
export const getResearchPlan = (faction: FactionState, track: ResearchTrack = 'capability'): { remainingResearch: number; remainingTechs: number; nextTechId: string | null; nextCost: number } | null => {
  const id = getResearchTarget(faction, track);
  const bet = id ? getBet(id) : undefined;
  if (!bet) return null;
  return { remainingResearch: Math.max(0, bet.cost - getResearchPool(faction, track)), remainingTechs: 1, nextTechId: bet.id, nextCost: bet.cost };
};

/**
 * Compatibility wrapper: start a project on the bet (`chooseResearch` without a game state). Returns false when
 * the bet cannot be started now or the track already has a project.
 */
export const setResearchTarget = (faction: FactionState, techId: string, turn = 0): boolean => startProject(faction, techId, turn).ok;

/**
 * Compatibility wrapper: acquire a bet immediately, paying its cost from the pool of its track, without waiting for
 * the end of the quarter. The bet must be startable. Pass `state` to apply effects that touch other factions.
 * Assurance decay for a new milestone is applied by the engine at the next quarter (`syncGeneration`).
 */
export const purchaseTech = (faction: FactionState, techId: string, state?: GameState): boolean => {
  const bet: ResearchBet | undefined = getBet(techId);
  if (!bet || whyCannotStart(faction, techId) !== null) return false;
  if (getResearchPool(faction, bet.track) < bet.cost) return false;
  if (!spendResearch(faction, bet.track, bet.cost)) return false;
  completeBet(state, faction, bet);
  ensureResearchProjects(faction);
  return true;
};

/** Compatibility wrapper for the quarterly completion step. Returns the ids completed. */
export const unlockAvailableTechs = (faction: FactionState, state?: GameState): string[] => completeDueProjects(state, faction);
