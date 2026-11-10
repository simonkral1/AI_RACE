import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import {
  getResearchMilestone,
  getResearchPerks,
  getTrainingRunPerks,
} from '../src/core/researchStrategy.js';
import { purchaseTech, setResearchTarget, unlockAvailableTechs } from '../src/core/tech.js';
import { setResearchPool } from '../src/core/research.js';

describe('strategic research', () => {
  it('starts a project through the compatibility wrapper and completes it at most once per track per call', () => {
    const faction = createInitialState().factions.us_lab_a;
    expect(setResearchTarget(faction, 'cap_foundation_model')).toBe(true);
    setResearchPool(faction, 'capability', 17);
    expect(unlockAvailableTechs(faction)).toEqual([]);
    setResearchPool(faction, 'capability', 19);
    expect(unlockAvailableTechs(faction)).toEqual([]);
    setResearchPool(faction, 'capability', 21);
    expect(unlockAvailableTechs(faction)).toEqual(['cap_foundation_model']);
    expect(faction.researchTarget).toBeUndefined();
    // The next project is not picked for the faction.
    setResearchPool(faction, 'capability', 500);
    expect(unlockAvailableTechs(faction)).toEqual([]);
  });

  it('rejects inaccessible, duplicate, unaffordable, and prereq-invalid purchases', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    const government = state.factions.us_gov;

    expect(setResearchTarget(government, 'cap_foundation_model')).toBe(false);
    setResearchPool(lab, 'capability', 100);
    expect(purchaseTech(lab, 'cap_reliable_agent')).toBe(false);
    expect(purchaseTech(lab, 'cap_foundation_model')).toBe(true);
    expect(purchaseTech(lab, 'cap_foundation_model')).toBe(false);
  });

  it('reports milestones by the milestone nodes owned and derives perks from the bets', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    const government = state.factions.us_gov;

    expect(getResearchMilestone(lab)).toMatchObject({ index: 0, progress: 0, nextTechId: 'cap_foundation_model' });
    lab.unlockedTechs.add('cap_foundation_model');
    lab.unlockedTechs.add('cap_agents');
    lab.unlockedTechs.add('cap_reliable_agent');
    lab.unlockedTechs.add('safe_interp_1');
    lab.unlockedTechs.add('safe_align_1');
    lab.unlockedTechs.add('cap_scale_that_does_not_exist'); // inert history from an old save
    const perks = getResearchPerks(lab);
    expect(perks.researchMult).toBeCloseTo(1.2);
    expect(perks.productIncomePerProduct).toBe(1);
    expect(perks.bandHalfWidthDelta).toBeCloseTo(-0.05);
    expect(perks.assuranceDecayDelta).toBeCloseTo(-0.07);
    expect(getResearchMilestone(lab).index).toBe(2);

    government.unlockedTechs.add('gov_model_eval_authority');
    expect(getResearchMilestone(government).nextTechId).toBe('gov_incident_reporting_mandate');
  });

  it('exposes the training-run perks in one place for the later package', () => {
    const lab = createInitialState().factions.us_lab_a;
    lab.unlockedTechs.add('cap_scale');
    lab.unlockedTechs.add('cap_crash_program');
    expect(getTrainingRunPerks(lab)).toMatchObject({ runThresholdDelta: 15, runCapitalMult: 1.3, finalRunDurationDelta: -1, finalRunThresholdDelta: -10 });
  });
});
