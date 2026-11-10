/**
 * EventModal Component
 *
 * A modal overlay for game events and their choices. It opens when an event is pending and cannot be
 * dismissed until a choice is made.
 *
 * A category band (icon and colour: capability, safety, geopolitical, economic, lab drama), a location line
 * when the event is tied to a place or an asset, the narrative, then each choice as a card that says what it
 * does in words as well as in effect chips. Selectors that other code and tests rely on: `.event-modal__choice`
 * and its double-click guard (the first click disables every sibling before the callback runs).
 */
import '../styles/events.css';
import type { EventDefinition, EventChoice, EventEffect } from '../../data/events.js';
import { div, el, button, span } from './base.js';
import { formatSingleEffect } from '../../core/effectFormatter.js';
import { icon } from '../icons.js';
import { categoryLook, consequenceSentence, eventLocation } from '../events/presentation.js';

export interface EventModalCallbacks {
  onChoice: (choiceId: string) => void;
}

export interface EventModalState {
  event: EventDefinition | null;
  isOpen: boolean;
}

// Animation timing
const ENTRANCE_DURATION = 300;
const CHOICE_STAGGER_DELAY = 80;

/** Kept so the component index keeps compiling; styles now live in styles/events.css. */
export const EVENT_MODAL_STYLES = '';

/** Effect chips with human-readable labels and correct signs. */
function formatEffectPreview(effects: EventEffect[]): HTMLElement {
  const container = div({ className: 'event-modal__effects' });
  for (const effect of effects) {
    const delta = 'delta' in effect ? effect.delta : 0;
    const label = formatSingleEffect(effect);
    if (!label) continue;
    const tone = effect.kind === 'exposure' ? delta <= 0 : delta >= 0;
    container.appendChild(span({
      className: `event-modal__effect ${tone ? 'event-modal__effect--positive' : 'event-modal__effect--negative'}`,
      text: label,
    }));
  }
  return container;
}

/** A choice card with the double-click guard: the first click disables all sibling choices before the callback. */
function createChoiceButton(choice: EventChoice, index: number, onClick: () => void): HTMLElement {
  const choiceEl = button({
    className: 'event-modal__choice',
    dataset: { choiceId: choice.id },
    onClick: () => {
      const container = choiceEl.closest('.event-modal__choices');
      if (container) {
        for (const btn of container.querySelectorAll<HTMLButtonElement>('.event-modal__choice')) {
          btn.disabled = true;
          btn.style.pointerEvents = 'none';
          btn.style.opacity = '0.5';
        }
      }
      onClick();
    },
  });
  choiceEl.style.animationDelay = `${index * CHOICE_STAGGER_DELAY}ms`;

  choiceEl.appendChild(div({ className: 'event-modal__choice-title', text: choice.label }));
  choiceEl.appendChild(div({ className: 'event-modal__choice-desc', text: choice.description }));
  choiceEl.appendChild(div({ className: 'event-modal__choice-consequence', text: consequenceSentence(choice.effects) }));
  choiceEl.appendChild(formatEffectPreview(choice.effects));
  return choiceEl;
}

function createModalHeader(event: EventDefinition): HTMLElement {
  const look = categoryLook(event);
  const band = div({ className: 'event-modal__header event-modal__band', dataset: { category: event.category ?? 'general' } });
  band.style.setProperty('--cat', look.colour);

  const label = span({ className: 'event-modal__label' });
  label.append(span({ className: 'event-modal__icon', html: icon(look.icon) }), document.createTextNode(`${look.label} event`));

  const closeBtn = button({ className: 'event-modal__close', attrs: { disabled: true, 'aria-label': 'Close' } });
  closeBtn.innerHTML = '&times;';
  closeBtn.title = 'Make a choice to continue';

  band.append(label, closeBtn);
  return band;
}

function createModalBody(event: EventDefinition, callbacks: EventModalCallbacks): HTMLElement {
  const body = div({ className: 'event-modal__body' });

  const place = eventLocation(event);
  if (place) {
    const location = div({ className: 'event-modal__location' });
    location.append(span({ className: 'event-modal__location-icon', html: icon('target') }), span({ text: place }));
    body.appendChild(location);
  }

  body.appendChild(el('h2', { className: 'event-modal__title', text: event.title }));
  body.appendChild(div({ className: 'event-modal__description', text: event.description }));
  body.appendChild(div({ className: 'event-modal__prompt', text: 'What do you do?' }));

  const choices = div({ className: 'event-modal__choices' });
  event.choices.forEach((choice, index) => {
    choices.appendChild(createChoiceButton(choice, index, () => callbacks.onChoice(choice.id)));
  });
  body.appendChild(choices);
  return body;
}

/** EventModal class for managing the modal lifecycle */
export class EventModal {
  private overlay: HTMLElement | null = null;
  private modal: HTMLElement | null = null;
  private callbacks: EventModalCallbacks;
  private currentEvent: EventDefinition | null = null;

  constructor(callbacks: EventModalCallbacks) {
    this.callbacks = callbacks;
  }

  open(event: EventDefinition): void {
    if (this.overlay) this.close();
    this.currentEvent = event;

    this.overlay = div({ className: 'event-modal-overlay', id: 'eventModalOverlay' });
    // Clicking the overlay never closes it: a choice is required.
    this.overlay.addEventListener('click', (e) => e.stopPropagation());

    this.modal = div({
      className: 'event-modal',
      id: 'eventModal',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': event.title },
      dataset: { category: event.category ?? 'general' },
    });
    this.modal.style.setProperty('--cat', categoryLook(event).colour);
    this.modal.appendChild(createModalHeader(event));
    this.modal.appendChild(createModalBody(event, {
      onChoice: (choiceId) => {
        this.callbacks.onChoice(choiceId);
        this.close();
      },
    }));

    this.overlay.appendChild(this.modal);
    document.body.appendChild(this.overlay);

    // Double rAF so the browser paints the initial state before transitioning.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this.overlay?.classList.add('is-visible');
        this.modal?.classList.add('is-visible');
      });
    });
  }

  close(): void {
    if (!this.overlay) return;
    // Capture references before clearing so a later open() is not removed by the timeout.
    const overlayToRemove = this.overlay;
    const modalToRemove = this.modal;
    overlayToRemove.classList.remove('is-visible');
    modalToRemove?.classList.remove('is-visible');
    this.overlay = null;
    this.modal = null;
    this.currentEvent = null;
    setTimeout(() => overlayToRemove.remove(), ENTRANCE_DURATION);
  }

  isOpen(): boolean {
    return this.overlay !== null;
  }

  getEvent(): EventDefinition | null {
    return this.currentEvent;
  }
}

/** Render an event modal (functional API) */
export function renderEventModal(event: EventDefinition, callbacks: EventModalCallbacks): EventModal {
  const modal = new EventModal(callbacks);
  modal.open(event);
  return modal;
}
