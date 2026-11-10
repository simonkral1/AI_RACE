import { TECH_TREE } from '../data/techTree.js';
import { isTechAvailableForFaction } from './techAccess.js';
import { getUnifiedResearchPool, spendUnifiedResearch } from './research.js';
import {
  getDefaultResearchTarget,
  getResearchDoctrinePriority,
  isStrategicTarget,
} from './researchStrategy.js';
import { FactionState, TechEffect, TechNode } from './types.js';
import { applyResourceDelta, applyScoreDelta, applyStatDelta } from './stats.js';

const byId = new Map(TECH_TREE.map((node) => [node.id, node]));

const prereqsMet = (faction: FactionState, node: TechNode): boolean =>
  node.prereqs.every((id) => faction.unlockedTechs.has(id));

const isAvailable = (faction: FactionState, node: TechNode): boolean =>
  isTechAvailableForFaction(node, faction) && !faction.unlockedTechs.has(node.id);

/** Find the first missing node on a target's dependency path. */
const nextOnPath = (
  faction: FactionState,
  targetId: string,
  seen = new Set<string>(),
): TechNode | null => {
  if (seen.has(targetId)) return null;
  seen.add(targetId);
  const target = byId.get(targetId);
  if (!target || !isAvailable(faction, target)) return null;

  const missing = target.prereqs
    .filter((id) => !faction.unlockedTechs.has(id))
    .map((id) => byId.get(id))
    .filter((node): node is TechNode => node !== undefined && isAvailable(faction, node))
    .sort((a, b) => {
      const doctrine = getResearchDoctrinePriority(faction, a.id) - getResearchDoctrinePriority(faction, b.id);
      if (doctrine !== 0) return doctrine;
      return a.cost - b.cost;
    });

  for (const prereq of missing) {
    const next = nextOnPath(faction, prereq.id, seen);
    if (next) return next;
  }
  if (target.prereqs.some((id) => !faction.unlockedTechs.has(id))) return null;
  return target;
};

const chooseDefaultTarget = (faction: FactionState): string | null => {
  const candidate = getDefaultResearchTarget(faction);
  if (candidate && isStrategicTarget(faction, candidate)) return candidate;

  const focus = faction.researchFocus;
  const eligible = TECH_TREE
    .filter((node) => isAvailable(faction, node))
    .filter((node) => !focus || node.branch === focus)
    .sort((a, b) => b.prereqs.length - a.prereqs.length || b.cost - a.cost);
  return eligible[0]?.id ?? null;
};

/** Remaining dependency cost and the one-unlock-per-quarter pacing floor. */
export const getResearchPlan = (faction: FactionState): { remainingResearch: number; remainingTechs: number; nextTechId: string | null; nextCost: number } | null => {
  if (!faction.researchTarget || !isStrategicTarget(faction, faction.researchTarget)) return null;
  const path = new Set<string>();
  const visit = (id: string): void => {
    if (path.has(id) || faction.unlockedTechs.has(id)) return;
    const node = byId.get(id);
    if (!node || !isTechAvailableForFaction(node, faction)) return;
    path.add(id);
    node.prereqs.forEach(visit);
  };
  visit(faction.researchTarget);
  const next = nextOnPath(faction, faction.researchTarget);
  const cost = [...path].reduce((sum, id) => sum + byId.get(id)!.cost, 0);
  return { remainingResearch: Math.max(0, cost - getUnifiedResearchPool(faction)), remainingTechs: path.size, nextTechId: next?.id ?? null, nextCost: next?.cost ?? 0 };
};

export const setResearchTarget = (faction: FactionState, techId: string): boolean => {
  const node = byId.get(techId);
  if (!node || !isTechAvailableForFaction(node, faction) || faction.unlockedTechs.has(techId)) return false;
  faction.researchTarget = techId;
  return true;
};

export const purchaseTech = (faction: FactionState, techId: string): boolean => {
  const node = byId.get(techId);
  if (!node || !isTechAvailableForFaction(node, faction)) return false;
  if (faction.unlockedTechs.has(node.id) || !prereqsMet(faction, node)) return false;
  if (getUnifiedResearchPool(faction) < node.cost) return false;
  if (!spendUnifiedResearch(faction, node.cost)) return false;

  faction.unlockedTechs.add(node.id);
  applyTechEffects(faction, node.effects);
  if (faction.researchTarget === node.id) faction.researchTarget = undefined;
  return true;
};

export const unlockAvailableTechs = (faction: FactionState): string[] => {
  let targetId = faction.researchTarget;
  if (!targetId || !isStrategicTarget(faction, targetId)) {
    targetId = chooseDefaultTarget(faction) ?? undefined;
    if (targetId) faction.researchTarget = targetId;
  }
  if (!targetId) return [];

  const next = nextOnPath(faction, targetId);
  if (!next || getUnifiedResearchPool(faction) < next.cost) return [];
  return purchaseTech(faction, next.id) ? [next.id] : [];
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
