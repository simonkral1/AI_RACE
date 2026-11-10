/**
 * Deployment-window board (package U6): the banner across the top of the map and the "Launch window" card
 * that sits in the rail's Brief tab for as long as a window is open.
 *
 * Rival window: who is launching and when, what you can see of their risk band and how good that intel is,
 * your own band beside it, and the responses open to you as buttons that write a plain-language order.
 * Your own window: a pre-launch checklist. The hidden true risk is never shown, here or anywhere.
 */
import '../styles/launch.css';
import { div, el, span, button } from './base.js';
import { icon } from '../icons.js';
import { factionSigil, getFactionIdentity } from '../factionIdentity.js';
import type { BandView, ChecklistItem, OutcomeView, ResponseView, WindowBoard, WindowView } from '../launch/windowModel.js';

export interface LaunchCardCallbacks {
  /** Write this order into the composer. */
  onOrder: (text: string) => void;
  onWithdraw: () => void;
}

export interface LaunchBannerCallbacks {
  onOpen: () => void;
  onDismiss: (labId: string, announcedTurn: number) => void;
}

const bandTone = (band: BandView): 'low' | 'mid' | 'high' => {
  const mid = (band.low + band.high) / 2;
  return mid < 0.1 ? 'low' : mid < 0.25 ? 'mid' : 'high';
};

/** A 0 to 100 percent track with the band drawn on it. */
export const bandBar = (band: BandView | null, label: string): HTMLElement => {
  const bar = div({ className: 'launch-bar', attrs: { role: 'img', 'aria-label': band ? `${label}: ${band.label}` : `${label}: unknown` } });
  const track = div({ className: 'launch-bar__track' });
  if (band) {
    const fill = div({ className: `launch-bar__band launch-bar__band--${bandTone(band)}` });
    fill.style.left = `${band.low * 100}%`;
    fill.style.width = `${Math.max(1.5, (band.high - band.low) * 100)}%`;
    track.appendChild(fill);
  } else {
    track.appendChild(div({ className: 'launch-bar__unknown' }));
  }
  bar.appendChild(track);
  return bar;
};

/** "Nexus Labs'" and "OpenBrain's". */
const possessive = (name: string): string => (name.endsWith('s') ? `${name}'` : `${name}'s`);

const sigil = (labId: string, size = 22): HTMLElement => {
  const node = span({ className: 'launch-sigil' });
  node.style.setProperty('--fc', getFactionIdentity(labId).color);
  node.innerHTML = factionSigil(labId, size);
  return node;
};

const riskColumn = (title: string, band: BandView | null, note: string, extraClass = '', source = ''): HTMLElement => {
  const col = div({ className: `launch-risk ${extraClass}`.trim() });
  const head = div({ className: 'launch-risk__head' });
  head.appendChild(span({ className: 'launch-risk__title', text: title }));
  if (source) head.appendChild(span({ className: 'launch-risk__source', text: source }));
  col.appendChild(head);
  col.appendChild(span({ className: `launch-risk__value${band ? '' : ' is-unknown'}`, text: band ? band.label : 'No read' }));
  col.appendChild(bandBar(band, title));
  col.appendChild(span({ className: 'launch-risk__note', text: note }));
  return col;
};

const responseButton = (response: ResponseView, callbacks: LaunchCardCallbacks): HTMLElement => {
  const disabled = response.disabledReason !== null;
  const node = button({
    className: `launch-response${disabled ? ' is-disabled' : ''}`,
    dataset: { response: response.kind, responseId: response.id },
    attrs: disabled ? { 'aria-disabled': 'true' } : {},
  }) as HTMLButtonElement;
  node.type = 'button';
  const head = div({ className: 'launch-response__head' });
  head.append(span({ className: 'launch-response__label', text: response.label }), span({ className: 'launch-response__cost', text: response.cost }));
  node.appendChild(head);
  node.appendChild(div({ className: 'launch-response__line', text: response.consequence }));
  if (disabled) node.appendChild(div({ className: 'launch-response__reason', text: response.disabledReason ?? '' }));
  node.addEventListener('click', () => {
    if (disabled) return;
    callbacks.onOrder(response.order);
  });
  return node;
};

