/**
 * Endgame screen (package U6). Tells the truth about how the campaign ended, then shows the race:
 * a headline for the person reading it (won, shared the win, a rival won, catastrophe, no winner),
 * the race timeline, the few decisions that mattered, and final standings with sigils.
 */
import '../styles/endgame.css';
import type { GameState } from '../../core/types.js';
import type { LossType, VictoryType } from '../../core/victoryConditions.js';
import { MAX_TURN } from '../../core/constants.js';
import { getGeneration } from '../../core/risk.js';
import { icon } from '../icons.js';
import { factionSigil, getFactionIdentity } from '../factionIdentity.js';
import { quarterLabel } from '../rail/railState.js';
import { endgameHeadline } from '../endgame/headline.js';
import { keyDecisions } from '../endgame/decisions.js';
import { emptyHistory, type RaceHistory } from '../endgame/history.js';
import { div, el, span, button } from './base.js';
import { renderRaceTimeline } from './RaceTimeline.js';

export interface EndgameStats {
  turnsPlayed: number;
  peakCapability: number;
  peakSafety: number;
  peakTrust: number;
  techsUnlocked: number;
}

export interface TurningPoint {
  turn: number;
  year: number;
  quarter: number;
  description: string;
  impact: 'positive' | 'negative' | 'neutral';
}

export interface EndgameAnalysisOptions {
  /** Kept for callers that pass the engine's fields; the headline reads them from the state. */
  victoryType?: VictoryType;
  lossType?: LossType;
  winnerId?: string;
  coWinnerId?: string;
  history?: RaceHistory;
  onRestart?: () => void;
  onMainMenu?: () => void;
}

/** Kept so the component index keeps compiling; styles now live in styles/endgame.css. */
export const ENDGAME_ANALYSIS_STYLES = '';

const sigilNode = (id: string, size: number): HTMLElement => {
  const node = span({ className: 'eg-sigil' });
  node.style.setProperty('--fc', getFactionIdentity(id).color);
  node.innerHTML = factionSigil(id, size);
  return node;
};

const section = (title: string, ...children: Node[]): HTMLElement => {
  const block = el('section', { className: 'eg-section' });
  block.appendChild(el('h3', { className: 'eg-section__title', text: title }));
  block.append(...children);
  return block;
};

const heroSection = (state: GameState, playerId: string): HTMLElement => {
  const headline = endgameHeadline(state, playerId)!;
  const hero = div({ className: `eg-hero eg-hero--${headline.tone}`, dataset: { endKind: headline.kind, endTone: headline.tone } });
  hero.appendChild(span({ className: 'eg-hero__icon', html: icon(headline.icon) }));
  const text = div({ className: 'eg-hero__text' });
  text.appendChild(span({ className: 'eg-hero__kicker', text: headline.kicker }));
  text.appendChild(el('h2', { className: 'eg-hero__title', id: 'endgameTitle', text: headline.title }));
  text.appendChild(el('p', { className: 'eg-hero__subtitle', text: headline.subtitle }));

  const meta = div({ className: 'eg-hero__meta' });
  const winners = [headline.winnerId, headline.coWinnerId].filter(Boolean) as string[];
  for (const id of winners) {
    const chip = span({ className: 'eg-chip eg-chip--winner', dataset: { winner: id } });
    chip.append(sigilNode(id, 14), document.createTextNode(`${state.factions[id]?.name ?? id}${id === playerId ? ' (you)' : ''}`));
    meta.appendChild(chip);
  }
  meta.appendChild(span({ className: 'eg-chip', text: `${quarterLabel(state.turn)}, turn ${state.turn} of ${MAX_TURN}` }));
  text.appendChild(meta);
  hero.appendChild(text);
  return hero;
};

