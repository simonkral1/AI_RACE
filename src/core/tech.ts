import { TECH_TREE } from '../data/techTree.js';
import { isTechAvailableForFaction } from './techAccess.js';
import { BALANCE } from './constants.js';
import { RESEARCH_TRACKS, getResearchPool, spendResearch, techTrack } from './research.js';
import {
  getDefaultTrackTarget,
  getResearchDoctrinePriority,
  isStrategicTarget,
} from './researchStrategy.js';
import { FactionState, ResearchTrack, TechEffect, TechNode } from './types.js';
import { applyResourceDelta, applyScoreDelta, applyStatDelta } from './stats.js';

const byId = new Map(TECH_TREE.map((node) => [node.id, node]));

const prereqsMet = (faction: FactionState, node: TechNode): boolean =>
  node.prereqs.every((id) => faction.unlockedTechs.has(id));

const isAvailable = (faction: FactionState, node: TechNode, unlocked: ReadonlySet<string> = faction.unlockedTechs): boolean =>
  isTechAvailableForFaction(node, faction) && !unlocked.has(node.id);

/** Find the first missing node on a target's dependency path, given a set of owned techs. */
const nextOnPath = (
  faction: FactionState,
  targetId: string,
  unlocked: ReadonlySet<string> = faction.unlockedTechs,
  seen = new Set<string>(),
): TechNode | null => {
  if (seen.has(targetId)) return null;
  seen.add(targetId);
  const target = byId.get(targetId);
  if (!target || !isAvailable(faction, target, unlocked)) return null;

  const missing = target.prereqs
    .filter((id) => !unlocked.has(id))
    .map((id) => byId.get(id))
    .filter((node): node is TechNode => node !== undefined && isAvailable(faction, node, unlocked))
    .sort((a, b) => {
      const doctrine = getResearchDoctrinePriority(faction, a.id) - getResearchDoctrinePriority(faction, b.id);
      if (doctrine !== 0) return doctrine;
      return a.cost - b.cost;
    });

  for (const prereq of missing) {
    const next = nextOnPath(faction, prereq.id, unlocked, seen);
    if (next) return next;
  }
  if (target.prereqs.some((id) => !unlocked.has(id))) return null;
  return target;
};

const chooseDefaultTarget = (faction: FactionState, track: ResearchTrack): string | null => {
  const candidate = getDefaultTrackTarget(faction, track);
  if (candidate && isStrategicTarget(faction, candidate)) return candidate;

  const eligible = TECH_TREE
    .filter((node) => isAvailable(faction, node) && techTrack(node) === track)
    .sort((a, b) => b.prereqs.length - a.prereqs.length || b.cost - a.cost);
  return eligible[0]?.id ?? null;
};

const writeTarget = (faction: FactionState, track: ResearchTrack, techId: string | undefined): void => {
  faction.researchTargets ??= {};
  if (techId) faction.researchTargets[track] = techId;
  else delete faction.researchTargets[track];
  if (track === 'capability') faction.researchTarget = techId;
};

/**
 * The research goal for a track. A missing, owned or unavailable goal is replaced by the faction's
 * default (spec R2: every faction always has a goal per track while anything is left to research).
 */
export const getResearchTarget = (faction: FactionState, track: ResearchTrack): string | undefined => {
  const current = faction.researchTargets?.[track];
  if (current && isStrategicTarget(faction, current) && techTrack(byId.get(current)!) === track) {
    if (track === 'capability' && faction.researchTarget !== current) faction.researchTarget = current;
    return current;
  }
  const fallback = chooseDefaultTarget(faction, track) ?? undefined;
  writeTarget(faction, track, fallback);
  return fallback;
};

/** Fill in the default goal for both tracks. Safe to call every turn. */
export const ensureResearchGoals = (faction: FactionState): void => {
  for (const track of RESEARCH_TRACKS) getResearchTarget(faction, track);
};

/** The next tech to buy on the way to a track's goal, or null when nothing is left. */
export const getNextStep = (faction: FactionState, track: ResearchTrack): TechNode | null => {
  const target = getResearchTarget(faction, track);
  return target ? nextOnPath(faction, target) : null;
};

