/**
 * ResearchDecision: the compact "Choose research" prompt shown when the player presses Advance while a
 * research track is idle (package R1b). Lists each idle track with the options that could start now, using
 * the same cards and confirmation as the board. Two ways out: choose now, or let the pool build this quarter.
 */

import '../styles/research.css';
import type { GameState } from '../../core/types.js';
import { div, el, span } from './base.js';
import { pendingChoices } from '../research/engineAdapter.js';
import { chooseWithConfirm, modelFor, type FlowContext } from '../research/controller.js';
import { moveFocus, pushKeyLayer } from '../research/keys.js';
import { optionCard } from '../research/parts.js';
import { choicesForTrack, TRACKS, type OptionView } from '../research/viewModel.js';

export interface ResearchDecisionOptions {
  state: () => GameState;
  factionId: () => string;
  /** Called after a choice was accepted, to save and redraw the game. */
  onChanged: () => void;
  /** Open the full board (the "See the whole board" link). */
  onOpenBoard?: () => void;
}

/** Resolves 'go' when the player chooses or lets the pool build, 'cancel' when they go back. */
export function showResearchDecision(options: ResearchDecisionOptions): Promise<'go' | 'cancel'> {
  return new Promise((resolve) => {
    const overlay = div({ className: 'rd-overlay', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Choose research' } });
    const box = div({ className: 'rd-box' });
    overlay.append(box);
    document.body.append(overlay);
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    let finished = false;
    const finish = (value: 'go' | 'cancel'): void => {
      if (finished) return;
      finished = true;
      pop();
      overlay.remove();
      returnFocus?.focus?.({ preventScroll: true });
      resolve(value);
    };

    const flow: FlowContext = {
      host: overlay,
      state: options.state,
      factionId: options.factionId,
      onChanged: () => {
        options.onChanged();
        render();
      },
      onError: (message) => {
        const note = box.querySelector('.rd-note');
        if (note) note.textContent = message;
      },
    };

    const render = (): void => {
      const state = options.state();
      const id = options.factionId();
      const idle = pendingChoices(state, id);
      const model = modelFor(state, id);
      const sections: HTMLElement[] = [];
      for (const track of TRACKS) {
        if (!idle.includes(track)) continue;
        const groups = choicesForTrack(model, track);
        if (!groups.length) continue;
        const t = model.tracks[track];
        const section = el('section', { className: 'rd-track', dataset: { track }, attrs: { 'aria-label': `${t.label} research` } });
        const head = div({ className: 'rd-track__head' });
        head.append(
          el('h3', { className: 'rd-track__title', text: `${t.label}: nothing in progress` }),
          span({ className: 'rd-track__pool', text: `${Math.round(t.pool)} RP in pool, +${Math.round(t.income)} per quarter` }),
        );
        section.append(head);
        for (const g of groups) {
          const group = div({ className: 'rd-group' });
          if (g.label) group.append(span({ className: 'rd-group__label', text: `${g.label}: choose one, the others close` }));
          const cards = div({ className: 'rd-cards' });
          for (const o of g.options) cards.append(optionCard(o, { variant: 'prompt', onActivate: (opt: OptionView) => void chooseWithConfirm(flow, opt) }));
          group.append(cards);
          section.append(group);
        }
        sections.push(section);
      }

      const head = div({ className: 'rd-head' });
      head.append(
        el('h2', { className: 'rd-title', text: 'Choose research' }),
        span({
          className: 'rd-sub',
          text: sections.length
            ? 'A research track is idle. Pick something now, or let the pool build for this quarter.'
            : 'Every track has a project. Nothing more to decide this quarter.',
        }),
      );
      const body = div({ className: 'rd-body' });
      body.append(...sections);

      const foot = div({ className: 'rd-foot' });
      const note = div({ className: 'rd-note', attrs: { role: 'status', 'aria-live': 'polite' } });
      const back = el('button', { className: 'rb-btn', text: 'Back', attrs: { type: 'button' }, dataset: { action: 'back' } });
      back.addEventListener('click', () => finish('cancel'));
      const board = el('button', { className: 'rb-btn', text: 'See the whole board', attrs: { type: 'button' }, dataset: { action: 'board' } });
      board.addEventListener('click', () => {
        finish('cancel');
        options.onOpenBoard?.();
      });
      const go = el('button', {
        className: 'rb-btn rb-btn--primary',
        text: sections.length ? 'Let the pool build' : 'Advance quarter',
        attrs: { type: 'button' },
        dataset: { action: 'go' },
      });
      go.addEventListener('click', () => finish('go'));
      foot.append(note, back, board, go);
      box.replaceChildren(head, body, foot);
      (sections.length ? box.querySelector<HTMLElement>('.rb-opt') : go)?.focus({ preventScroll: true });
    };

    const pop = pushKeyLayer({
      onKey: (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          finish('cancel');
        } else if (event.key.startsWith('Arrow')) {
          moveFocus(event, Array.from(overlay.querySelectorAll<HTMLElement>('.rb-opt, .rb-btn')));
        }
      },
    });
    render();
  });
}
