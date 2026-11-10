import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { applyTechEffects, purchaseTech, unlockAvailableTechs } from '../src/core/tech.js';
import { chooseResearch } from '../src/core/researchChoice.js';
import { getResearchPool, setResearchPool } from '../src/core/research.js';
import { TECH_TREE } from '../src/data/techTree.js';
import { RESEARCH_BETS } from '../src/data/researchBets.js';

describe('tech unlocks', () => {
  it('completes a chosen project when the pool covers its cost, and only then', () => {
    const state = createInitialState();
    const faction = state.factions['us_lab_a'];
    setResearchPool(faction, 'capability', 20);

    // Nothing is chosen for the faction: with no project the pool just sits.
    expect(unlockAvailableTechs(faction)).toEqual([]);
    expect(chooseResearch(state, faction.id, 'cap_foundation_model')).toEqual({ ok: true });
    expect(unlockAvailableTechs(faction)).toContain('cap_foundation_model');
    expect(faction.unlockedTechs.has('cap_foundation_model')).toBe(true);
    expect(getResearchPool(faction, 'capability')).toBeLessThan(20);
    expect(faction.researchProjects?.capability).toBeUndefined();
  });

  it('plays on the research bets: the tech list is derived from them', () => {
    expect(TECH_TREE).toHaveLength(RESEARCH_BETS.length);
    expect(TECH_TREE.find((entry) => entry.id === 'cap_scale')).toMatchObject({ kind: 'fork', fork: 'cap_build', track: 'capability' });
    expect(TECH_TREE.find((entry) => entry.id === 'safe_interp_2')?.prereqs).toContain('safe_interp_1');
    expect(TECH_TREE.find((entry) => entry.id === 'cap_reliable_agent')?.anyOf).toEqual(['cap_scale', 'cap_agents', 'cap_reasoning']);
    // The old 162-node tree is gone.
    expect(TECH_TREE.find((entry) => entry.id === 'gov_hp_force_modernization')).toBeUndefined();
  });

  it('applies hard-power stat effects from tech unlocks', () => {
    const state = createInitialState();
    const faction = state.factions['us_gov'];
    const before = faction.hardPower;

    applyTechEffects(faction, [{ kind: 'stat', key: 'hardPower', delta: 5 }]);

    expect(faction.hardPower).toBeGreaterThan(before);
  });

  it('purchaseTech is a compatibility wrapper that obeys the same rules as choosing', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    setResearchPool(lab, 'capability', 400);
    expect(purchaseTech(lab, 'cap_scale')).toBe(false); // needs the foundation model
    expect(purchaseTech(lab, 'cap_foundation_model')).toBe(true);
    expect(purchaseTech(lab, 'cap_foundation_model')).toBe(false);
    expect(purchaseTech(lab, 'cap_scale')).toBe(true);
    expect(purchaseTech(lab, 'cap_agents')).toBe(false); // the fork is closed
  });
});
