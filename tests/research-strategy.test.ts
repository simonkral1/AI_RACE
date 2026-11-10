import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import {
  getResearchMilestone,
  getResearchPerks,
} from '../src/core/researchStrategy.js';
import {
  purchaseTech,
  setResearchTarget,
  unlockAvailableTechs,
} from '../src/core/tech.js';
import { setUnifiedResearchPool } from '../src/core/research.js';

describe('strategic research', () => {
  it('saves toward a locked target and purchases at most one prerequisite per call', () => {
    const faction = createInitialState().factions.us_lab_a;
    setResearchTarget(faction, 'cap_compute_optimal_training');
    setUnifiedResearchPool(faction, 17);

    expect(unlockAvailableTechs(faction)).toEqual(['cap_foundation_model']);
    expect(faction.unlockedTechs.has('cap_tool_use')).toBe(false);

    // The target remains the plan: with nine RP, its long-context prerequisite
    // is not affordable and no unrelated cheap node is bought.
    expect(unlockAvailableTechs(faction)).toEqual([]);
    expect(faction.researchTarget).toBe('cap_compute_optimal_training');

    setUnifiedResearchPool(faction, 19);
    expect(unlockAvailableTechs(faction)).toEqual(['cap_long_context']);
    expect(faction.unlockedTechs.has('cap_compute_optimal_training')).toBe(false);
  });

  it('rejects inaccessible, duplicate, unaffordable, and prereq-invalid purchases', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    const government = state.factions.us_gov;

    expect(setResearchTarget(government, 'cap_foundation_model')).toBe(false);
    setUnifiedResearchPool(lab, 100);
    expect(purchaseTech(lab, 'cap_compute_optimal_training')).toBe(false);
    expect(purchaseTech(lab, 'cap_foundation_model')).toBe(true);
    expect(purchaseTech(lab, 'cap_foundation_model')).toBe(false);
  });

  it('reports milestones by actual unlocked nodes and derives path perks', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    const government = state.factions.us_gov;

    expect(getResearchMilestone(lab)).toMatchObject({
      index: 0,
      progress: 0,
      nextTechId: 'cap_foundation_model',
    });
    lab.unlockedTechs.add('cap_foundation_model');
    lab.unlockedTechs.add('cap_tool_use');
    lab.unlockedTechs.add('cap_reliable_agent');
    lab.unlockedTechs.add('safe_evals_framework');
    lab.unlockedTechs.add('safe_cot_monitoring');
    lab.unlockedTechs.add('safe_sandboxing');
    const perks = getResearchPerks(lab);
    expect(perks.researchMultiplier).toBeGreaterThan(1);
    expect(perks.automationIncome).toBeGreaterThan(0);
    expect(perks.evaluations).toBe(1);
    expect(perks.monitoring).toBe(1);
    expect(perks.containment).toBe(1);

    government.unlockedTechs.add('gov_model_eval_authority');
    expect(getResearchMilestone(government).nextTechId).toBe('gov_incident_reporting_mandate');
  });
});
