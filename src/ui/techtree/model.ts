/**
 * model.ts: pure data for the tech tree screen. No DOM here, so layout,
 * paths and wording can be unit tested.
 */

import { TECH_TREE } from '../../data/techTree.js';
import { isTechAvailableForFaction } from '../../core/techAccess.js';
import { getResearchPerks, type ResearchPerks } from '../../core/researchStrategy.js';
import { humanLabel, signedDelta } from '../../core/effectFormatter.js';
import type { BranchId, FactionState, TechEffect, TechNode } from '../../core/types.js';
import { LANES, LANE_BRANCHES, getBranchLane, type Lane } from './forecastAdapter.js';

/* ------------------------------------------------------------------ */
/* Milestones                                                          */
/* ------------------------------------------------------------------ */

export interface TrainingRunSpec {
  computeThreshold: number;
  capital: number;
  quarters: number;
  lockedCompute: number;
}

export interface MilestoneInfo {
  id: string;
  label: string;
  kind: 'lab' | 'government';
  /** Spec R4 training-run requirements; static text until package E3 lands. */
  trainingRun?: TrainingRunSpec;
}

// Mirrors the milestone lists in researchStrategy.ts (not exported there) and
// the R4 table in Plans/OVERHAUL_V2.md. A unit test checks every id exists.
export const MILESTONES: MilestoneInfo[] = [
  { id: 'cap_foundation_model', label: 'Foundation model', kind: 'lab', trainingRun: { computeThreshold: 40, capital: 6, quarters: 1, lockedCompute: 15 } },
  { id: 'cap_reliable_agent', label: 'Reliable agents', kind: 'lab', trainingRun: { computeThreshold: 55, capital: 12, quarters: 2, lockedCompute: 25 } },
  { id: 'cap_ai_researcher', label: 'Automated AI research', kind: 'lab', trainingRun: { computeThreshold: 70, capital: 20, quarters: 2, lockedCompute: 35 } },
  { id: 'cap_agi_breakthrough', label: 'Deployment-ready system', kind: 'lab', trainingRun: { computeThreshold: 85, capital: 30, quarters: 3, lockedCompute: 45 } },
  { id: 'gov_model_eval_authority', label: 'Evaluation authority', kind: 'government' },
  { id: 'gov_incident_reporting_mandate', label: 'Incident reporting', kind: 'government' },
  { id: 'gov_treaty_verification_protocols', label: 'Treaty verification', kind: 'government' },
  { id: 'gov_global_safety_backstop', label: 'Global safety backstop', kind: 'government' },
];

const MILESTONE_BY_ID = new Map(MILESTONES.map((m) => [m.id, m]));
export const getMilestone = (id: string): MilestoneInfo | undefined => MILESTONE_BY_ID.get(id);

export const describeTrainingRun = (run: TrainingRunSpec): string => {
  const q = run.quarters === 1 ? '1 quarter' : `${run.quarters} quarters`;
  return `Training run: needs ${run.computeThreshold} free compute, ${run.capital} capital, ${q}; locks ${run.lockedCompute} compute while it runs.`;
};

/* ------------------------------------------------------------------ */
/* Plain-language effects and perks                                    */
/* ------------------------------------------------------------------ */

export const describeEffect = (effect: TechEffect): string => {
  switch (effect.kind) {
    case 'capability': return `${signedDelta(effect.delta)} capability`;
    case 'safety': return `${signedDelta(effect.delta)} safety`;
    case 'resource': return `${signedDelta(effect.delta)} ${humanLabel(effect.key).toLowerCase()}`;
    case 'stat': return `${signedDelta(effect.delta)} ${humanLabel(effect.key).toLowerCase()}`;
    case 'unlockAgi': return 'Unlocks AGI deployment';
    default: return '';
  }
};

export const describeEffects = (node: TechNode): string[] => node.effects.map(describeEffect).filter(Boolean);

const emptyFaction = (): FactionState => ({
  id: 'perk-probe',
  name: 'probe',
  type: 'lab',
  // Full compute so the compute-scaled scaling bonuses show at face value.
  resources: { compute: 60, cybersecurity: 0, capital: 0, influence: 0, trust: 0 },
  unlockedTechs: new Set<string>(),
} as unknown as FactionState);

const perkCache = new Map<string, string[]>();
const percent = (value: number): string => `${Math.round(value * 100)}%`;

/**
 * Perk lines for one technology, derived by asking `getResearchPerks` what a
 * faction owning only this technology would get. The tables stay in
 * researchStrategy.ts; this file holds no parallel list.
 */
