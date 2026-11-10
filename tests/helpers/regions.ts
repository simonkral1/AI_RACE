import { contestedAssets } from '../../src/core/regions.js';
import type { GameState } from '../../src/core/types.js';

/** Put every contested region at the same alignment (default non-aligned) so tests of other rules see yields of exactly 1. */
export const neutralRegions = (state: GameState, alignment = 0): GameState => {
  for (const asset of contestedAssets(state)) asset.alignment = alignment;
  return state;
};
