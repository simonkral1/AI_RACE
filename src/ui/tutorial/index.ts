import { TutorialEngine } from './engine.js';
import { gameActions, queryVisible, readGameState } from './game.js';
import { clearTutorialRecord, readTutorialRecord, shouldAutoStartTutorial } from './storage.js';
import { exampleOrderFor, TOUR_STEPS } from './steps.js';
import { TutorialView } from './view.js';

/** How long a finished task stays on screen before the tour moves on. */
const AUTO_ADVANCE_MS = 1100;
const REPLAY_BUTTON_ID = 'gearTutorial';

let active: { engine: TutorialEngine; view: TutorialView } | null = null;

const getStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export const isTutorialActive = (): boolean => active !== null;

export const hasTutorialCompleted = (): boolean => readTutorialRecord(getStorage()) !== null;

/** Forget that the tour was seen, so the next first-campaign start offers it again. */
export const resetTutorial = (): void => clearTutorialRecord(getStorage());

const teardown = (): void => {
  active?.view.destroy();
  active = null;
};

/** Starts the tour now, replacing any tour already on screen. Returns false when no step applies. */
export const startTutorial = (): boolean => {
  teardown();
  const engine = new TutorialEngine(
    TOUR_STEPS,
    {
      query: (selector) => queryVisible(selector),
      readState: readGameState,
      game: gameActions,
      storage: getStorage(),
      now: () => Date.now(),
    },
    {
      autoAdvanceMs: AUTO_ADVANCE_MS,
      // Leave no unprepared example order behind in the directive box.
      onEnd: () => {
        gameActions.discardUnpreparedExample(exampleOrderFor(readGameState()?.playerFactionId ?? ''));
      },
    },
  );
  if (!engine.start()) return false;
  const view = new TutorialView(engine, teardown);
  active = { engine, view };
  view.mount();
  return true;
};

/** Called when a campaign has just started. Honours first-run, `?autostart=1` and `?tutorial=0`. */
export const maybeStartTutorial = (): boolean => {
  if (!shouldAutoStartTutorial(window.location.search, getStorage())) return false;
  return startTutorial();
};

/** Adds "Replay tutorial" to the gear menu. Safe to call more than once. */
export const installTutorialReplay = (): void => {
  const menu = document.getElementById('gearMenu');
  if (!menu || document.getElementById(REPLAY_BUTTON_ID)) return;
  const button = document.createElement('button');
  button.id = REPLAY_BUTTON_ID;
  button.type = 'button';
  button.className = 'topbar__gear-menu-item';
  button.textContent = 'Replay tutorial';
  button.addEventListener('click', () => {
    if (readGameState()?.mode !== 'running') return;
    startTutorial();
  });
  menu.appendChild(button);
};
