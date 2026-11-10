import { describe, expect, it } from 'vitest';
import { decideActionsHeuristic } from '../src/ai/decideActions.js';
import { selectCampaignEvent, resolveCampaignEvent } from '../src/core/campaignEvents.js';
import { resolveTurn } from '../src/core/engine.js';
import { ensureCampaignState } from '../src/core/campaign.js';
import { createInitialState } from '../src/core/state.js';
import { mulberry32 } from '../src/core/utils.js';

describe('deterministic campaign simulation', () => {
  it('runs finite turns with events, economy, and strategic actions changing state', () => {
    const state = createInitialState();
    const rng = mulberry32(101);
    const initialCapital = state.factions.us_lab_a.resources.capital;
    let eventCount = 0;

    for (let turn = 0; turn < 16 && !state.gameOver; turn += 1) {
      for (const factionId of Object.keys(state.factions)) {
        const event = selectCampaignEvent(state, factionId, rng);
        if (!event) continue;
        eventCount += 1;
        resolveCampaignEvent(state, event, event.choices[0], factionId);
      }
      const choices = Object.fromEntries(
        Object.keys(state.factions).map((factionId) => [
          factionId,
          decideActionsHeuristic(state, factionId, rng),
        ]),
      );
      resolveTurn(state, choices, rng);
    }

    expect(state.turn).toBeGreaterThan(0);
    expect(eventCount).toBeGreaterThan(0);
    for (const faction of Object.values(state.factions)) {
      expect(Number.isFinite(faction.resources.capital)).toBe(true);
      expect(Number.isFinite(faction.resources.compute)).toBe(true);
      expect(Number.isFinite(faction.capabilityScore)).toBe(true);
      expect(Number.isFinite(faction.safetyScore)).toBe(true);
    }
    const campaign = ensureCampaignState(state);
    expect(Object.values(campaign.factions).some((faction) => faction.netIncome !== 0 || faction.safety.debt > 0)).toBe(true);
    expect(Object.values(state.factions).some((faction) => faction.unlockedTechs.size > 0 || faction.researchTarget)).toBe(true);
    expect(state.factions.us_lab_a.resources.capital).not.toBe(initialCapital);
  });
});
