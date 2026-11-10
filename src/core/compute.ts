import type { GameState } from './types.js';

/**
 * Compute a faction can put to work this quarter: total compute minus what a training run has locked
 * (src/core/trainingRuns.ts). Locked compute produces no research and no product income. Use it wherever
 * research or product output is computed. Reads the run record directly so this module has no imports.
 */
export const getFreeCompute = (state: GameState, factionId: string): number => {
  const total = Math.max(0, state.factions[factionId]?.resources.compute ?? 0);
  const locked = Math.max(0, state.campaign?.factions[factionId]?.trainingRun?.lockedCompute ?? 0);
  return Math.max(0, total - locked);
};