const checklist = (items: ChecklistItem[]): HTMLElement => {
  const list = el('ul', { className: 'launch-check' });
  for (const item of items) {
    const row = el('li', { className: `launch-check__item launch-check__item--${item.tone}`, dataset: { check: item.id } });
    const mark = span({ className: 'launch-check__mark' });
    mark.innerHTML = icon(item.tone === 'ok' ? 'check' : item.tone === 'warn' ? 'zap' : 'clock');
    row.append(mark, span({ className: 'launch-check__text', text: item.text }));
    list.appendChild(row);
  }
  return list;
};

const outcomes = (items: OutcomeView[]): HTMLElement => {
  const list = div({ className: 'launch-outcomes' });
  for (const item of items) {
    const row = div({ className: `launch-outcome launch-outcome--${item.id}`, dataset: { outcome: item.id } });
    row.append(span({ className: 'launch-outcome__title', text: item.title }), span({ className: 'launch-outcome__meaning', text: item.meaning }));
    list.appendChild(row);
  }
  return list;
};

const heading = (text: string): HTMLElement => el('h4', { className: 'launch-card__heading', text });

const rivalCard = (view: WindowView, callbacks: LaunchCardCallbacks): HTMLElement => {
  const card = div({ className: 'launch-card launch-card--rival', dataset: { labId: view.labId } });
  const head = div({ className: 'launch-card__head' });
  const who = div({ className: 'launch-card__who' });
  who.append(sigil(view.labId), div({ className: 'launch-card__names', children: [
    span({ className: 'launch-card__title', text: `${view.labName} is launching` }),
    span({ className: 'launch-card__sub', text: `Announced on turn ${view.announcedTurn}. Launch is set for turn ${view.launchTurn}.` }),
  ] }));
  head.append(who, span({ className: `launch-card__timing${view.quartersLeft <= 1 ? ' is-urgent' : ''}`, text: view.timing }));
  card.appendChild(head);

  const risks = div({ className: 'launch-risks' });
  risks.append(
    riskColumn(`${possessive(view.labName)} band`, view.band, view.intel.detail, '', view.intel.source),
    riskColumn('Your band', view.ownBand, view.ownBand ? 'Your own validation work. A launch that holds wins, whoever launches.' : 'Governments do not carry a launch band.', 'launch-risk--own', view.ownBand ? 'Internal records' : ''),
  );
  card.appendChild(risks);

  card.appendChild(heading('Your responses this quarter'));
  const list = div({ className: 'launch-responses' });
  for (const response of view.responses) list.appendChild(responseButton(response, callbacks));
  card.appendChild(list);
  return card;
};

