/**
 * Orders tab: compute posture, then a conversation with the order interpreter. Your directive is your
 * message; the reply is a card of the moves it prepared, each with target, openness, cost and effect.
 */
import '../styles/rail.css';
import { div, el, span, button } from './base.js';
import type { ActionChoice, GameState, Posture, PostureKey } from '../../core/types.js';
import { describeActionPlan } from '../../core/actionRules.js';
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
  orders: ActionChoice[];
  /** A posture change the interpreter prepared, already limited by the reallocation budget. */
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

const nameFor = (state: GameState, id: string): string => state.factions[id]?.name ?? id;

const detailRow = (label: string, value: string): HTMLElement => {
  const row = div({ className: 'rail-move__row' });
  row.append(span({ className: 'rail-move__label', text: label }), span({ className: 'rail-move__value', text: value }));
  return row;
};

const renderMove = (options: RailOrdersOptions, order: ActionChoice, index: number): HTMLElement => {
  const prior = options.orders.slice(0, index).some((other) => other.actionId === order.actionId);
  const plan = describeActionPlan(options.state, options.playerId, order, prior ? 0.8 : 1);
  const card = div({ className: `rail-move${plan.issue ? ' rail-move--issue' : ''}`, dataset: { moveIndex: String(index) } });
  const head = div({ className: 'rail-move__head' });
  head.append(
    span({ className: 'rail-move__name', text: plan.name }),
    span({ className: `rail-tag rail-tag--${order.openness === 'secret' ? 'secret' : 'open'}`, text: order.openness === 'secret' ? 'Secret' : 'Open' }),
  );
  card.appendChild(head);
  if (order.targetFactionId) card.appendChild(detailRow('Target', nameFor(options.state, order.targetFactionId)));
  card.appendChild(detailRow('Cost', plan.cost));
  card.appendChild(detailRow('Effect', plan.effect));
  if (plan.risk) card.appendChild(detailRow('Risk', plan.risk));
  if (plan.issue) card.appendChild(div({ className: 'rail-move__issue', text: `Needs revision: ${plan.issue}` }));
  return card;
};

const renderPreparedPosture = (options: RailOrdersOptions, prepared: Posture): HTMLElement => {
  const faction = options.state.factions[options.playerId];
  const labels = POSTURE_LABELS[faction?.type ?? 'lab'];
  const card = div({ className: 'rail-move rail-move--posture', dataset: { prepared: 'posture' } });
  const head = div({ className: 'rail-move__head' });
  head.append(span({ className: 'rail-move__name', text: 'Change compute posture' }), span({ className: 'rail-tag rail-tag--open', text: 'When you advance' }));
  card.appendChild(head);
  const now = faction?.posture;
  const text = POSTURE_KEYS.map((key: PostureKey) => `${labels[key]} ${prepared[key]}%${now && now[key] !== prepared[key] ? ` (from ${now[key]}%)` : ''}`).join(', ');
  card.appendChild(detailRow('New split', text));
  return card;
};

const interpreterAvatar = (): HTMLElement => {
  const node = span({ className: 'rail-avatar rail-avatar--advisor rail-avatar--interpreter' });
  node.style.setProperty('--avatar-size', '26px');
  node.appendChild(iconSpan('clipboard'));
  return node;
};

const replyRow = (...children: HTMLElement[]): HTMLElement => {
  const row = div({ className: 'rail-msg rail-msg--them' });
  row.appendChild(interpreterAvatar());
  const body = div({ className: 'rail-msg__body' });
  body.appendChild(span({ className: 'rail-msg__name', text: 'Order interpreter' }));
  body.append(...children);
  row.appendChild(body);
  return row;
};

const renderReply = (options: RailOrdersOptions, callbacks: RailOrdersCallbacks): HTMLElement => {
  if (options.pending) {
    return replyRow(div({ className: 'rail-bubble rail-bubble--typing', children: [typingDots('The interpreter is working')] }));
  }
  const failed = options.source === 'error' || options.note.startsWith('Needs revision:');
  const actions = div({ className: 'rail-actions' });
  const edit = button({ className: 'rail-btn rail-orders__edit', text: 'Edit' }) as HTMLButtonElement;
  edit.disabled = options.busy;
  edit.addEventListener('click', () => callbacks.onEditDirective(options.directives.length - 1));
  const hasMoves = options.orders.length > 0 || options.preparedPosture;

  if (!hasMoves) {
    const card = div({ className: 'rail-card rail-card--bad rail-orders__failed' });
    card.append(
      div({ className: 'rail-card__title', text: 'Could not prepare these orders' }),
      div({ className: 'rail-card__text', text: failed ? options.note : 'These orders have not been prepared yet. Retry to prepare them.' }),
    );
    const retry = button({ className: 'rail-btn rail-btn--primary rail-orders__retry', text: 'Retry' }) as HTMLButtonElement;
    retry.disabled = options.busy;
    retry.addEventListener('click', callbacks.onRetry);
    actions.append(retry, edit);
    card.appendChild(actions);
    return replyRow(card);
  }

  const card = div({ className: `rail-card rail-orders__prepared${failed ? ' rail-card--warn' : ''}` });
  const count = options.orders.length;
  card.appendChild(div({
    className: 'rail-card__title',
    text: count ? `${count} ${count === 1 ? 'move' : 'moves'} prepared` : 'Posture change prepared',
  }));
  if (failed) card.appendChild(div({ className: 'rail-card__text', text: options.note }));
  const list = div({ className: 'rail-moves' });
  options.orders.forEach((order, index) => list.appendChild(renderMove(options, order, index)));
  if (options.preparedPosture) list.appendChild(renderPreparedPosture(options, options.preparedPosture));
  card.appendChild(list);
  if (failed) {
    const retry = button({ className: 'rail-btn rail-orders__retry', text: 'Retry' }) as HTMLButtonElement;
    retry.disabled = options.busy;
    retry.addEventListener('click', callbacks.onRetry);
    actions.appendChild(retry);
  }
  actions.appendChild(edit);
  card.appendChild(actions);
  card.appendChild(div({ className: 'rail-card__hint', text: failed ? 'Fix the issue, then advance.' : 'Advance the quarter to carry these out.' }));
  return replyRow(card);
};

const renderThread = (options: RailOrdersOptions, callbacks: RailOrdersCallbacks): HTMLElement => {
  const thread = div({ className: 'rail-thread rail-orders__thread' });
  if (!options.directives.length) {
    const intro = div({ className: 'rail-card rail-orders__intro' });
    intro.append(
      div({ className: 'rail-card__title', text: 'What do you want to happen this quarter?' }),
      div({ className: 'rail-card__text', text: 'Say it in plain words. Name who it targets and any conditions. You will see the moves it becomes before anything is spent.' }),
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
  });
  thread.appendChild(renderReply(options, callbacks));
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
  input.placeholder = 'Tell your team what to do this quarter';
  input.value = options.draft;
  input.disabled = options.busy;

  const submit = button({ className: 'rail-composer__send command-center__directive-submit', attrs: { type: 'button', title: 'Prepare these orders', 'aria-label': 'Prepare these orders' } }) as HTMLButtonElement;
  submit.append(iconSpan('send'), span({ className: 'rail-composer__send-label', text: 'Prepare' }));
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
  composer.appendChild(div({ className: 'rail-composer__hint', text: 'Enter adds a line. Ctrl or Cmd and Enter prepares your orders.' }));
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
