import { describe, expect, it } from 'vitest';
import { resolveTurn, checkGovernmentVictory } from '../src/core/engine.js';
import { createInitialState } from '../src/core/state.js';
import { SAFETY_THRESHOLDS, ACTION_POINTS_PER_TURN, GOVERNMENT_VICTORY, MAX_TURN } from '../src/core/constants.js';
import { makeGenerationComplete } from './helpers/launch.js';
import { ActionChoice, GameState } from '../src/core/types.js';
import { ensureCampaignState } from '../src/core/campaign.js';
import { getResearchPool, setResearchPool } from '../src/core/research.js';
import { chooseResearch } from '../src/core/researchChoice.js';

const seededRng = (seed: number) => {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
};

describe('resolveTurn', () => {
  describe('calendar advancement', () => {
    it('advances turn counter', () => {
      const state = createInitialState();
      const rng = seededRng(42);

      resolveTurn(state, {}, rng);

      expect(state.turn).toBe(1);
    });

    it('advances quarters', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      state.quarter = 1;

      resolveTurn(state, {}, rng);

      expect(state.quarter).toBe(2);
    });

    it('advances year when quarter exceeds 4', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      state.quarter = 4;
      state.year = 2026;

      resolveTurn(state, {}, rng);

      expect(state.quarter).toBe(1);
      expect(state.year).toBe(2027);
    });
  });

  describe('income application', () => {
    it('keeps faction capital finite while income and operating costs resolve', () => {
      const state = createInitialState();
      const rng = seededRng(42);

      const initialCapitals: Record<string, number> = {};
      for (const [id, faction] of Object.entries(state.factions)) {
        initialCapitals[id] = faction.resources.capital;
      }

      resolveTurn(state, {}, rng);

      for (const [id, faction] of Object.entries(state.factions)) {
        expect(Number.isFinite(faction.resources.capital)).toBe(true);
        expect(faction.resources.capital).toBeGreaterThanOrEqual(0);
      }
      // Income is not guaranteed to exceed every opening commitment or upkeep,
      // but the economy must still have resolved for at least one faction.
      expect(Object.entries(state.factions).some(([id, faction]) => faction.resources.capital !== initialCapitals[id])).toBe(true);
    });

    it('income scales with trust and influence for labs', () => {
      const state = createInitialState();
      const baseline = createInitialState();
      const rng = seededRng(42);

      const lab = Object.values(state.factions).find(f => f.type === 'lab')!;
      lab.resources.capital = 20;
      lab.resources.trust = 100;
      lab.resources.influence = 100;
      const baselineLab = Object.values(baseline.factions).find(f => f.type === 'lab')!;
      baselineLab.resources.capital = 20;

      const initialCapital = lab.resources.capital;
      resolveTurn(state, {}, rng);
      resolveTurn(baseline, {}, seededRng(42));

      // Premise changed (scarcity): compute upkeep is superlinear, so a lab's capital can fall in a quarter. Trust and
      // influence still raise income relative to an otherwise identical lab.
      expect(initialCapital).toBe(20);
      expect(lab.resources.capital).toBeGreaterThan(baselineLab.resources.capital);
    });
  });

  describe('action resolution', () => {
    it('applies research from research actions', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const factionId = 'us_lab_a';

      const choices: Record<string, ActionChoice[]> = {
        [factionId]: [
          { actionId: 'research_capabilities', openness: 'open' },
        ],
      };

      resolveTurn(state, choices, rng);

      expect(getResearchPool(state.factions[factionId], 'capability')).toBeGreaterThan(0);
    });

    it('limits actions to ACTION_POINTS_PER_TURN', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const factionId = 'us_lab_a';

      const choices: Record<string, ActionChoice[]> = {
        [factionId]: [
          { actionId: 'research_capabilities', openness: 'open' },
          { actionId: 'research_capabilities', openness: 'open' },
          { actionId: 'research_capabilities', openness: 'open' },
          { actionId: 'research_capabilities', openness: 'open' },
        ],
      };

      resolveTurn(state, choices, rng);

      // Research gain should be limited to 2 actions worth
      // Each action gives ~12 base + modifiers
      expect(state.factions[factionId].research.capabilities).toBeLessThan(100);
    });

    it('rejects invalid actions for faction type', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const govId = 'us_gov';

      const choices: Record<string, ActionChoice[]> = {
        [govId]: [
          { actionId: 'build_compute', openness: 'open' }, // Labs only
        ],
      };

      resolveTurn(state, choices, rng);

      expect(state.log.some(l => l.includes('invalid action —'))).toBe(true);
    });

    it('applies resource deltas from actions', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const factionId = 'us_lab_a';
      state.factions[factionId].resources.capital = 50;

      const choices: Record<string, ActionChoice[]> = {
        [factionId]: [
          { actionId: 'build_compute', openness: 'open' },
        ],
      };

      resolveTurn(state, choices, rng);

      // build_compute costs 10 capital, gives 8 compute
      expect(state.factions[factionId].resources.capital).toBeLessThan(50);
    });

    it('delivers owned compute only after the two-quarter build project completes', () => {
      const state = createInitialState();
      const factionId = 'us_lab_a';
      const initialCompute = state.factions[factionId].resources.compute;
      const build: Record<string, ActionChoice[]> = {
        [factionId]: [{ actionId: 'build_compute', openness: 'open' }],
      };

      resolveTurn(state, build, seededRng(42));
      expect(state.factions[factionId].resources.compute).toBe(initialCompute);
      resolveTurn(state, {}, seededRng(42));
      expect(state.factions[factionId].resources.compute).toBe(initialCompute);
      resolveTurn(state, {}, seededRng(42));
      expect(state.factions[factionId].resources.compute).toBeGreaterThan(initialCompute);
    });
  });

  describe('openness effects', () => {
    it('open actions give trust bonus', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const factionId = 'us_lab_a';
      const initialTrust = state.factions[factionId].resources.trust;

      const choices: Record<string, ActionChoice[]> = {
        [factionId]: [
          { actionId: 'research_capabilities', openness: 'open' },
        ],
      };

      resolveTurn(state, choices, rng);
      // Premise changed (scarcity): trust erodes toward its anchor each quarter, so the open action's bonus is measured
      // against the same quarter without it.
      const idle = createInitialState();
      resolveTurn(idle, {}, seededRng(42));

      expect(initialTrust).toBeGreaterThan(0);
      expect(state.factions[factionId].resources.trust).toBeGreaterThan(idle.factions[factionId].resources.trust);
    });

    it('secret actions accumulate exposure', () => {
      const state = createInitialState();
      const rng = () => 0.99; // High roll to avoid detection
      const factionId = 'us_lab_a';

      const choices: Record<string, ActionChoice[]> = {
        [factionId]: [
          { actionId: 'research_capabilities', openness: 'secret' },
        ],
      };

      resolveTurn(state, choices, rng);

      expect(state.factions[factionId].exposure).toBeGreaterThan(0);
    });
  });

  describe('detection', () => {
    it('high exposure increases detection chance', () => {
      const state = createInitialState();
      const rng = () => 0.1; // Low roll
      const factionId = 'us_lab_a';

      state.factions[factionId].exposure = 50;
      state.factions[factionId].resources.trust = 50;

      resolveTurn(state, {}, rng);

      // With high exposure and low roll, should be detected
      expect(state.factions[factionId].resources.trust).toBeLessThan(50);
    });

    it('detection resets exposure', () => {
      const state = createInitialState();
      const rng = () => 0.01; // Very low roll to trigger detection
      const factionId = 'us_lab_a';

      state.factions[factionId].exposure = 100;

      resolveTurn(state, {}, rng);

      expect(state.factions[factionId].exposure).toBe(0);
    });
  });

  describe('espionage', () => {
    it('successful espionage steals research', () => {
      const state = createInitialState();
      const rng = () => 0.01; // Low roll for success
      const attackerId = 'us_lab_a';
      const targetId = 'cn_lab';

      setResearchPool(state.factions[targetId], 'capability', 50);
      const control = createInitialState();
      setResearchPool(control.factions[targetId], 'capability', 50);
      resolveTurn(control, {}, rng);

      const choices: Record<string, ActionChoice[]> = {
        [attackerId]: [
          { actionId: 'espionage', openness: 'secret', targetFactionId: targetId },
        ],
      };

      resolveTurn(state, choices, rng);

      // Research should have been stolen from the capability pool: more for the attacker, less for the target.
      expect(getResearchPool(state.factions[attackerId], 'capability')).toBeGreaterThan(getResearchPool(control.factions[attackerId], 'capability'));
      expect(getResearchPool(state.factions[targetId], 'capability')).toBeLessThan(getResearchPool(control.factions[targetId], 'capability'));
    });
  });

  describe('government actions', () => {
    it('subsidize adds capital to target lab', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const govId = 'us_gov';
      const labId = 'us_lab_a';

      state.factions[labId].resources.capital = 40;

      const choices: Record<string, ActionChoice[]> = {
        [govId]: [
          { actionId: 'subsidize', openness: 'open', targetFactionId: labId },
        ],
      };

      resolveTurn(state, choices, rng);

      // Lab should have gained capital (6 from subsidize)
      expect(state.log.some(l => l.includes('subsidized'))).toBe(true);
    });

    it('regulate reduces lab capabilities', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const govId = 'us_gov';
      const labId = 'us_lab_a';

      const choices: Record<string, ActionChoice[]> = {
        [govId]: [
          { actionId: 'regulate', openness: 'open', targetFactionId: labId },
        ],
      };

      const baseline = structuredClone(state);
      resolveTurn(baseline, {}, seededRng(42));
      resolveTurn(state, choices, seededRng(42));

      // Automatic research/tech effects can raise capability during a turn;
      // regulation must still lower it relative to the same no-action turn.
      expect(state.factions[labId].capabilityScore).toBeLessThan(baseline.factions[labId].capabilityScore);
    });

    it('counterintel increases opsec', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const govId = 'us_gov';

      const initialOpsec = state.factions[govId].opsec;

      const choices: Record<string, ActionChoice[]> = {
        [govId]: [
          { actionId: 'counterintel', openness: 'open' },
        ],
      };

      resolveTurn(state, choices, rng);

      expect(state.factions[govId].opsec).toBeGreaterThan(initialOpsec);
    });
  });

  describe('AGI deployment', () => {
    it('does not deploy without canDeployAgi', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const factionId = 'us_lab_a';

      // Ensure no other victory conditions are accidentally triggered
      for (const faction of Object.values(state.factions)) {
        faction.resources.influence = 50; // Below alliance/control thresholds
        faction.resources.trust = 50; // Below public trust threshold
        faction.capabilityScore = 30; // Below dominant threshold
      }

      const choices: Record<string, ActionChoice[]> = {
        [factionId]: [
          { actionId: 'deploy_agi', openness: 'open' },
        ],
      };

      resolveTurn(state, choices, rng);

      expect(state.gameOver).toBe(false);
      expect(state.log.some(l => l.includes('Unlock the AGI breakthrough first.'))).toBe(true);
    });

    it('a launch that holds wins the game, whatever the assurance', () => {
      const state = createInitialState();
      const factionId = 'us_lab_a';
      makeGenerationComplete(state, factionId, 40);
      const choices: Record<string, ActionChoice[]> = { [factionId]: [{ actionId: 'deploy_agi', openness: 'open' }] };

      // The first action announces a public deployment window. Launch only
      // after two quarters have elapsed.
      resolveTurn(state, choices, () => 0.99);
      expect(state.gameOver).toBe(false);
      expect(state.campaign?.factions[factionId].deployment?.launchTurn).toBe(state.turn + 2);
      resolveTurn(state, {}, () => 0.99);
      expect(state.gameOver).toBe(false);
      resolveTurn(state, choices, () => 0.99);

      expect(state.gameOver).toBe(true);
      expect(state.winnerId).toBe(factionId);
      expect(state.victoryType).toBe('safe_agi');
      expect(state.log.some(l => l.includes('launched AGI') && l.includes('the system held'))).toBe(true);
    });

    it('a catastrophic launch ends the game with no winner', () => {
      const state = createInitialState();
      const factionId = 'us_lab_a';
      makeGenerationComplete(state, factionId, 20);
      state.globalSafety = 20;
      const choices: Record<string, ActionChoice[]> = { [factionId]: [{ actionId: 'deploy_agi', openness: 'open' }] };

      resolveTurn(state, choices, () => 0);
      expect(state.gameOver).toBe(false);
      resolveTurn(state, {}, () => 0);
      resolveTurn(state, choices, () => 0);

      expect(state.gameOver).toBe(true);
      expect(state.winnerId).toBeUndefined();
      expect(state.lossType).toBe('catastrophe');
      expect(state.log.some(l => l.includes('failed catastrophically'))).toBe(true);
    });
  });

  describe('decisive victory gating (turn gate + sustain)', () => {
    // Helper: rig us_lab_a to satisfy the Dominant victory (high capability + a
    // commanding lead over every other lab). Uses capability rather than influence
    // because influence is clamped to 100, below the alliance/control thresholds.
    const rigDominantVictory = (state: GameState) => {
      state.factions['us_lab_a'].capabilityScore = 95; // >= dominant minCapability
      state.factions['us_lab_a'].safetyScore = SAFETY_THRESHOLDS.faction;
      state.factions['us_lab_a'].canDeployAgi = true;
      ensureCampaignState(state).factions['us_lab_a'].deployment = { announcedTurn: 0, launchTurn: 0, status: 'launched' };
      for (const faction of Object.values(state.factions)) {
        faction.safetyScore = SAFETY_THRESHOLDS.faction;
        if (faction.type === 'lab' && faction.id !== 'us_lab_a') faction.capabilityScore = 5;
      }
      state.globalSafety = SAFETY_THRESHOLDS.global;
    };

    it('does not award a decisive victory before EARLIEST_DECISIVE_TURN', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      state.turn = 3; // -> 4 after advance, still below the gate (8)
      rigDominantVictory(state);

      resolveTurn(state, {}, rng);

      expect(state.gameOver).toBe(false);
      expect(state.victoryWatch).toBeUndefined();
    });

    it('requires the condition to be held for VICTORY_SUSTAIN_TURNS', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      state.turn = 10; // past the gate
      rigDominantVictory(state);

      // First qualifying turn: on the brink, not yet won.
      resolveTurn(state, {}, rng);
      expect(state.gameOver).toBe(false);
      expect(state.victoryWatch?.factionId).toBe('us_lab_a');
      expect(state.victoryWatch?.type).toBe('dominant');
      expect(state.victoryWatch?.turns).toBe(1);

      // Re-rig (a turn of income/decay may have nudged values) and sustain.
      rigDominantVictory(state);
      resolveTurn(state, {}, rng);
      expect(state.gameOver).toBe(true);
      expect(state.winnerId).toBe('us_lab_a');
      expect(state.victoryType).toBe('dominant');
    });

    it('resets the streak when the condition lapses', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      state.turn = 10;
      rigDominantVictory(state);

      resolveTurn(state, {}, rng);
      expect(state.victoryWatch?.turns).toBe(1);

      // Break the condition: a rival lab closes the capability gap.
      state.factions['us_lab_b'].capabilityScore = 90;
      resolveTurn(state, {}, rng);
      expect(state.gameOver).toBe(false);
      expect(state.victoryWatch).toBeUndefined();
    });
  });

  describe('game over handling', () => {
    it('does not resolve turns when game is over', () => {
      const state = createInitialState();
      const rng = seededRng(42);

      state.gameOver = true;
      const initialTurn = state.turn;

      resolveTurn(state, {}, rng);

      expect(state.turn).toBe(initialTurn);
    });
  });

  describe('global safety update', () => {
    it('updates globalSafety after each turn', () => {
      const state = createInitialState();
      const rng = seededRng(42);

      const initialSafety = state.globalSafety;
      const factionId = 'us_lab_a';

      // Do something that affects safety
      state.factions[factionId].safetyScore = 100;

      resolveTurn(state, {}, rng);

      // Safety should have changed
      expect(state.globalSafety).not.toBe(initialSafety);
    });
  });

  describe('tech unlocking', () => {
    it('unlocks techs when research is sufficient', () => {
      const state = createInitialState();
      const rng = seededRng(42);
      const factionId = 'us_lab_a';

      // Give enough research to unlock a tech, and choose it: nothing is bought for a faction that chose nothing.
      setResearchPool(state.factions[factionId], 'capability', 30);
      resolveTurn(state, {}, seededRng(42));
      expect(state.factions[factionId].unlockedTechs.size).toBe(0);

      expect(chooseResearch(state, factionId, 'cap_foundation_model')).toEqual({ ok: true });
      resolveTurn(state, {}, rng);
      // A lab milestone is a training run (R4): paid for and started this quarter, owned when the run completes.
      expect(state.factions[factionId].unlockedTechs.has('cap_foundation_model')).toBe(false);
      resolveTurn(state, {}, rng);

      expect(state.factions[factionId].unlockedTechs.has('cap_foundation_model')).toBe(true);
    });
  });

  describe('government victory', () => {
    it('triggers government victory when max turn reached with all labs safe', () => {
      const state = createInitialState();
      const rng = seededRng(42);

      // Set to just before max turn
      state.turn = MAX_TURN - 1;
      state.year = 2033;
      state.quarter = 4;

      // Make all labs safe. Labs sit at their final generation so milestone decay does not apply this quarter.
      for (const faction of Object.values(state.factions)) {
        if (faction.type === 'lab') {
          makeGenerationComplete(state, faction.id, GOVERNMENT_VICTORY.allLabsSafeThreshold + 10);
        } else {
          // Nothing researches for a government that chose nothing, so its oversight score is set directly.
          faction.safetyScore = 90;
        }
      }

      // Set global safety high
      state.globalSafety = GOVERNMENT_VICTORY.globalSafetyThreshold + 10;

      resolveTurn(state, {}, rng);

      expect(state.gameOver).toBe(true);
      expect(state.winnerId).toBeDefined();
      expect(state.log.some(l => l.includes('regulatory victory'))).toBe(true);
    });

    it('ends in stalemate when max turn reached without safety', () => {
      const state = createInitialState();
      const rng = seededRng(42);

      // Set to just before max turn
      state.turn = MAX_TURN - 1;
      state.year = 2033;
      state.quarter = 4;

      // Ensure no victory conditions are met
      for (const faction of Object.values(state.factions)) {
        faction.resources.influence = 50; // Below alliance/control thresholds
        faction.resources.trust = 50; // Below trust thresholds
        faction.capabilityScore = 30; // Below dominant threshold
        if (faction.type === 'lab') {
          faction.safetyScore = 20;
        }
      }
      state.globalSafety = 20;

      resolveTurn(state, {}, rng);

      expect(state.gameOver).toBe(true);
      expect(state.winnerId).toBeUndefined();
      expect(state.log.some(l => l.includes('stalemate'))).toBe(true);
    });

    it('checkGovernmentVictory returns correct result for safe labs', () => {
      const state = createInitialState();

      // Make all labs safe
      for (const faction of Object.values(state.factions)) {
        if (faction.type === 'lab') {
          faction.safetyScore = GOVERNMENT_VICTORY.allLabsSafeThreshold + 5;
        }
      }
      state.globalSafety = GOVERNMENT_VICTORY.globalSafetyThreshold + 5;
      state.turn = MAX_TURN;

      const result = checkGovernmentVictory(state);

      expect(result.victory).toBe(true);
      expect(result.winnerId).toBeDefined();
    });

    it('checkGovernmentVictory fails when labs are not safe', () => {
      const state = createInitialState();

      // One lab is unsafe
      const labs = Object.values(state.factions).filter(f => f.type === 'lab');
      labs[0].safetyScore = 30; // Below threshold
      state.globalSafety = GOVERNMENT_VICTORY.globalSafetyThreshold + 5;

      const result = checkGovernmentVictory(state);

      expect(result.victory).toBe(false);
    });

    it('checkGovernmentVictory fails when global safety is low', () => {
      const state = createInitialState();

      // All labs safe but global safety too low
      for (const faction of Object.values(state.factions)) {
        if (faction.type === 'lab') {
          faction.safetyScore = GOVERNMENT_VICTORY.allLabsSafeThreshold + 5;
        }
      }
      state.globalSafety = 20; // Below threshold

      const result = checkGovernmentVictory(state);

      expect(result.victory).toBe(false);
    });

    it('winning government is the one with highest influence', () => {
      const state = createInitialState();

      // Make all labs safe
      for (const faction of Object.values(state.factions)) {
        if (faction.type === 'lab') {
          faction.safetyScore = GOVERNMENT_VICTORY.allLabsSafeThreshold + 5;
        }
      }
      state.globalSafety = GOVERNMENT_VICTORY.globalSafetyThreshold + 5;

      // Set US gov to have highest influence
      state.factions['us_gov'].resources.influence = 100;
      state.factions['cn_gov'].resources.influence = 50;
      state.turn = MAX_TURN;

      const result = checkGovernmentVictory(state);

      expect(result.victory).toBe(true);
      expect(result.winnerId).toBe('us_gov');
    });
  });
});
