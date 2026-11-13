/**
 * Talk tab: one messenger for everyone. A contacts row (analyst first, then the other factions), a thread
 * of bubbles with quarters as timestamps, agreement offers as inline cards, a typing indicator while an
 * agent writes, failures inline with Retry, suggested openers and a pinned composer.
 */
import '../styles/rail.css';
import '../styles/regions.css';
import { div, el, span, button } from './base.js';
import { quarterLabel } from '../rail/railState.js';
import { avatar, iconSpan, plural, typingDots } from '../rail/dom.js';
import type { ContactView, OfferView, ThreadMessage, ThreadView } from '../rail/types.js';
import { getFactionIdentity } from '../factionIdentity.js';
import { regionProfileByContact } from '../../data/regionProfiles.js';
import { renderInlineMarkdown } from '../utils/markdownLite.js';

export interface RailTalkOptions {
  contacts: ContactView[];
  thread: ThreadView;
  busy: boolean;
  /** Quarter of the game, used as the timestamp of messages stored without one. */
  turn: number;
}

export interface RailTalkCallbacks {
  onSelect: (contactId: string) => void;
  onSend: (contactId: string, text: string) => void;
  onDraftChange: (contactId: string, text: string) => void;
  onRetry: (contactId: string) => void;
  onRespond: (offerId: string, accept: boolean) => void;
}

/** Short label under each avatar; names that would not fit the five-wide row are shortened. */
const shortName = (contact: ContactView): string =>
  contact.kind === 'advisor' ? 'Analyst'
    : contact.kind === 'region' ? regionProfileByContact(contact.id)?.shortName ?? contact.name
      : getFactionIdentity(contact.id).name.replace(' Executive', ' Exec').replace(' Labs', '');

const renderContacts = (options: RailTalkOptions, callbacks: RailTalkCallbacks): HTMLElement => {
  const row = div({ className: 'rail-contacts', attrs: { role: 'tablist', 'aria-label': 'Conversations' } });
  let regionsStarted = false;
  for (const contact of options.contacts) {
    // The regions follow the factions under their own heading.
    if (contact.kind === 'region' && !regionsStarted) {
      regionsStarted = true;
      row.appendChild(span({ className: 'rail-contacts__heading', text: 'Regions', attrs: { role: 'presentation' } }));
    }
    const active = contact.id === options.thread.contact.id;
    const item = button({
      className: `rail-contact${active ? ' is-active' : ''}`,
      dataset: { contactId: contact.id },
      attrs: { role: 'tab', 'aria-selected': active ? 'true' : 'false', title: contact.name, type: 'button' },
    }) as HTMLButtonElement;
    const face = span({ className: 'rail-contact__face' });
    face.appendChild(avatar(contact.id, 34));
    if (contact.needsYou) face.appendChild(span({ className: 'rail-dot rail-dot--needs', attrs: { 'aria-label': 'Needs your answer' } }));
    else if (contact.unread > 0) face.appendChild(span({ className: 'rail-dot rail-dot--unread', attrs: { 'aria-label': `${contact.unread} unread` } }));
    item.append(face, span({ className: 'rail-contact__name', text: shortName(contact) }));
    item.addEventListener('click', () => callbacks.onSelect(contact.id));
    row.appendChild(item);
  }
  return row;
};

const renderOffer = (offer: OfferView, thinking: boolean, busy: boolean, callbacks: RailTalkCallbacks): HTMLElement => {
  const card = div({ className: `rail-offer rail-offer--${offer.state}`, dataset: { offerId: offer.id, offerKind: offer.kind } });
  const head = div({ className: 'rail-offer__head' });
  head.append(
    iconSpan('scroll'),
    span({ className: 'rail-offer__label', text: offer.label }),
    span({
      className: `rail-tag rail-tag--${offer.state === 'active' ? 'good' : offer.state === 'incoming' ? 'warn' : 'open'}`,
      text: offer.state === 'incoming' ? 'Needs you' : offer.state === 'outgoing' ? 'Offered' : 'In force',
    }),
  );
  card.append(head, div({ className: 'rail-offer__terms', text: offer.terms }));
  if (offer.state === 'incoming') {
    const actions = div({ className: 'rail-actions' });
    const accept = button({ className: 'rail-btn rail-btn--primary rail-offer__accept', text: 'Accept' }) as HTMLButtonElement;
    const decline = button({ className: 'rail-btn rail-offer__decline', text: 'Decline' }) as HTMLButtonElement;
    accept.disabled = decline.disabled = busy;
    accept.addEventListener('click', () => callbacks.onRespond(offer.id, true));
    decline.addEventListener('click', () => callbacks.onRespond(offer.id, false));
    actions.append(accept, decline);
    card.appendChild(actions);
  } else if (offer.state === 'outgoing') {
    card.appendChild(div({ className: 'rail-offer__status', text: thinking ? 'Awaiting reply, they are considering it' : 'Awaiting reply' }));
  } else {
    card.appendChild(div({
      className: 'rail-offer__status',
      text: offer.remaining === null ? 'In force.' : `In force, ${plural(offer.remaining, 'quarter')} left (to the end of ${quarterLabel(offer.endTurn ?? 0)}).`,
    }));
  }
  return card;
};

const renderMessage = (message: ThreadMessage, contact: ContactView): HTMLElement => {
  if (message.role === 'user') {
    const row = div({ className: 'rail-msg rail-msg--you' });
    row.appendChild(div({ className: 'rail-bubble rail-bubble--you', text: message.content }));
    return row;
  }
  const row = div({ className: 'rail-msg rail-msg--them' });
  row.appendChild(avatar(contact.id, 26));
  const body = div({ className: 'rail-msg__body' });
  body.append(span({ className: 'rail-msg__name', text: contact.name }), div({ className: 'rail-bubble rail-bubble--them', html: renderInlineMarkdown(message.content) }));
  row.appendChild(body);
  return row;
};