export const getPerkLines = (techId: string): string[] => {
  const cached = perkCache.get(techId);
  if (cached) return cached;
  const baseline: ResearchPerks = getResearchPerks(emptyFaction());
  const probe = emptyFaction();
  probe.unlockedTechs.add(techId);
  const perks = getResearchPerks(probe);
  const lines: string[] = [];
  const dResearch = perks.researchMultiplier - baseline.researchMultiplier;
  const dCompute = perks.computeEfficiency - baseline.computeEfficiency;
  const dIncome = perks.automationIncome - baseline.automationIncome;
  if (dResearch > 0.0001) lines.push(`+${percent(dResearch)} research output`);
  if (dCompute > 0.0001) lines.push(`+${percent(dCompute)} compute efficiency`);
  if (dIncome > 0.0001) lines.push(`+${dIncome.toFixed(1)} automation income`);
  if (perks.inferenceUpkeep - baseline.inferenceUpkeep > 0.0001) lines.push('raises inference upkeep');
  if (perks.evaluations > 0) lines.push('adds evaluation coverage');
  if (perks.monitoring > 0) lines.push('adds monitoring coverage');
  if (perks.containment > 0) lines.push('adds containment coverage');
  perkCache.set(techId, lines);
  return lines;
};

/* ------------------------------------------------------------------ */
/* Graph, layout and state                                             */
/* ------------------------------------------------------------------ */

export const LAYOUT = {
  gutter: 150,
  colW: 296,
  rowH: 128,
  nodeW: 216,
  nodeH: 116,
  msW: 248,
  msH: 122,
  bandPad: 22,
  laneGap: 54,
  laneHead: 40,
  top: 16,
  right: 40,
} as const;

export interface PlacedNode {
  node: TechNode;
  lane: Lane;
  branch: BranchId;
  tier: number;
  x: number;
  y: number;
  w: number;
  h: number;
  milestone: boolean;
}

export interface PlacedBand {
  branch: BranchId;
  top: number;
  height: number;
}

export interface PlacedLane {
  lane: Lane;
  top: number;
  height: number;
  bands: PlacedBand[];
}

export interface TreeLayout {
  nodes: Map<string, PlacedNode>;
  order: PlacedNode[];
  lanes: PlacedLane[];
  edges: Array<{ from: string; to: string }>;
  parents: Map<string, string[]>;
  children: Map<string, string[]>;
  width: number;
  height: number;
  maxTier: number;
}

export interface LayoutOptions {
  /** Include technologies the faction cannot research (rendered dimmed). */
  showUnavailable: boolean;
  /** Restrict to these lanes (default: both). */
  lanes?: Lane[];
}

export const getVisibleTechs = (faction: FactionState, options: LayoutOptions): TechNode[] =>
  TECH_TREE.filter((node) => (options.showUnavailable || isTechAvailableForFaction(node, faction))
    && (!options.lanes || options.lanes.includes(getBranchLane(node.branch))));