const ownCard = (view: WindowView, callbacks: LaunchCardCallbacks): HTMLElement => {
  const own = view.own!;
  const card = div({ className: 'launch-card launch-card--own', dataset: { labId: view.labId } });
  const head = div({ className: 'launch-card__head' });
  const who = div({ className: 'launch-card__who' });
  who.append(sigil(view.labId), div({ className: 'launch-card__names', children: [
    span({ className: 'launch-card__title', text: 'Your launch window' }),
    span({ className: 'launch-card__sub', text: own.canLaunch ? 'The window is open: you may launch this quarter.' : `Announced on turn ${view.announcedTurn}. You can launch on turn ${view.launchTurn}.` }),
  ] }));
  head.append(who, span({ className: `launch-card__timing${view.quartersLeft <= 1 ? ' is-urgent' : ''}`, text: view.timing }));
  card.appendChild(head);

  card.appendChild(heading('Pre-launch checklist'));
  const risks = div({ className: 'launch-risks launch-risks--single' });
  risks.appendChild(riskColumn('Your band', own.band, `${view.intel.detail} Assurance ${own.assurance} of ${own.assuranceNeeded}.`, 'launch-risk--own', 'Internal records'));
  card.appendChild(risks);

  card.appendChild(heading('What would narrow it'));
  card.appendChild(checklist(own.narrowing));
  card.appendChild(heading('Licence'));
  card.appendChild(checklist(own.licence));
  card.appendChild(heading('The three outcomes'));
  card.appendChild(outcomes(own.outcomes));

  const actions = div({ className: 'launch-card__actions' });
  const launch = button({ className: `launch-action launch-action--launch${own.launchDisabledReason ? ' is-disabled' : ''}`, text: 'Launch now', dataset: { launchAction: 'launch' } }) as HTMLButtonElement;
  launch.type = 'button';
  if (own.launchDisabledReason) launch.setAttribute('aria-disabled', 'true');
  launch.addEventListener('click', () => { if (!own.launchDisabledReason) callbacks.onOrder(own.launchOrder); });
  const withdraw = button({ className: 'launch-action', text: 'Withdraw the announcement', dataset: { launchAction: 'withdraw' } }) as HTMLButtonElement;
  withdraw.type = 'button';
  withdraw.addEventListener('click', callbacks.onWithdraw);
  actions.append(launch, withdraw);
  if (own.launchDisabledReason) actions.appendChild(span({ className: 'launch-action__reason', text: own.launchDisabledReason }));
  card.appendChild(actions);
  return card;
};

/** The persistent "Launch window" card for the Brief tab; null when no window is open. */
export const renderLaunchWindowCard = (board: WindowBoard, callbacks: LaunchCardCallbacks): HTMLElement | null => {
  if (!board.windows.length) return null;
  const root = div({ className: 'launch-window', id: 'launchWindowCard', dataset: { launchWindow: String(board.windows.length) } });
  const title = div({ className: 'launch-window__head' });
  title.append(span({ className: 'launch-window__icon', html: icon('target') }), el('h3', { className: 'launch-window__title', text: 'Launch window' }));
  root.appendChild(title);
  for (const view of board.windows) root.appendChild(view.isPlayer ? ownCard(view, callbacks) : rivalCard(view, callbacks));
  return root;
};

/** The banner across the top of the map. Windows the player dismissed are left out by the caller. */
export const renderLaunchBanner = (views: WindowView[], callbacks: LaunchBannerCallbacks): HTMLElement | null => {
  if (!views.length) return null;
  const root = div({ className: 'launch-banner', attrs: { role: 'status', 'aria-live': 'polite' } });
  const first = views[0];
  const more = views.length - 1;
  const own = first.isPlayer;
  root.classList.toggle('launch-banner--own', own);
  const lead = span({ className: 'launch-banner__lead' });
  lead.append(sigil(first.labId, 20));
  const text = div({ className: 'launch-banner__text' });
  const title = own ? `Your launch window is open: launch ${first.timing}` : `${first.labName} announced a launch ${first.timing}`;
  text.appendChild(span({ className: 'launch-banner__title', text: title }));
  const detail = own
    ? (first.band ? `Your band is ${first.band.label}.` : 'Check your band before you launch.')
    : (first.band ? `Their risk looks like ${first.band.label} (${first.intel.source.toLowerCase()}).` : 'You have no read on their risk.');
  text.appendChild(span({ className: 'launch-banner__detail', text: more > 0 ? `${detail} ${more} more ${more === 1 ? 'window is' : 'windows are'} open.` : detail }));
  lead.appendChild(text);
  const open = button({ className: 'launch-banner__open', text: 'Open launch window', dataset: { launchBanner: 'open' } }) as HTMLButtonElement;
  open.type = 'button';
  open.addEventListener('click', callbacks.onOpen);
  const dismiss = button({ className: 'launch-banner__dismiss', attrs: { 'aria-label': 'Dismiss this banner' }, dataset: { launchBanner: 'dismiss' } }) as HTMLButtonElement;
  dismiss.type = 'button';
  dismiss.innerHTML = icon('x');
  dismiss.addEventListener('click', () => { for (const view of views) callbacks.onDismiss(view.labId, view.announcedTurn); });
  root.append(lead, open, dismiss);
  return root;
};
