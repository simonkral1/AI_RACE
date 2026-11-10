/**
 * Called at the top of every render pass. Keeps the interface's own record of the race: one history point
 * per quarter, the band the player could see before each launch, announced windows, and any launch that
 * resolved since the last pass (which becomes the launch beat).
 */
import type { GameState } from '../../core/types.js';
import { labsWithOpenWindow } from '../../core/actionRules.js';
import { getObservedLaunchRisk } from '../../core/risk.js';
import { app } from '../app/appState.js';
import { clearStoredHistory, emptyHistory, fingerprint, loadHistory, recordPoint, recordWindows, saveHistory } from '../endgame/history.js';
import { intelView } from './windowModel.js';
import { launchUi, resetLaunchUi, type BeatData } from './launchState.js';
import { launchResolutions } from './launchEvents.js';

/** The state object and turn the interface last synced to. A different object, or an earlier turn, is a new campaign. */
let syncedState: GameState | null = null;
let syncedTurn = -1;
let storageKey = '';

const restart = (state: GameState): void => {
  const resumed = state.turn > 0;
  storageKey = fingerprint(state, app.playerFactionId, app.seed);
  const stored = resumed ? loadHistory(storageKey, state) : null;
  app.history = stored ?? emptyHistory();
  if (!resumed) clearStoredHistory();
  resetLaunchUi();
  // Launches already in the log belong to the past of a loaded save; they get no beat.
  launchUi.seen = launchResolutions(state).length;
};

export const syncLaunchUi = (state: GameState): void => {
  if (!app.campaignStarted) return;
  if (syncedState !== state || state.turn < syncedTurn) {
    syncedState = state;
    restart(state);
  }
  syncedTurn = state.turn;

  let changed = recordPoint(app.history, state);
  if (recordWindows(app.history, state)) changed = true;

  // What the player can see of each open window right now: this is the "band shown beforehand".
  const open = labsWithOpenWindow(state);
  for (const labId of open) {
    const band = getObservedLaunchRisk(state, app.playerFactionId, labId);
    launchUi.shown[labId] = band ? { low: band.low, high: band.high, source: intelView(state, app.playerFactionId, labId, band).source } : null;
  }

  const resolutions = launchResolutions(state);
  if (resolutions.length > launchUi.seen) {
    for (const resolution of resolutions.slice(Math.max(0, launchUi.seen))) {
      const shown = launchUi.shown[resolution.labId] ?? null;
      app.history.launches.push({ turn: state.turn, labId: resolution.labId, outcome: resolution.outcome, band: shown ? { low: shown.low, high: shown.high } : null });
      const beat: BeatData = {
        labId: resolution.labId,
        outcome: resolution.outcome,
        shownBand: shown ? { low: shown.low, high: shown.high } : null,
        shownSource: shown?.source ?? 'No intel',
        turn: state.turn,
      };
      if (launchUi.beat) launchUi.queue.push(beat);
      else launchUi.beat = beat;
      delete launchUi.shown[resolution.labId];
    }
    launchUi.seen = resolutions.length;
    changed = true;
  }

  if (changed) saveHistory(app.history, storageKey);
};
