/**
 * The command rail: a fixed header (date, turn, research, Advance), four tabs, and the open tab's body.
 * Orders, Talk, Brief and Standing each live in their own module; this file only assembles them.
 *
 * Stable hooks: `.command-center`, `.command-center__advance-btn`, `.command-center__action-btn--tech`,
 * `[data-rail-tab="orders|talk|brief|standing"]`, `[data-rail-panel]`, `.rail-tab__scroll`.
 */
import '../styles/rail.css';
import { div, el, span, button } from './base.js';
import { iconSpan } from '../rail/dom.js';
import { RAIL_TABS, type RailTab } from '../rail/railState.js';
import { MAX_TURN } from '../../core/constants.js';
import type { GameState } from '../../core/types.js';
import type { CampaignPanelCallbacks } from './CampaignPanel.js';
import { renderOrdersTab, type RailOrdersCallbacks, type RailOrdersOptions } from './RailOrders.js';
import { renderTalkTab, type RailTalkCallbacks, type RailTalkOptions } from './RailTalk.js';
import { renderBriefTab, type RailBriefCallbacks, type RailBriefOptions } from './RailBrief.js';
import { renderStandingTab, type RailStandingOptions } from './RailStanding.js';

export interface RailBadge {
  /** Unread messages or new items. */
  unread: number;
  /** Something is waiting for the player's decision. */
  needsYou: boolean;
}

export interface ExpandedCommandCenterOptions {
  gameState: GameState;
  playerFactionId: string;
  campaignStarted: boolean;
  hasPendingEvent: boolean;
  busy: boolean;
  planPending: boolean;
  tab: RailTab;
  badges: Record<RailTab, RailBadge>;
  orders: RailOrdersOptions;
  talk: RailTalkOptions;
  brief: RailBriefOptions;
  standing: RailStandingOptions;
}

export interface ExpandedCommandCenterCallbacks {
  onAdvanceTurn: () => void;
  onOpenTechTree: () => void;
  onSelectTab: (tab: RailTab) => void;
  orders: RailOrdersCallbacks;
  talk: RailTalkCallbacks;
  brief: RailBriefCallbacks;
  standing: CampaignPanelCallbacks;
}

const TAB_META: Record<RailTab, { label: string; icon: string; purpose: string }> = {
  orders: { label: 'Orders', icon: 'clipboard', purpose: 'Tell your team what to do this quarter' },
  talk: { label: 'Talk', icon: 'satellite', purpose: 'Message your analyst and the other factions' },
  brief: { label: 'Brief', icon: 'scroll', purpose: 'What happened last quarter and what needs you' },
  standing: { label: 'Standing', icon: 'chart', purpose: 'How you win, agreements, economy and research' },
};

const advanceLabel = (started: boolean, pendingEvent: boolean, over: boolean): string => {
  if (!started) return 'Select faction';
  if (pendingEvent) return 'Resolve event';
  if (over) return 'Campaign ended';
  return 'Advance quarter';
};

const renderHeader = (options: ExpandedCommandCenterOptions, callbacks: ExpandedCommandCenterCallbacks): HTMLElement => {
  const { gameState } = options;
  const bar = el('header', { className: 'command-center__turn-bar' });
  const info = div({ className: 'command-center__turn-info' });
  info.append(
    span({ className: 'command-center__turn-date', text: `${gameState.year} Q${gameState.quarter}` }),
    span({ className: 'command-center__turn-number', text: `Turn ${Math.min(gameState.turn + 1, MAX_TURN)} of ${MAX_TURN}` }),
  );

  const tech = button({ className: 'command-center__action-btn command-center__action-btn--tech', attrs: { type: 'button', title: 'Open research (T)', 'aria-label': 'Open research' } }) as HTMLButtonElement;
  tech.append(iconSpan('flask'), span({ className: 'command-center__action-label', text: 'Research' }));
  tech.disabled = options.busy;
  tech.addEventListener('click', callbacks.onOpenTechTree);

  const advance = button({ className: 'command-center__advance-btn', text: advanceLabel(options.campaignStarted, options.hasPendingEvent, gameState.gameOver), attrs: { type: 'button' } }) as HTMLButtonElement;
  advance.disabled = !options.campaignStarted || gameState.gameOver || options.busy || options.planPending;

  bar.append(info, tech, advance);
  return bar;
};

const renderTabs = (options: ExpandedCommandCenterOptions, callbacks: ExpandedCommandCenterCallbacks): HTMLElement => {
  const nav = el('nav', { className: 'rail-tabs', attrs: { role: 'tablist', 'aria-label': 'Command rail' } });
  for (const tab of RAIL_TABS) {
    const meta = TAB_META[tab];
    const badge = options.badges[tab];
    const active = options.tab === tab;
    const item = button({
      className: `rail-tab-btn${active ? ' is-active' : ''}`,
      dataset: { railTab: tab },
      attrs: { role: 'tab', type: 'button', 'aria-selected': active ? 'true' : 'false', title: meta.purpose, tabindex: active ? 0 : -1 },
    }) as HTMLButtonElement;
    item.append(iconSpan(meta.icon, 'rail-tab-btn__icon'), span({ className: 'rail-tab-btn__label', text: meta.label }));
    if (badge.needsYou) {
      item.appendChild(span({ className: 'rail-dot rail-dot--needs', attrs: { 'aria-label': 'Needs you' } }));
      item.dataset.needsYou = 'true';
    } else if (badge.unread > 0) {
      item.appendChild(span({ className: 'rail-dot rail-dot--unread', attrs: { 'aria-label': `${badge.unread} unread` } }));
    }
    if (badge.unread > 0) item.dataset.unread = String(badge.unread);
    item.addEventListener('click', () => callbacks.onSelectTab(tab));
    nav.appendChild(item);
  }
  nav.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const index = RAIL_TABS.indexOf(options.tab);
    const next = RAIL_TABS[(index + (event.key === 'ArrowRight' ? 1 : RAIL_TABS.length - 1)) % RAIL_TABS.length];
    event.preventDefault();
    callbacks.onSelectTab(next);
  });
  return nav;
};

export function renderExpandedCommandCenter(
  options: ExpandedCommandCenterOptions,
  callbacks: ExpandedCommandCenterCallbacks,
): HTMLElement {
  const faction = options.gameState.factions[options.playerFactionId];
  if (!faction) return div({ className: 'command-center', text: 'No faction selected' });

  const root = div({ className: 'command-center', dataset: { railActive: options.tab } });
  root.append(renderHeader(options, callbacks), renderTabs(options, callbacks));

  const panel = div({ className: 'rail-panel', dataset: { railPanel: options.tab }, attrs: { role: 'tabpanel' } });
  switch (options.tab) {
    case 'orders':
      panel.appendChild(renderOrdersTab(options.orders, callbacks.orders));
      break;
    case 'talk':
      panel.appendChild(renderTalkTab(options.talk, callbacks.talk));
      break;
    case 'brief':
      panel.appendChild(renderBriefTab(options.brief, callbacks.brief));
      break;
    case 'standing':
      panel.appendChild(renderStandingTab(options.standing, callbacks.standing));
      break;
  }
  root.appendChild(panel);
  return root;
}
