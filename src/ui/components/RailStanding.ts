/**
 * Standing tab: how you win (closest path with its checklist and live values, the rest collapsed), agreements in
 * force, the economy, and the two research tracks.
 */
import '../styles/rail.css';
import { div, el, span } from './base.js';
import { calculateVictoryProgress, type VictoryProgress } from '../../core/victoryConditions.js';
import { EARLIEST_DECISIVE_TURN, VICTORY_SUSTAIN_TURNS } from '../../core/constants.js';
import type { GameState } from '../../core/types.js';
import { rail } from '../rail/railState.js';
import { sectionTitle } from '../rail/dom.js';
import {
  renderAgreementsSection,
  renderEconomySection,
  renderResearchSection,
  type CampaignPanelCallbacks,
} from './CampaignPanel.js';

export interface RailStandingOptions {
  state: GameState;
  playerId: string;
  busy: boolean;
}

const checklist = (path: VictoryProgress): HTMLElement => {
  const reqs = path.subRequirements ?? path.requirements.map((text) => ({ text, met: false }));
  const list = el('ul', { className: 'rail-checklist' });
  for (const req of reqs) {
    const item = el('li', { className: `rail-checklist__item ${req.met ? 'is-met' : 'is-unmet'}` });
    item.append(span({ className: 'rail-checklist__mark', attrs: { 'aria-hidden': 'true' } }), span({ className: 'rail-checklist__text', text: req.text }));
    item.setAttribute('aria-label', `${req.met ? 'Met' : 'Not met'}: ${req.text}`);
    list.appendChild(item);
  }
  return list;
};

const bar = (progress: number): HTMLElement => {
  const track = div({ className: 'rail-meter', attrs: { role: 'img', 'aria-label': `${progress}% complete` } });
  track.appendChild(div({ className: 'rail-meter__fill', attrs: { style: `width:${Math.max(0, Math.min(100, progress))}%` } }));
  return track;
};

const renderVictory = (options: RailStandingOptions): HTMLElement => {
  const { state, playerId } = options;
  const section = div({ className: 'rail-victory command-center__victory' });
  section.appendChild(sectionTitle('How you win'));
  const all = calculateVictoryProgress(state, playerId);
  const paths = all.filter((p) => !p.isWarning).sort((a, b) => b.progress - a.progress);
  const warnings = all.filter((p) => p.isWarning);
  const [primary, ...others] = paths;

  if (primary) {
    const card = div({ className: 'rail-card rail-victory__primary' });
    const head = div({ className: 'rail-victory__head' });
    head.append(span({ className: 'rail-victory__label', text: `Closest: ${primary.label}` }), span({ className: 'rail-victory__pct', text: `${primary.progress}%` }));
    card.append(head, bar(primary.progress), checklist(primary));
    section.appendChild(card);
  }
  for (const path of others) {
    const key = `standing:${path.type}`;
    const details = el('details', { className: 'rail-victory__other' });
    details.open = Boolean(rail.open[key]);
    details.addEventListener('toggle', () => { rail.open[key] = details.open; });
    const summary = el('summary', { className: 'rail-victory__summary' });
    summary.append(span({ className: 'rail-victory__label', text: path.label }), span({ className: 'rail-victory__pct', text: `${path.progress}%` }));
    details.append(summary, bar(path.progress), checklist(path));
    section.appendChild(details);
  }
  for (const warning of warnings) {
    section.appendChild(div({ className: 'rail-callout rail-callout--warn', text: `${warning.label}: ${warning.currentStatus}.` }));
  }

  const watch = state.victoryWatch;
  if (watch) {
    const mine = watch.factionId === playerId;
    section.appendChild(div({
      className: `rail-callout rail-callout--${mine ? 'good' : 'bad'}`,
      text: `${mine ? 'You are' : `${state.factions[watch.factionId]?.name ?? 'A rival'} is`} holding a decisive lead, ${watch.turns} of ${VICTORY_SUSTAIN_TURNS} quarters. ${mine ? 'Hold it to win.' : 'Break it before they lock the win.'}`,
    }));
  } else if (state.turn < EARLIEST_DECISIVE_TURN) {
    section.appendChild(div({ className: 'rail-note', text: `Decisive wins unlock at turn ${EARLIEST_DECISIVE_TURN}; the lead must then hold ${VICTORY_SUSTAIN_TURNS} quarters.` }));
  }
  return section;
};

export const renderStandingTab = (options: RailStandingOptions, callbacks: CampaignPanelCallbacks): HTMLElement => {
  const root = div({ className: 'rail-tab rail-standing' });
  const scroll = div({ className: 'rail-tab__scroll', dataset: { scrollKey: 'standing', stick: 'top' } });
  const panel = { state: options.state, playerFactionId: options.playerId, busy: options.busy };
  scroll.append(
    renderVictory(options),
    renderAgreementsSection(panel),
    renderEconomySection(panel, callbacks),
    renderResearchSection(panel, callbacks),
  );
  root.appendChild(scroll);
  return root;
};