/** Build the full graph layout. Tiers are longest-prerequisite-chain depth, left to right. */
export const buildLayout = (faction: FactionState, options: LayoutOptions): TreeLayout => {
  const visible = getVisibleTechs(faction, options);
  const ids = new Set(visible.map((n) => n.id));
  const nodeById = new Map(visible.map((n) => [n.id, n]));

  const depth = new Map<string, number>();
  const tierOf = (id: string, stack = new Set<string>()): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (stack.has(id)) return 0;
    stack.add(id);
    const node = nodeById.get(id)!;
    const ps = node.prereqs.filter((p) => ids.has(p));
    const d = ps.length === 0 ? 0 : 1 + Math.max(...ps.map((p) => tierOf(p, stack)));
    stack.delete(id);
    depth.set(id, d);
    return d;
  };
  visible.forEach((n) => tierOf(n.id));

  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const edges: Array<{ from: string; to: string }> = [];
  for (const node of visible) {
    parents.set(node.id, []);
    children.set(node.id, children.get(node.id) ?? []);
  }
  for (const node of visible) {
    for (const p of node.prereqs) {
      if (!ids.has(p)) continue;
      edges.push({ from: p, to: node.id });
      parents.get(node.id)!.push(p);
      children.get(p)!.push(node.id);
    }
  }

  const rowOf = new Map<string, number>();
  const nodes = new Map<string, PlacedNode>();
  const lanes: PlacedLane[] = [];
  let cursor: number = LAYOUT.top;
  let maxTier = 0;

  for (const lane of LANES) {
    const laneTop = cursor;
    cursor += LAYOUT.laneHead;
    const bands: PlacedBand[] = [];
    for (const branch of LANE_BRANCHES[lane]) {
      const inBand = visible.filter((n) => n.branch === branch);
      if (inBand.length === 0) continue;
      const maxD = Math.max(...inBand.map((n) => depth.get(n.id)!));
      let rows = 0;
      for (let d = 0; d <= maxD; d++) {
        const col = inBand.filter((n) => depth.get(n.id) === d);
        const desired = new Map<string, number>();
        for (const n of col) {
          const rs = parents.get(n.id)!.filter((p) => nodeById.get(p)!.branch === branch).map((p) => rowOf.get(p)!);
          desired.set(n.id, rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : Number.POSITIVE_INFINITY);
        }
        const key = (id: string): number => {
          const v = desired.get(id)!;
          return Number.isFinite(v) ? v : 1e9;
        };
        col.sort((a, b) => key(a.id) - key(b.id) || a.id.localeCompare(b.id));
        let next = 0;
        let free = 0; // rows for parentless nodes fill from the top
        for (const n of col) {
          const want = desired.get(n.id)!;
          let row = Number.isFinite(want) ? Math.max(Math.round(want), next) : Math.max(free, next);
          if (!Number.isFinite(want)) free = row + 1;
          rowOf.set(n.id, row);
          next = row + 1;
          rows = Math.max(rows, row + 1);
        }
      }
      const bandTop = cursor;
      const bandH = rows * LAYOUT.rowH + LAYOUT.bandPad;
      for (const n of inBand) {
        const milestone = MILESTONE_BY_ID.has(n.id);
        const w: number = milestone ? LAYOUT.msW : LAYOUT.nodeW;
        const h: number = milestone ? LAYOUT.msH : LAYOUT.nodeH;
        const cy = bandTop + LAYOUT.bandPad / 2 + rowOf.get(n.id)! * LAYOUT.rowH + LAYOUT.rowH / 2;
        const cx = LAYOUT.gutter + depth.get(n.id)! * LAYOUT.colW + LAYOUT.nodeW / 2;
        nodes.set(n.id, { node: n, lane, branch, tier: depth.get(n.id)!, x: cx - w / 2, y: cy - h / 2, w, h, milestone });
      }
      maxTier = Math.max(maxTier, maxD);
      bands.push({ branch, top: bandTop, height: bandH });
      cursor += bandH;
    }
    if (bands.length === 0) {
      cursor = laneTop;
      continue;
    }
    lanes.push({ lane, top: laneTop, height: cursor - laneTop, bands });
    cursor += LAYOUT.laneGap;
  }

  const order = [...nodes.values()];
  return {
    nodes,
    order,
    lanes: lanes.filter((l) => l.bands.length > 0),
    edges: edges.filter((e) => nodes.has(e.from) && nodes.has(e.to)),
    parents,
    children,
    width: LAYOUT.gutter + (maxTier + 1) * LAYOUT.colW + LAYOUT.right,
    height: cursor - LAYOUT.laneGap + LAYOUT.top,
    maxTier,
  };
};

export type TechStatus = 'owned' | 'available' | 'locked' | 'unavailable';

export const getTechStatus = (faction: FactionState, node: TechNode): TechStatus => {
  if (faction.unlockedTechs.has(node.id)) return 'owned';
  if (!isTechAvailableForFaction(node, faction)) return 'unavailable';
  return node.prereqs.every((p) => faction.unlockedTechs.has(p)) ? 'available' : 'locked';
};

export const STATUS_LABELS: Record<TechStatus, string> = {
  owned: 'Owned',
  available: 'Available',
  locked: 'Locked',
  unavailable: 'Not for your faction',
};

/** All ancestors (prerequisites, transitively) the faction does not yet own, plus the node itself. */
export const getPathIds = (faction: FactionState, techId: string): Set<string> => {
  const byId = new Map(TECH_TREE.map((n) => [n.id, n]));
  const out = new Set<string>();
  const visit = (id: string): void => {
    if (out.has(id) || faction.unlockedTechs.has(id)) return;
    const node = byId.get(id);
    if (!node) return;
    out.add(id);
    node.prereqs.forEach(visit);
  };
  visit(techId);
  return out;
};

export const matchesSearch = (node: TechNode, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return node.name.toLowerCase().includes(q) || node.id.toLowerCase().includes(q);
};

export { getBranchLane };
