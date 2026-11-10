import { GameState } from '../../core/types.js';
import { type LossType, type VictoryType } from '../../core/victoryConditions.js';
import { renderEndgameAnalysis } from '../components/index.js';
import { app, endgameOverlay, hooks } from './appState.js';

/** Hide the endgame overlay via both class and HTML hidden attribute so a CSS-dead page never leaks it. */
export const hideEndgameOverlay = (): void => {
  if (!endgameOverlay) return;
  endgameOverlay.classList.add('is-hidden');
  endgameOverlay.hidden = true;
};

export const renderEndgameOverlay = (state: GameState): void => {
  if (!endgameOverlay) return;

  if (!app.campaignStarted || !state.gameOver) {
    // Hide via both class and attribute so an unstyled/CSS-dead page never leaks content.
    endgameOverlay.classList.add('is-hidden');
    endgameOverlay.hidden = true;
    return;
  }

  const victoryType = state.victoryType as VictoryType | undefined;
  const lossType = state.lossType as LossType | undefined;

  // Build the full polished endgame card content using EndgameAnalysis component.
  // The overlay card's inner elements (endgameTitle/endgameSubtitle/endgameMeta/endgameReset)
  // are fully replaced by the analysis component output.
  const card = endgameOverlay.querySelector('.overlay__card--endgame');
  if (card) {
    // Apply victory vs. defeat theming to the card wrapper.
    const isVictory = !!victoryType;
    card.classList.toggle('endgame-victory', isVictory);
    card.classList.toggle('endgame-defeat', !isVictory);

    const analysisElement = renderEndgameAnalysis(state, app.playerFactionId, {
      victoryType,
      lossType,
      winnerId: state.winnerId,
      onRestart: hooks.reset,
    });
    card.replaceChildren(analysisElement);
  }

  // Show overlay: remove hidden attribute AND is-hidden class.
  endgameOverlay.removeAttribute('hidden');
  endgameOverlay.classList.remove('is-hidden');
};
