/**
 * forecastAdapter.ts: the one seam between the tech tree screen and the
 * research economy.
 *
 * Package E1 replaces the unified research pool with two pools (capability,
 * safety) and one goal per lane, and exposes `getResearchForecast` from
 * `src/core/forecast.ts`. When that lands, only this file changes: swap the
 * body of `getTechEta` to read `getResearchForecast(state, faction.id)[lane]`
 * (pool, incomePerQuarter, etaQuarters) and `getResearchGoals` to read
 * `campaign.factions[id].researchTargets`. The screen never computes research
 * economics itself.
 */

import { TECH_TREE } from '../../data/techTree.js';
import { isTechAvailableForFaction } from '../../core/techAccess.js';
import { getResearchPerks } from '../../core/researchStrategy.js';
import { getUnifiedResearchPool } from '../../core/research.js';
import type { BranchId, FactionState, GameState, TechNode } from '../../core/types.js';

export type Lane = 'capability' | 'assurance';

export const LANES: Lane[] = ['capability', 'assurance'];

export const LANE_LABELS: Record<Lane, string> = {
  capability: 'Capability',
  assurance: 'Assurance',
};

export const BRANCH_LABELS: Record<BranchId, string> = {
  capabilities: 'Capabilities',
  ops: 'Operations',
  hardPower: 'Hard power',
  safety: 'Safety',
  policy: 'Policy',
};

/** Bands (branches) in display order inside each lane. */
export const LANE_BRANCHES: Record<Lane, BranchId[]> = {
  capability: ['capabilities', 'ops', 'hardPower'],
  assurance: ['safety', 'policy'],
};

/** Branch to lane mapping (spec R2: capabilities/ops/hardPower are capability; safety/policy are assurance). */
export const getBranchLane = (branch: BranchId): Lane =>
  branch === 'safety' || branch === 'policy' ? 'assurance' : 'capability';

export interface TechEta {
  techId: string;
  lane: Lane;
  /** Technologies still to buy, including the target itself. */
  remainingTechs: number;
  /** Sum of the costs of those technologies. */
  totalRemainingCost: number;
  /** Research already banked in the pool that feeds this lane. */
  pool: number;
  /** Research still to earn after spending the pool. */
  shortfall: number;
  /** Expected research per quarter at current posture. */
  incomePerQuarter: number;
  /** Quarters until the target is owned; null when it cannot be reached. */
  etaQuarters: number | null;
  owned: boolean;
}

const byId = new Map(TECH_TREE.map((node) => [node.id, node]));

/** Techs that must still be bought to own `techId` (target included), prerequisites first. */
export const getMissingPath = (faction: FactionState, techId: string): TechNode[] => {
  const seen = new Set<string>();
  const out: TechNode[] = [];
  const visit = (id: string): void => {
    if (seen.has(id) || faction.unlockedTechs.has(id)) return;
    seen.add(id);
    const node = byId.get(id);
    if (!node || !isTechAvailableForFaction(node, faction)) return;
    node.prereqs.forEach(visit);
    out.push(node);
  };
  visit(techId);
  return out;
};

/** Research per quarter at current state; mirrors the engine's income line until E1's forecast exists. */
const estimateIncome = (faction: FactionState): number => {
  const base = faction.type === 'lab'
    ? 10 + faction.resources.compute * 0.065 + faction.resources.capital * 0.025 + faction.resources.cybersecurity * 0.035
    : 9 + faction.resources.influence * 0.05 + faction.resources.trust * 0.02;
  return Math.max(0, base * getResearchPerks(faction).researchMultiplier);
};

export const getTechEta = (state: GameState, faction: FactionState, techId: string): TechEta => {
  void state; // E1: the forecast is read from state; today the faction is enough.
  const node = byId.get(techId);
  const lane = getBranchLane(node?.branch ?? 'capabilities');
  const owned = faction.unlockedTechs.has(techId);
  const path = node && !owned ? getMissingPath(faction, techId) : [];
  const total = path.reduce((sum, tech) => sum + tech.cost, 0);
  const pool = getUnifiedResearchPool(faction);
  const income = estimateIncome(faction);
  const shortfall = Math.max(0, total - pool);
  let etaQuarters: number | null;
  if (owned) etaQuarters = 0;
  else if (!node || path.length === 0 || !isTechAvailableForFaction(node, faction)) etaQuarters = null;
  else if (shortfall === 0) etaQuarters = path.length; // pacing floor: one unlock per quarter
  else if (income <= 0) etaQuarters = null;
  else etaQuarters = Math.max(path.length, Math.ceil(shortfall / income));
  return { techId, lane, remainingTechs: path.length, totalRemainingCost: total, pool, shortfall, incomePerQuarter: income, etaQuarters, owned };
};

/** Current research goal per lane. Today there is one goal, filed under the lane of its branch. */
export const getResearchGoals = (faction: FactionState): Partial<Record<Lane, string>> => {
  const goals: Partial<Record<Lane, string>> = {};
  const target = faction.researchTarget ? byId.get(faction.researchTarget) : undefined;
  if (target) goals[getBranchLane(target.branch)] = target.id;
  return goals;
};

/** Research pool shown in the header, per lane. Today both lanes share one pool. */
export const getResearchPools = (faction: FactionState): { shared: boolean; capability: number; assurance: number } => {
  const pool = getUnifiedResearchPool(faction);
  return { shared: true, capability: pool, assurance: pool };
};
