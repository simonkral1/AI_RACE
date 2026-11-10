import { TECH_TREE } from '../../data/techTree.js';
import { clearDirectiveQueue } from '../app/directives.js';
import { handleResearchGoal } from '../app/modals.js';
import { app, hooks } from '../app/appState.js';
import { availableChoices } from '../../core/researchBets.js';
import { chooseBet, getProject } from '../research/engineAdapter.js';
import { researchSignature } from './steps.js';
import type { GameActions, TourState } from './types.js';

/** Reads the page's own text snapshot. */
export const readGameState = (): TourState | null => {
  try {
    const raw = (window as unknown as { render_game_to_text?: () => string }).render_game_to_text?.();
    return raw ? (JSON.parse(raw) as TourState) : null;
  } catch {
    return null;
  }
};

/** First element matching the selector that is actually on screen. */
export const queryVisible = (selector: string, root: ParentNode = document): Element | null => {
  let list: NodeListOf<Element>;
  try {
    list = root.querySelectorAll(selector);
  } catch {
    return null;
  }
  for (const el of list) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    return el;
  }
  return null;
};

const click = (selector: string): boolean => {
  const el = queryVisible(selector) as HTMLElement | null;
  if (!el) return false;
  el.click();
  return true;
};

const directiveInput = (): HTMLTextAreaElement | null =>
  queryVisible('.command-center__directive-input') as HTMLTextAreaElement | null;

const setTextareaValue = (input: HTMLTextAreaElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

/** Techs worth offering as a first goal, nearest first; the first one the engine accepts wins. */
const GOAL_CANDIDATES = ['cap_foundation_model', 'safe_interpretability', 'safe_feature_steering'];

export const gameActions: GameActions = {
  inspectRival() {
    const me = app.playerFactionId;
    const markers = [...document.querySelectorAll<HTMLElement>('.world-map__marker[data-faction-id]')];
    const rival = markers.find((m) => m.dataset.factionId !== me);
    (rival?.querySelector<HTMLElement>('.world-map__marker-core') ?? rival)?.click();
  },
  openResearch() {
    if (!queryVisible('.techtree')) click('[data-tutorial="research-button"], .command-center__action-btn--tech');
  },
  closeResearch() {
    if (queryVisible('.techtree')) click('.techtree [aria-label^="Close"], .techtree .tt-close');
  },
  hasResearchProject() {
    return (['capability', 'safety'] as const).some((track) => getProject(app.state, app.playerFactionId, track) !== null);
  },
  setResearchGoal() {
    // Start the first project that is not a fork: the tour must not make an exclusive choice for the player.
    const faction = app.state.factions[app.playerFactionId];
    if (faction) {
      const choices = availableChoices(faction.unlockedTechs, faction.type);
      for (const track of ['capability', 'safety'] as const) {
        for (const choice of choices[track]) {
          if (choice.type !== 'node') continue;
          if (chooseBet(app.state, app.playerFactionId, choice.bet.id).ok) {
            hooks.render(app.state);
            return;
          }
        }
      }
    }
    const before = researchSignature(readGameState());
    const ids = [...GOAL_CANDIDATES, ...TECH_TREE.map((t) => t.id)];
    for (const id of ids) {
      handleResearchGoal(id);
      if (researchSignature(readGameState()) !== before) return;
    }
  },
  prefillDirective(text) {
    const input = directiveInput();
    if (input && !input.value.trim() && !input.disabled) setTextareaValue(input, text);
  },
  prepareDirective(fallbackText) {
    const input = directiveInput();
    if (input && !input.value.trim() && !input.disabled) setTextareaValue(input, fallbackText);
    click('.command-center__directive-submit');
  },
  advanceQuarter() {
    click('.command-center__advance-btn');
  },
  discardUnpreparedExample(text) {
    const example = text.trim();
    // Advancing prepares an unprepared order instead of resolving the quarter, so an example that
    // was never prepared, or that the interpreter could not read, would stall the game. Anything the
    // player wrote themselves stays.
    let cleared = false;
    if (app.directiveDraft.trim() === example) {
      app.directiveDraft = '';
      cleared = true;
    }
    const locked = app.lockedDirectives.join(' | ').trim();
    if (locked && locked === example && app.preparedDirective !== locked && !app.directiveInterpretationPending) {
      clearDirectiveQueue();
      cleared = true;
    }
    if (cleared) hooks.render(app.state);
    return cleared;
  },
};