const decisionsSection = (state: GameState, playerId: string, history: RaceHistory): HTMLElement => {
  const items = keyDecisions(state, playerId, history, 4);
  const list = el('ol', { className: 'eg-decisions' });
  if (!items.length) {
    list.appendChild(el('li', { className: 'eg-empty', text: 'Nothing stood out: no fork, licence, window or launch is on the record for this campaign.' }));
  }
  for (const item of items) {
    const row = el('li', { className: `eg-decision eg-decision--${item.tone}`, dataset: { decisionFaction: item.factionId } });
    const head = div({ className: 'eg-decision__head' });
    head.append(sigilNode(item.factionId, 14), span({ className: 'eg-decision__title', text: item.title }), span({ className: 'eg-decision__when', text: item.when }));
    row.append(head, div({ className: 'eg-decision__detail', text: item.detail }));
    list.appendChild(row);
  }
  return section('The decisions that mattered', list);
};

const standingsSection = (state: GameState, playerId: string): HTMLElement => {
  const winners = new Set([state.winnerId, state.coWinnerId].filter(Boolean) as string[]);
  const rows = Object.values(state.factions).sort((a, b) =>
    Number(winners.has(b.id)) - Number(winners.has(a.id)) || b.capabilityScore - a.capabilityScore);
  const table = el('table', { className: 'eg-standings' });
  const head = el('thead');
  const headRow = el('tr');
  for (const text of ['Faction', 'Generation', 'Capability', 'Assurance', 'Trust']) headRow.appendChild(el('th', { text }));
  head.appendChild(headRow);
  table.appendChild(head);
  const body = el('tbody');
  for (const faction of rows) {
    const row = el('tr', { className: `eg-standings__row${faction.id === playerId ? ' is-player' : ''}${winners.has(faction.id) ? ' is-winner' : ''}`, dataset: { factionId: faction.id } });
    const who = el('td', { className: 'eg-standings__who' });
    const label = span({ className: 'eg-standings__name' });
    label.append(sigilNode(faction.id, 16), document.createTextNode(faction.name));
    who.appendChild(label);
    const tags = span({ className: 'eg-standings__tags' });
    if (winners.has(faction.id)) tags.appendChild(span({ className: 'eg-tag eg-tag--winner', text: winners.size > 1 ? 'Shared win' : 'Winner' }));
    if (faction.id === playerId) tags.appendChild(span({ className: 'eg-tag', text: 'You' }));
    who.appendChild(tags);
    row.appendChild(who);
    row.appendChild(el('td', { text: faction.type === 'lab' ? `${getGeneration(faction)} of 4` : 'Government' }));
    row.appendChild(el('td', { text: faction.capabilityScore.toFixed(0) }));
    row.appendChild(el('td', { text: faction.safetyScore.toFixed(0) }));
    row.appendChild(el('td', { text: faction.resources.trust.toFixed(0) }));
    body.appendChild(row);
  }
  table.appendChild(body);
  const wrap = div({ className: 'eg-standings__wrap' });
  wrap.appendChild(table);
  return section('Final standings', wrap);
};

/** Render the endgame screen. The state must be a finished game. */
export function renderEndgameAnalysis(state: GameState, factionId: string, options: EndgameAnalysisOptions = {}): HTMLElement {
  const history = options.history ?? emptyHistory();
  const headline = endgameHeadline(state, factionId);
  const container = div({ className: `eg eg--${headline?.tone ?? 'neutral'}`, dataset: { endgame: headline?.kind ?? 'none' } });
  if (!headline) return container;

  container.appendChild(heroSection(state, factionId));
  container.appendChild(section('The race, quarter by quarter', renderRaceTimeline({ history, playerId: factionId })));
  container.appendChild(decisionsSection(state, factionId, history));
  container.appendChild(standingsSection(state, factionId));

  const actions = div({ className: 'eg-actions' });
  if (options.onRestart) {
    const restart = button({ className: 'eg-btn eg-btn--primary', text: 'Start new campaign', id: 'endgameReset', dataset: { endgame: 'restart' } }) as HTMLButtonElement;
    restart.type = 'button';
    restart.addEventListener('click', options.onRestart);
    actions.appendChild(restart);
  }
  if (options.onMainMenu) {
    const menu = button({ className: 'eg-btn', text: 'Main menu' }) as HTMLButtonElement;
    menu.type = 'button';
    menu.addEventListener('click', options.onMainMenu);
    actions.appendChild(menu);
  }
  container.appendChild(actions);
  return container;
}