const renderThread = (options: RailTalkOptions, callbacks: RailTalkCallbacks): HTMLElement => {
  const { thread } = options;
  const view = div({ className: 'rail-thread rail-talk__thread', dataset: { contactId: thread.contact.id } });

  const header = div({ className: 'rail-talk__header' });
  header.append(span({ className: 'rail-talk__name', text: thread.contact.name }), span({ className: 'rail-talk__role', text: thread.contact.role }));
  if (thread.contact.status) header.appendChild(span({ className: 'rail-tag rail-tag--warn', text: thread.contact.status }));
  view.appendChild(header);

  if (!thread.messages.length && !thread.offers.length && !thread.typing) {
    view.appendChild(div({
      className: 'rail-empty rail-talk__empty',
      text: thread.contact.kind === 'advisor'
        ? 'Ask your analyst anything about the race. Pick a question below or write your own.'
        : thread.contact.kind === 'region'
          ? `No messages with ${thread.contact.name} yet. They speak for their region and bargain for it. Nothing they agree to is settled until it happens.`
          : `No messages with ${thread.contact.name} yet. Start with an opener below or write your own.`,
    }));
  }

  let lastQuarter = '';
  for (const message of thread.messages) {
    const label = quarterLabel(message.turn ?? options.turn);
    if (label !== lastQuarter) {
      view.appendChild(div({ className: 'rail-thread__quarter', text: label }));
      lastQuarter = label;
    }
    view.appendChild(renderMessage(message, thread.contact));
  }

  for (const offer of thread.offers) {
    view.appendChild(renderOffer(offer, thread.typing, options.busy, callbacks));
  }

  if (thread.typing) {
    const row = div({ className: 'rail-msg rail-msg--them' });
    row.appendChild(avatar(thread.contact.id, 26));
    const body = div({ className: 'rail-msg__body' });
    body.append(span({ className: 'rail-msg__name', text: thread.contact.name }), div({ className: 'rail-bubble rail-bubble--typing', children: [typingDots(`${thread.contact.name} is writing`)] }));
    row.appendChild(body);
    view.appendChild(row);
  }

  if (thread.failure) {
    const failure = div({ className: 'rail-card rail-card--bad rail-failure', attrs: { role: 'alert' } });
    failure.appendChild(div({ className: 'rail-card__text', text: thread.failure.message }));
    const retry = button({ className: 'rail-btn rail-btn--primary rail-talk__retry', text: 'Retry' }) as HTMLButtonElement;
    retry.disabled = options.busy || thread.typing;
    retry.addEventListener('click', () => callbacks.onRetry(thread.contact.id));
    failure.appendChild(div({ className: 'rail-actions', children: [retry] }));
    view.appendChild(failure);
  }
  return view;
};

const renderComposer = (options: RailTalkOptions, callbacks: RailTalkCallbacks): HTMLElement => {
  const { thread } = options;
  const composer = div({ className: 'rail-composer rail-talk__composer' });
  if (thread.openers.length) {
    const chips = div({ className: 'rail-chips', attrs: { role: 'group', 'aria-label': `Openers for ${thread.contact.name}` } });
    for (const opener of thread.openers) {
      const chip = button({ className: 'rail-chip', text: opener.label, dataset: { opener: opener.id }, attrs: { title: opener.text, type: 'button' } }) as HTMLButtonElement;
      chip.disabled = options.busy;
      chip.addEventListener('click', () => {
        const input = composer.querySelector('textarea') as HTMLTextAreaElement;
        input.value = opener.text;
        callbacks.onDraftChange(thread.contact.id, input.value);
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
      chips.appendChild(chip);
    }
    composer.appendChild(chips);
  }
  const row = div({ className: 'rail-composer__row' });
  const input = el('textarea', { className: 'rail-composer__input rail-talk__input', dataset: { railInput: `talk:${thread.contact.id}` } }) as HTMLTextAreaElement;
  input.rows = 2;
  input.placeholder = thread.contact.kind === 'advisor' ? 'Ask your analyst' : `Message ${thread.contact.name}`;
  input.setAttribute('aria-label', input.placeholder);
  input.value = thread.draft;
  input.disabled = options.busy;
  const send = button({ className: 'rail-composer__send rail-talk__send', attrs: { type: 'button', title: 'Send message', 'aria-label': 'Send message' } }) as HTMLButtonElement;
  send.append(iconSpan('send'), span({ className: 'rail-composer__send-label', text: 'Send' }));
  send.disabled = options.busy;
  const submit = (): void => {
    const text = input.value.trim();
    if (!text) return;
    callbacks.onSend(thread.contact.id, text);
    input.value = '';
  };
  send.addEventListener('click', submit);
  input.addEventListener('input', () => callbacks.onDraftChange(thread.contact.id, input.value));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  });
  row.append(input, send);
  composer.appendChild(row);
  composer.appendChild(div({ className: 'rail-composer__hint', text: 'Enter sends. Shift and Enter adds a line.' }));
  return composer;
};

export const renderTalkTab = (options: RailTalkOptions, callbacks: RailTalkCallbacks): HTMLElement => {
  const root = div({ className: 'rail-tab rail-talk' });
  root.appendChild(renderContacts(options, callbacks));
  const scroll = div({ className: 'rail-tab__scroll', dataset: { scrollKey: `talk:${options.thread.contact.id}`, stick: 'bottom' } });
  scroll.appendChild(renderThread(options, callbacks));
  root.append(scroll, renderComposer(options, callbacks));
  return root;
};
