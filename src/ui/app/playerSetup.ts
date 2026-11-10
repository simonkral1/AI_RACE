import { STARTING_RESEARCH_POINTS } from '../../core/constants.js';
import { normalizeUnifiedResearch, setUnifiedResearchPool } from '../../core/research.js';
import { app } from './appState.js';

export const normalizeResearchForAllFactions = (): void => {
  for (const faction of Object.values(app.state.factions)) {
    normalizeUnifiedResearch(faction);
  }
};

export const grantPlayerStartingResearch = (): void => {
  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return;
  setUnifiedResearchPool(faction, STARTING_RESEARCH_POINTS);
};
