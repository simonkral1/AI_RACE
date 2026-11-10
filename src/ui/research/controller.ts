/**
 * Shared "choose a research option" flow: confirm in plain words, then call the engine adapter.
 * Used by the board and by the advance prompt so both behave the same.
 */

import type { GameState } from '../../core/types.js';
import { cancelBet, chooseBet, readBoardInput } from './engineAdapter.js';
import { confirmCancel, confirmChoice } from './parts.js';
import { buildBoardModel, type BoardModel, type OptionView, type Track } from './viewModel.js';

export const modelFor = (state: GameState, factionId: string): BoardModel => buildBoardModel(readBoardInput(state, factionId));

export interface FlowContext {
  /** Element the confirmation dialog is appended to. */
  host: HTMLElement;
  state: () => GameState;
  factionId: () => string;
  /** Called after the engine accepted a change, to save and redraw. */
  onChanged: () => void;
  onError?: (message: string) => void;
}

/** Ask, then start. Resolves true only when the engine accepted the choice. */
export async function chooseWithConfirm(ctx: FlowContext, option: OptionView): Promise<boolean> {
  const state = ctx.state();
  const model = modelFor(state, ctx.factionId());
  const track = model.tracks[option.track];
  const confirmed = await confirmChoice(ctx.host, option, { trackName: track.label, status: { pool: track.pool, income: track.income } });
  if (!confirmed) return false;
  const result = chooseBet(ctx.state(), ctx.factionId(), option.id);
  if (!result.ok) {
    ctx.onError?.(result.reason);
    return false;
  }
  ctx.onChanged();
  return true;
}

/** Ask, then cancel the project on a track. */
export async function cancelWithConfirm(ctx: FlowContext, track: Track): Promise<boolean> {
  const model = modelFor(ctx.state(), ctx.factionId());
  const view = model.tracks[track];
  if (!view.project) return false;
  const confirmed = await confirmCancel(ctx.host, view.project.option.name, view.label);
  if (!confirmed) return false;
  cancelBet(ctx.state(), ctx.factionId(), track);
  ctx.onChanged();
  return true;
}
