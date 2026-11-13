/**
 * How the regions moved over the last resolved quarter, for the map's markers and for the one message a region may
 * send first. Alignment is only stored as a current value, so this keeps the value seen at the start of each quarter
 * (the interface renders before a quarter resolves) and reports the difference once the turn counter moves on.
 */
import type { GameState } from '../../core/types.js';
import { contestedAssets } from '../../core/regions.js';

/** Smallest move (points, one quarter) the map marks. Quarterly drift is noisy, so smaller moves are not worth a marker. */
export const REGION_MARK_AT = 3;

type Snapshot = { turn: number; alignments: Record<string, number> };

let snapshot: Snapshot | null = null;
let movesTurn = -1;
let moves: Record<string, number> = {};

const alignmentsOf = (state: GameState): Record<string, number> =>
  Object.fromEntries(contestedAssets(state).map((asset) => [asset.id, asset.alignment ?? 0]));

/** New campaign or reset. */
export const resetRegionLife = (): void => {
  snapshot = null;
  movesTurn = -1;
  moves = {};
};

/**
 * Points each region moved over the quarter that just resolved (+ toward the US bloc), keyed by asset id, for as long as
 * the game is still in the turn after it. Safe to call as often as you like.
 */
export const refreshRegionMoves = (state: GameState): Record<string, number> => {
  const now = alignmentsOf(state);
  if (!snapshot || state.turn < snapshot.turn) {
    snapshot = { turn: state.turn, alignments: now };
    movesTurn = -1;
    moves = {};
  } else if (state.turn > snapshot.turn) {
    const before = snapshot.alignments;
    moves = Object.fromEntries(Object.entries(now).map(([id, value]) => [id, Math.round((value - (before[id] ?? value)) * 10) / 10]));
    movesTurn = state.turn;
    snapshot = { turn: state.turn, alignments: now };
  }
  return state.turn === movesTurn ? moves : {};
};