/** Techs still to buy for a goal, in purchase order. */
export const getResearchPath = (faction: FactionState, targetId: string): TechNode[] => {
  const unlocked = new Set(faction.unlockedTechs);
  const path: TechNode[] = [];
  for (let guard = 0; guard < 64; guard += 1) {
    const next = nextOnPath(faction, targetId, unlocked);
    if (!next) break;
    path.push(next);
    unlocked.add(next.id);
  }
  return path;
};

/** Remaining dependency cost and the one-unlock-per-quarter pacing floor. Defaults to the capability goal. */
export const getResearchPlan = (faction: FactionState, track: ResearchTrack = 'capability'): { remainingResearch: number; remainingTechs: number; nextTechId: string | null; nextCost: number } | null => {
  const target = getResearchTarget(faction, track);
  if (!target || !isStrategicTarget(faction, target)) return null;
  const path = new Set<string>();
  const visit = (id: string): void => {
    if (path.has(id) || faction.unlockedTechs.has(id)) return;
    const node = byId.get(id);
    if (!node || !isTechAvailableForFaction(node, faction)) return;
    path.add(id);
    node.prereqs.forEach(visit);
  };
  visit(target);
  const next = nextOnPath(faction, target);
  const cost = [...path].reduce((sum, id) => sum + byId.get(id)!.cost, 0);
  return { remainingResearch: Math.max(0, cost - getResearchPool(faction, track)), remainingTechs: path.size, nextTechId: next?.id ?? null, nextCost: next?.cost ?? 0 };
};

/**
 * Set a research goal. The tech's track decides which goal it replaces: capability, ops and hardPower
 * techs set the capability goal, safety and policy techs the safety goal.
 */
export const setResearchTarget = (faction: FactionState, techId: string): boolean => {
  const node = byId.get(techId);
  if (!node || !isTechAvailableForFaction(node, faction) || faction.unlockedTechs.has(techId)) return false;
  writeTarget(faction, techTrack(node), techId);
  return true;
};

/** Buy a tech now, paying from the pool of its track. */
export const purchaseTech = (faction: FactionState, techId: string): boolean => {
  const node = byId.get(techId);
  if (!node || !isTechAvailableForFaction(node, faction)) return false;
  if (faction.unlockedTechs.has(node.id) || !prereqsMet(faction, node)) return false;
  const track = techTrack(node);
  if (getResearchPool(faction, track) < node.cost) return false;
  if (!spendResearch(faction, track, node.cost)) return false;

  faction.unlockedTechs.add(node.id);
  applyTechEffects(faction, node.effects);
  if (faction.researchTargets?.[track] === node.id) writeTarget(faction, track, undefined);
  ensureResearchGoals(faction);
  return true;
};

/**
 * Automatic purchases toward each track's goal: at most BALANCE.research.autoUnlocksPerTrack per track.
 * Returns the ids bought, capability track first.
 */
export const unlockAvailableTechs = (faction: FactionState): string[] => {
  const bought: string[] = [];
  for (const track of RESEARCH_TRACKS) {
    for (let i = 0; i < BALANCE.research.autoUnlocksPerTrack; i += 1) {
      const next = getNextStep(faction, track);
      if (!next) break;
      const stepTrack = techTrack(next);
      if (getResearchPool(faction, stepTrack) < next.cost) break;
      if (!purchaseTech(faction, next.id)) break;
      bought.push(next.id);
    }
  }
  return bought;
};

export const applyTechEffects = (faction: FactionState, effects: TechEffect[]): void => {
  for (const effect of effects) {
    switch (effect.kind) {
      case 'capability':
        applyScoreDelta(faction, 'capabilityScore', effect.delta);
        break;
      case 'safety':
        applyScoreDelta(faction, 'safetyScore', effect.delta);
        break;
      case 'resource':
        applyResourceDelta(faction, { [effect.key]: effect.delta });
        break;
      case 'stat':
        applyStatDelta(faction, effect.key, effect.delta);
        break;
      case 'unlockAgi':
        faction.canDeployAgi = true;
        break;
      default:
        break;
    }
  }
};
