/// <reference types="vite/client" />
/**
 * Research-choice seam. `src/core/researchChoice.ts` (package R1a) provides `pendingResearchChoices`; until it
 * lands in a checkout, the glob below resolves to nothing and the Brief falls back to the idle-track check.
 */
import type { GameState, ResearchTrack } from '../../core/types.js';

interface ResearchChoiceModule {
  pendingResearchChoices?: (state: GameState, factionId: string) => ResearchTrack[];
}

const modules = import.meta.glob('../../core/researchChoice.ts', { eager: true }) as Record<string, ResearchChoiceModule>;
const choice: ResearchChoiceModule | undefined = Object.values(modules)[0];

export const readPendingResearchChoices = (state: GameState, factionId: string): ResearchTrack[] => {
  try {
    return choice?.pendingResearchChoices?.(state, factionId) ?? [];
  } catch {
    return [];
  }
};
