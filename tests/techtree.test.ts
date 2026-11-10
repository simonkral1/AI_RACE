import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { TECH_TREE } from '../src/data/techTree.js';
import { setUnifiedResearchPool } from '../src/core/research.js';
import {
  LANE_BRANCHES,
  getBranchLane,
  getMissingPath,
  getResearchGoals,
  getTechEta,
} from '../src/ui/techtree/forecastAdapter.js';
import {
  MILESTONES,
  buildLayout,
  describeEffects,
  getMilestone,
  getPathIds,
  getPerkLines,
  getTechStatus,
} from '../src/ui/techtree/model.js';

const state = createInitialState();
const lab = state.factions.us_lab_a;
const gov = Object.values(state.factions).find((f) => f.type === 'government')!;

describe('tech tree lanes', () => {
  it('maps branches to lanes per spec R2', () => {
    expect(getBranchLane('capabilities')).toBe('capability');
    expect(getBranchLane('ops')).toBe('capability');
    expect(getBranchLane('hardPower')).toBe('capability');
    expect(getBranchLane('safety')).toBe('assurance');
    expect(getBranchLane('policy')).toBe('assurance');
    expect(LANE_BRANCHES.capability).toEqual(['capabilities', 'ops', 'hardPower']);
  });
});

describe('tech tree layout', () => {
  for (const [label, faction] of [['lab', lab], ['government', gov]] as const) {
    for (const showUnavailable of [false, true]) {
      it(`places every ${label} node inside the canvas without overlap (showUnavailable=${showUnavailable})`, () => {
        const layout = buildLayout(faction, { showUnavailable });
        expect(layout.order.length).toBeGreaterThan(40);
        for (const p of layout.order) {
          expect(p.x).toBeGreaterThanOrEqual(0);
          expect(p.y).toBeGreaterThanOrEqual(0);
          expect(p.x + p.w).toBeLessThanOrEqual(layout.width);
          expect(p.y + p.h).toBeLessThanOrEqual(layout.height);
        }
        for (let i = 0; i < layout.order.length; i++) {
          for (let j = i + 1; j < layout.order.length; j++) {
            const a = layout.order[i];
            const b = layout.order[j];
            const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
            expect(overlap, `${a.node.id} overlaps ${b.node.id}`).toBe(false);
          }
        }
        // Prerequisites always sit in an earlier tier.
        for (const e of layout.edges) {
          expect(layout.nodes.get(e.from)!.tier).toBeLessThan(layout.nodes.get(e.to)!.tier);
        }
      });
    }
  }

  it('hides technologies the faction cannot research unless asked', () => {
    const labOnly = buildLayout(lab, { showUnavailable: false });
    expect([...labOnly.nodes.keys()].some((id) => id.startsWith('gov_'))).toBe(false);
    const all = buildLayout(lab, { showUnavailable: true });
    expect(all.nodes.size).toBe(TECH_TREE.length);
  });

  it('can restrict to one lane', () => {
    const layout = buildLayout(lab, { showUnavailable: false, lanes: ['assurance'] });
    expect(layout.lanes.map((l) => l.lane)).toEqual(['assurance']);
    expect(layout.order.every((p) => p.lane === 'assurance')).toBe(true);
  });
});

describe('milestones', () => {
  it('are real technologies and are flagged larger in the layout', () => {
    const layout = buildLayout(lab, { showUnavailable: true });
    for (const m of MILESTONES) {
      expect(TECH_TREE.some((n) => n.id === m.id), m.id).toBe(true);
      const placed = layout.nodes.get(m.id)!;
      const plain = layout.order.find((p) => !p.milestone)!;
      expect(placed.milestone).toBe(true);
      expect(placed.w).toBeGreaterThan(plain.w);
    }
  });

  it('carry the R4 training-run numbers for labs', () => {
    expect(getMilestone('cap_foundation_model')?.trainingRun).toEqual({ computeThreshold: 40, capital: 6, quarters: 1, lockedCompute: 15 });
    expect(getMilestone('cap_agi_breakthrough')?.trainingRun).toEqual({ computeThreshold: 85, capital: 30, quarters: 3, lockedCompute: 45 });
    expect(getMilestone('gov_global_safety_backstop')?.trainingRun).toBeUndefined();
  });
});

describe('plain-language effects and perks', () => {
  it('derives perks from researchStrategy tables', () => {
    expect(getPerkLines('cap_ai_researcher')).toContain('+20% research output');
    expect(getPerkLines('cap_ai_researcher').some((l) => l.includes('automation income'))).toBe(true);
    expect(getPerkLines('safe_evals_framework')).toContain('adds evaluation coverage');
    expect(getPerkLines('cap_chain_of_thought')).toContain('raises inference upkeep');
    expect(getPerkLines('safe_sandboxing')).toContain('adds containment coverage');
    expect(getPerkLines('ops_next_gen_chips').some((l) => l.includes('compute efficiency'))).toBe(true);
    expect(getPerkLines('pol_mutual_inspection')).toEqual([]);
  });

  it('describes stat effects', () => {
    const node = TECH_TREE.find((n) => n.id === 'cap_foundation_model')!;
    expect(describeEffects(node).join(' ')).toMatch(/capability/);
  });
});

describe('paths and eta', () => {
  it('lists the missing prerequisites in order, target last', () => {
    const fresh = createInitialState().factions.us_lab_a;
    const path = getMissingPath(fresh, 'cap_compute_optimal_training');
    expect(path[path.length - 1].id).toBe('cap_compute_optimal_training');
    expect(path.map((n) => n.id)).toContain('cap_foundation_model');
    expect([...getPathIds(fresh, 'cap_compute_optimal_training')].sort()).toEqual(path.map((n) => n.id).sort());
  });

  it('estimates quarters from the pool and income, with a one-unlock-per-quarter floor', () => {
    const s = createInitialState();
    const f = s.factions.us_lab_a;
    setUnifiedResearchPool(f, 1000);
    const eta = getTechEta(s, f, 'cap_compute_optimal_training');
    expect(eta.remainingTechs).toBeGreaterThan(1);
    expect(eta.shortfall).toBe(0);
    expect(eta.etaQuarters).toBe(eta.remainingTechs);

    setUnifiedResearchPool(f, 0);
    const slow = getTechEta(s, f, 'cap_agi_breakthrough');
    expect(slow.etaQuarters).toBeGreaterThan(slow.remainingTechs);
    expect(slow.lane).toBe('capability');
  });

  it('reports owned and unavailable technologies', () => {
    const s = createInitialState();
    const f = s.factions.us_lab_a;
    f.unlockedTechs.add('cap_foundation_model');
    expect(getTechEta(s, f, 'cap_foundation_model').etaQuarters).toBe(0);
    expect(getTechEta(s, f, 'gov_model_eval_authority').etaQuarters).toBeNull();
    const node = TECH_TREE.find((n) => n.id === 'gov_model_eval_authority')!;
    expect(getTechStatus(f, node)).toBe('unavailable');
  });

  it('files the single current goal under its lane', () => {
    const f = createInitialState().factions.us_lab_a;
    f.researchTarget = 'safe_evals_framework';
    expect(getResearchGoals(f)).toEqual({ assurance: 'safe_evals_framework' });
  });
});
