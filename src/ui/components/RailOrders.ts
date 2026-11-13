/**
 * Orders tab: compute posture, then a conversation with your chief of staff. Write anything, any length. Your words
 * go to the gamemaster as written; the chief of staff only talks them over with you and may ask one question.
 * The gamemaster rules on what you actually do when you advance.
 */
import '../styles/rail.css';
import { div, el, span, button } from './base.js';
import type { GameState, Posture, PostureKey } from '../../core/types.js';
import type { CosReply } from '../../ai/chiefOfStaff.js';
import { POSTURE_KEYS } from '../../core/posture.js';
import { renderPostureSection, POSTURE_LABELS, type CampaignPanelCallbacks } from './CampaignPanel.js';
import { iconSpan, typingDots } from '../rail/dom.js';
import type { Suggestion } from '../rail/types.js';

export interface RailOrdersOptions {
  state: GameState;
  playerId: string;
  busy: boolean;
  /** Directives queued for this quarter, in the order the player sent them. */
  directives: string[];
  draft: string;
  pending: boolean;
  note: string;
  source: 'llm' | 'fallback' | 'error';
  /** The chief of staff's reply to each message above (null while unanswered). */
  replies: Array<CosReply | null>;
  /** A posture change the chief of staff read in the orders, already limited by the reallocation budget. */
  preparedPosture: Posture | null;
  suggestions: Suggestion[];
}

export interface RailOrdersCallbacks extends CampaignPanelCallbacks {
  onSubmit: (text: string) => void;
  onDraftChange: (text: string) => void;
  onEditDirective: (index: number) => void;
  onRemoveDirective: (index: number) => void;
  onRetry: () => void;
}

const detailRow = (label: string, value: string): HTMLElement => {
  const row = div({ className: 'rail-move__row' });
  row.append(span({ className: 'rail-move__label', text: label }), span({ className: 'rail-move__value', text: value }));
  return row;
};

const renderPreparedPosture = (options: RailOrdersOptions, prepared: Posture): HTMLElement => {
  const faction = options.state.factions[options.playerId];
  const labels = POSTURE_LABELS[faction?.type ?? 'lab'];
  const card = div({ className: 'rail-move rail-move--posture', dataset: { prepared: 'posture' } });
  const head = div({ className: 'rail-move__head' });
  head.append(span({ className: 'rail-move__name', text: 'Compute posture change' }), span({ className: 'rail-tag rail-tag--open', text: 'When you advance' }));
  card.appendChild(head);
  const now = faction?.posture;
  const text = POSTURE_KEYS.map((key: PostureKey) => `${labels[key]} ${prepared[key]}%${now && now[key] !== prepared[key] ? ` (from ${now[key]}%)` : ''}`).join(', ');
  card.appendChild(detailRow('New split', text));
  return card;
};

const interpreterAvatar = (): HTMLElement => {
  const node = span({ className: 'rail-avatar rail-avatar--advisor rail-avatar--chief' });
  node.style.setProperty('--avatar-size', '26px');
  node.appendChild(iconSpan('clipboard'));
  return node;
};

const replyRow = (...children: HTMLElement[]): HTMLElement => {
  const row = div({ className: 'rail-msg rail-msg--them' });
  row.appendChild(interpreterAvatar());
  const body = div({ className: 'rail-msg__body' });
  body.appendChild(span({ className: 'rail-msg__name', text: 'Chief of staff' }));
  body.append(...children);
  row.appendChild(body);
  return row;
};

const renderAnswer = (reply: CosReply, latest: boolean, options: RailOrdersOptions): HTMLElement => {
  const card = div({ className: 'rail-bubble rail-bubble--them rail-orders__prepared rail-cos' });
  card.appendChild(div({ className: 'rail-cos__plan', text: reply.reply }));
  if (reply.question) card.appendChild(div({ className: 'rail-cos__question', text: reply.question }));
  if (reply.launch) card.appendChild(div({ className: 'rail-cos__aside', text: 'These orders announce your deployment window or launch.' }));
  if (latest && options.preparedPosture) card.appendChild(renderPreparedPosture(options, options.preparedPosture));
  return card;
};

const renderReply = (options: RailOrdersOptions, callbacks: RailOrdersCallbacks, index: number): HTMLElement | null => {
  const latest = index === options.directives.length - 1;
  const reply = options.replies[index] ?? null;
  if (reply) {
    const node = renderAnswer(reply, latest, options);
    if (!latest) return replyRow(node);
    const actions = div({ className: 'rail-actions' });
    const edit = button({ className: 'rail-btn rail-orders__edit', text: 'Edit my orders' }) as HTMLButtonElement;
    edit.disabled = options.busy;
    edit.addEventListener('click', () => callbacks.onEditDirective(index));
    actions.appendChild(edit);
    const hint = div({ className: 'rail-card__hint', text: reply.question ? 'Answer below, change your orders, or advance. Your words go to the gamemaster as you wrote them.' : 'Add more below, or advance. Your words go to the gamemaster as you wrote them.' });
    return replyRow(node, actions, hint);
  }
  if (!latest) return null;
  if (options.pending) {
    return replyRow(div({ className: 'rail-bubble rail-bubble--typing', children: [typingDots('Your chief of staff is reading your orders')] }));
  }
  const card = div({ className: 'rail-card rail-card--bad rail-orders__failed' });
  card.append(
    div({ className: 'rail-card__title', text: 'Your chief of staff did not answer' }),
    div({ className: 'rail-card__text', text: options.source === 'error' ? options.note : 'Your chief of staff has not replied yet. Your orders still go to the gamemaster as written.' }),
  );
  const actions = div({ className: 'rail-actions' });
  const retry = button({ className: 'rail-btn rail-btn--primary rail-orders__retry', text: 'Retry' }) as HTMLButtonElement;
  retry.disabled = options.busy;
  retry.addEventListener('click', callbacks.onRetry);
  const edit = button({ className: 'rail-btn rail-orders__edit', text: 'Edit' }) as HTMLButtonElement;
  edit.disabled = options.busy;
  edit.addEventListener('click', () => callbacks.onEditDirective(index));
  actions.append(retry, edit);
  card.appendChild(actions);
  return replyRow(card);
};

