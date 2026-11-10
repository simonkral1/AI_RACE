import type { GameState } from './types.js';

/**
 * Compute a faction can put to work this quarter. Today that is all of it; the training-run package
 * subtracts locked compute here. Use it wherever research or product output is computed.
 */
export const getFreeCompute = (state: GameState, factionId: string): number =>
  Math.max(0, state.factions[factionId]?.resources.compute ?? 0);
