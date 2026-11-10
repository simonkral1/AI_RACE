/**
 * The quarterly "Choose research" prompt, called once at the top of `advance()` in turnFlow.ts.
 * Resolves true when the turn should go ahead, false when the player went back.
 */

import type { GameState } from '../../core/types.js';
import { showResearchDecision } from '../components/ResearchDecision.js';
import { pendingChoices, shouldPromptOnAdvance } from './engineAdapter.js';
import { app, hooks } from '../app/appState.js';
import { autosave } from '../saveManager.js';
import { OPEN_RESEARCH_EVENT } from './status.js';

let asked: { state: GameState; turn: number } | null = null;
let prompting = false;

export async function confirmResearchBeforeAdvance(): Promise<boolean> {
  if (prompting) return false;
  if (!shouldPromptOnAdvance()) return true;
  const state = app.state;
  const factionId = app.playerFactionId;
  if (asked && asked.state === state && asked.turn === state.turn) return true;
  if (pendingChoices(state, factionId).length === 0) return true;
  prompting = true;
  const outcome = await showResearchDecision({
    state: () => app.state,
    factionId: () => app.playerFactionId,
    onChanged: () => {
      autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
      hooks.render(app.state);
    },
    onOpenBoard: () => window.dispatchEvent(new CustomEvent(OPEN_RESEARCH_EVENT)),
  });
  prompting = false;
  if (outcome === 'cancel') return false;
  asked = { state, turn: state.turn };
  return true;
}