const renderThread = (options: RailOrdersOptions, callbacks: RailOrdersCallbacks): HTMLElement => {
  const thread = div({ className: 'rail-thread rail-orders__thread' });
  if (!options.directives.length) {
    const intro = div({ className: 'rail-card rail-orders__intro' });
    intro.append(
      div({ className: 'rail-card__title', text: 'What do you want to happen this quarter?' }),
      div({ className: 'rail-card__text', text: 'Write anything, as long as you like: several initiatives, secret work, deals, conditions. There is no list of moves. Your words go to the gamemaster exactly as you wrote them, and it decides what happens when you advance. Your chief of staff will talk them over with you first if you send them.' }),
    );
    thread.appendChild(replyRow(intro));
    return thread;
  }
  options.directives.forEach((text, index) => {
    const row = div({ className: 'rail-msg rail-msg--you', dataset: { directiveIndex: String(index) } });
    const bubble = div({ className: 'rail-bubble rail-bubble--you' });
    bubble.appendChild(div({ className: 'rail-bubble__text', text }));
    const tools = div({ className: 'rail-bubble__tools' });
    const remove = button({ className: 'rail-link rail-orders__remove', text: 'Remove', attrs: { 'aria-label': `Remove directive ${index + 1}` } }) as HTMLButtonElement;
    remove.disabled = options.busy;
    remove.addEventListener('click', () => callbacks.onRemoveDirective(index));
    tools.appendChild(remove);
    row.append(bubble, tools);
    thread.appendChild(row);
    const reply = renderReply(options, callbacks, index);
    if (reply) thread.appendChild(reply);
  });
  return thread;
};

const renderComposer = (options: RailOrdersOptions, callbacks: RailOrdersCallbacks): HTMLElement => {
  const composer = div({ className: 'rail-composer command-center__directive' });

  if (options.suggestions.length) {
    const chips = div({ className: 'rail-chips', attrs: { role: 'group', 'aria-label': 'Suggested orders' } });
    for (const suggestion of options.suggestions) {
      const chip = button({ className: 'rail-chip', text: suggestion.label, dataset: { suggestion: suggestion.id }, attrs: { title: suggestion.text, type: 'button' } }) as HTMLButtonElement;
      chip.disabled = options.busy;
      chip.addEventListener('click', () => {
        const input = composer.querySelector('textarea') as HTMLTextAreaElement;
        input.value = input.value.trim() ? `${input.value.trim()}\n${suggestion.text}` : suggestion.text;
        callbacks.onDraftChange(input.value);
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
      chips.appendChild(chip);
    }
    composer.appendChild(chips);
  }

  const row = div({ className: 'rail-composer__row' });
  const input = el('textarea', { className: 'rail-composer__input command-center__directive-input', dataset: { railInput: 'orders' } }) as HTMLTextAreaElement;
  input.rows = 2;
  input.setAttribute('aria-label', 'Your orders, in plain language');
  input.placeholder = 'Tell your chief of staff what to do this quarter';
  input.value = options.draft;
  input.disabled = options.busy;

  const submit = button({ className: 'rail-composer__send command-center__directive-submit', attrs: { type: 'button', title: 'Send these orders to your chief of staff', 'aria-label': 'Send these orders to your chief of staff' } }) as HTMLButtonElement;
  submit.append(iconSpan('send'), span({ className: 'rail-composer__send-label', text: 'Send' }));
  submit.disabled = options.busy;

  const send = (): void => {
    const text = input.value.trim();
    if (!text) return;
    callbacks.onSubmit(text);
    input.value = '';
  };
  submit.addEventListener('click', send);
  input.addEventListener('input', () => callbacks.onDraftChange(input.value));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send();
    }
  });
  row.append(input, submit);
  composer.appendChild(row);
  composer.appendChild(div({ className: 'rail-composer__hint', text: 'Enter adds a line. Ctrl or Cmd and Enter sends your orders.' }));
  return composer;
};

export const renderOrdersTab = (options: RailOrdersOptions, callbacks: RailOrdersCallbacks): HTMLElement => {
  const root = div({ className: 'rail-tab rail-orders' });
  const scroll = div({ className: 'rail-tab__scroll', dataset: { scrollKey: 'orders', stick: 'bottom' } });
  scroll.append(
    renderPostureSection({ state: options.state, playerFactionId: options.playerId, busy: options.busy }, callbacks),
    renderThread(options, callbacks),
  );
  root.append(scroll, renderComposer(options, callbacks));
  return root;
};
