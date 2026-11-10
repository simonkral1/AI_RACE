import { STARTING_RESEARCH_POINTS } from '../../core/constants.js';
import { ensureResearchState, setResearchPool } from '../../core/research.js';
import { ensureResearchGoals } from '../../core/tech.js';
import { app } from './appState.js';

export const normalizeResearchForAllFactions = (): void => {
  for (const faction of Object.values(app.state.factions)) {
    ensureResearchState(faction);
    ensureResearchGoals(faction);
  }
};

export const grantPlayerStartingResearch = (): void => {
  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return;
  setResearchPool(faction, 'capability', STARTING_RESEARCH_POINTS);
};
