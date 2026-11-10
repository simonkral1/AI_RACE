import { GameState } from '../../core/types.js';
import { renderEndgameAnalysis } from '../components/index.js';
import { launchUi } from '../launch/launchState.js';
import { app, endgameOverlay, hooks } from './appState.js';

/** Hide the endgame overlay via both class and HTML hidden attribute so a CSS-dead page never leaks it. */
export const hideEndgameOverlay = (): void => {
  if (!endgameOverlay) return;
  endgameOverlay.classList.add('is-hidden');
  endgameOverlay.hidden = true;
  // A new campaign must not reuse the last ending's screen.
  delete endgameOverlay.querySelector<HTMLElement>('.overlay__card--endgame')?.dataset.endgameKey;
};

export const renderEndgameOverlay = (state: GameState): void => {
  if (!endgameOverlay) return;

  // The launch beat comes first: the ending waits behind it.
  if (!app.campaignStarted || !state.gameOver || launchUi.beat) {
    // Hide via both class and attribute so an unstyled/CSS-dead page never leaks content.
    hideEndgameOverlay();
    return;
  }

  // The card's placeholder children are fully replaced by the endgame screen.
  const card = endgameOverlay.querySelector<HTMLElement>('.overlay__card--endgame');
  const key = `${state.turn}|${state.winnerId ?? ''}|${state.coWinnerId ?? ''}|${state.lossType ?? ''}|${app.history.points.length}|${app.playerFactionId}`;
  if (card && card.dataset.endgameKey !== key) {
    const analysis = renderEndgameAnalysis(state, app.playerFactionId, {
      winnerId: state.winnerId,
      coWinnerId: state.coWinnerId,
      history: app.history,
      onRestart: hooks.reset,
    });
    const tone = analysis.className.match(/eg--(\w+)/)?.[1] ?? 'neutral';
    card.className = `overlay__card overlay__card--endgame eg-card eg-card--${tone}`;
    card.replaceChildren(analysis);
    card.dataset.endgameKey = key;
  }

  endgameOverlay.removeAttribute('hidden');
  endgameOverlay.classList.remove('is-hidden');
};
