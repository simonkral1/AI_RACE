import { describe, expect, it } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { applyNarrativeEffects } from '../../src/ai/narrativeAI.js';

describe('narrative effects', () => {
  it('only emits prose and leaves canonical game state unchanged', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    lab.resources.compute = 41;
    lab.research.capabilities = 40;
    const before = {
      resources: { ...lab.resources },
      capabilityScore: lab.capabilityScore,
      safetyScore: lab.safetyScore,
      research: { ...lab.research },
      unlockedTechs: [...lab.unlockedTechs],
      globalSafety: state.globalSafety,
    };

    const logs = applyNarrativeEffects(state, {
      effects: [
        { kind: 'resource', factionId: lab.id, key: 'compute', delta: 9, reason: 'a promising contract' },
        { kind: 'score', factionId: lab.id, key: 'capabilityScore', delta: 4 },
        { kind: 'research', factionId: lab.id, branch: 'capabilities', delta: 16 },
        { kind: 'unlock', factionId: lab.id, techId: 'some-tech' },
        { kind: 'log', message: 'Rivals are watching.' },
      ],
      summary: 'The directive creates pressure.',
    });

    expect(logs).toEqual(expect.arrayContaining([
      expect.stringContaining('would gain 9 compute'),
      expect.stringContaining('would improve capabilityScore'),
      expect.stringContaining('would advance 16 RP'),
      expect.stringContaining('would consider unlocking some-tech'),
      'Rivals are watching.',
      'Narrative: The directive creates pressure.',
    ]));
    expect({
      resources: lab.resources,
      capabilityScore: lab.capabilityScore,
      safetyScore: lab.safetyScore,
      research: lab.research,
      unlockedTechs: [...lab.unlockedTechs],
      globalSafety: state.globalSafety,
    }).toEqual({ ...before, resources: before.resources, research: before.research });
  });
});
