/**
 * Mounts the launch banner over the map and the launch beat over everything, from the render pass.
 */
import type { GameState } from '../../core/types.js';
import { renderLaunchBanner } from '../components/LaunchWindow.js';
import { renderLaunchBeat } from '../components/LaunchBeat.js';
import { app, hooks } from '../app/appState.js';
import { bannerKey, launchUi } from './launchState.js';
import { buildWindowBoard } from './windowModel.js';

const BANNER_ID = 'launchBannerSlot';

const bannerSlot = (): HTMLElement | null => {
  let slot = document.getElementById(BANNER_ID);
  if (!slot) {
    const host = document.querySelector('.panel--map');
    if (!host) return null;
    slot = document.createElement('div');
    slot.id = BANNER_ID;
    slot.className = 'launch-banner-slot';
    host.appendChild(slot);
  }
  return slot;
};

/** Show the banner for every open window the player has not dismissed. */
export const renderBannerSlot = (state: GameState, onOpen: () => void): void => {
  const slot = bannerSlot();
  if (!slot) return;
  const board = app.campaignStarted && !state.gameOver ? buildWindowBoard(state, app.playerFactionId) : { windows: [] };
  const visible = board.windows.filter((w) => !launchUi.dismissed.has(bannerKey(w.labId, w.announcedTurn)));
  const banner = renderLaunchBanner(visible, {
    onOpen,
    onDismiss: (labId, announcedTurn) => {
      launchUi.dismissed.add(bannerKey(labId, announcedTurn));
      renderBannerSlot(app.state, onOpen);
    },
  });
  slot.replaceChildren(...(banner ? [banner] : []));
  slot.hidden = !banner;
};

/** Show the launch beat while one is pending; the endgame waits behind it. */
export const renderBeatSlot = (state: GameState): void => {
  const beat = launchUi.beat;
  const existing = document.getElementById('launchBeat');
  if (!beat) {
    existing?.remove();
    return;
  }
  const key = `${beat.labId}:${beat.turn}:${beat.outcome}`;
  if (existing?.dataset.beatKey === key) return;
  existing?.remove();
  const lab = state.factions[beat.labId];
  const endsGame = state.gameOver && !launchUi.queue.length && (beat.outcome === 'success' || beat.outcome === 'catastrophe');
  const node = renderLaunchBeat({
    beat,
    playerId: app.playerFactionId,
    labName: lab?.name ?? beat.labId,
    endsGame,
    onContinue: () => {
      launchUi.beat = launchUi.queue.shift() ?? null;
      document.getElementById('launchBeat')?.remove();
      hooks.render(app.state);
    },
  });
  node.dataset.beatKey = key;
  document.body.appendChild(node);
  node.querySelector<HTMLElement>('.launch-beat__continue')?.focus({ preventScroll: true });
};
