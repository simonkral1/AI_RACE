/**
 * Brief tab: last quarter in three parts. The agent's summary sits on top and streams in when it arrives;
 * nothing waits on it. Then what you did, what rivals did that you can see, and what needs a decision.
 */
import '../styles/rail.css';
import { div, el, span, button } from './base.js';
import { renderInlineMarkdown } from '../utils/markdownLite.js';
import { avatar, iconSpan, sectionTitle } from '../rail/dom.js';
import { rail } from '../rail/railState.js';
import type { BriefDecision, BriefModel } from '../rail/briefModel.js';

export interface RailBriefOptions {
  model: BriefModel;
  /** The agent's quarter narrative, already trimmed to a few sentences; empty when none. */
  narrative: string;
  narrativeLoading: boolean;
  /** The analyst was asked and did not answer. */
  narrativeFailed: boolean;
  /** Visible log lines of the latest quarter, newest last. */
  log: string[];
  reviewCount: number;
  /** The "Launch window" card (package U6) while any window is open. */
  windowCard?: HTMLElement | null;
}

export interface RailBriefCallbacks {
  onGo: (go: BriefDecision['go']) => void;
  onOpenReview: () => void;
  /** Ask the analyst for the summary again after it did not arrive. */
  onRetryNarrative?: () => void;
}

let streamTimer: ReturnType<typeof setInterval> | null = null;

const reducedMotion = (): boolean => {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

/** Type the narrative in over about a second. The timer outlives re-renders and finds the live node each tick. */
const syncStream = (full: string, node: HTMLElement): void => {
  if (rail.stream.text !== full) rail.stream = { text: full, shown: 0, done: reducedMotion() || !full };
  if (rail.stream.done) {
    node.innerHTML = renderInlineMarkdown(full);
    return;
  }
  node.textContent = full.slice(0, rail.stream.shown);
  if (streamTimer) return;
  streamTimer = setInterval(() => {
    const state = rail.stream;
    state.shown = Math.min(state.text.length, state.shown + 3);
    const live = document.querySelector('.rail-brief__narrative-text') as HTMLElement | null;
    if (state.shown >= state.text.length) {
      state.done = true;
      if (streamTimer) clearInterval(streamTimer);
      streamTimer = null;
      if (live) live.innerHTML = renderInlineMarkdown(state.text);
      return;
    }
    if (live) live.textContent = state.text.slice(0, state.shown);
  }, 24);
};

const renderNarrative = (options: RailBriefOptions, callbacks: RailBriefCallbacks): HTMLElement => {
  const card = div({ className: 'rail-brief__narrative', attrs: { 'aria-live': 'polite' } });
  if (options.narrativeLoading && !options.narrative) {
    card.classList.add('is-loading');
    card.append(
      span({ className: 'rail-skeleton' }),
      span({ className: 'rail-skeleton rail-skeleton--short' }),
      span({ className: 'rail-sr', text: 'The analyst is writing the summary' }),
    );
    return card;
  }
  if (!options.narrative) {
    if (!options.narrativeFailed) return card;
    card.classList.add('is-failed');
    card.appendChild(span({ className: 'rail-note rail-brief__narrative-failed', text: 'The analyst summary did not arrive. The facts below are still accurate.' }));
    if (callbacks.onRetryNarrative) {
      const retry = button({ className: 'rail-btn rail-btn--primary rail-brief__narrative-retry', text: 'Retry', attrs: { type: 'button' } }) as HTMLButtonElement;
      retry.addEventListener('click', callbacks.onRetryNarrative);
      card.appendChild(retry);
    }
    return card;
  }
  const text = span({ className: 'rail-brief__narrative-text' });
  syncStream(options.narrative, text);
  card.append(span({ className: 'rail-brief__byline', text: 'Analyst summary' }), text);
  return card;
};

const effectChips = (effects: string[], failed: boolean): HTMLElement => {
  const row = div({ className: 'rail-effects' });
  for (const effect of effects) {
    const tone = failed ? ' rail-effect--failed' : /^\+/.test(effect) ? ' rail-effect--up' : /^[-\u2212]/.test(effect) ? ' rail-effect--down' : '';
    row.appendChild(span({ className: `rail-effect${tone}`, text: effect }));
  }
  return row;
};

const renderRuling = (options: RailBriefOptions): HTMLElement => {
  const ruling = options.model.ruling!;
  const section = div({ className: 'rail-brief__section rail-brief__ruling', dataset: { verdict: ruling.verdict } });
  section.appendChild(sectionTitle('What you did'));
  const head = div({ className: 'rail-brief__item-head' });
  head.append(
    span({ className: 'rail-brief__item-title', text: ruling.summary || 'Your orders' }),
    span({ className: `rail-tag rail-verdict rail-verdict--${ruling.verdict}`, text: ruling.verdictLabel }),
  );
  section.appendChild(head);
  section.appendChild(div({ className: 'rail-brief__ruling-text', text: ruling.narrative }));
  if (ruling.checks.length) {
    const list = div({ className: 'rail-checks' });
    for (const check of ruling.checks) {
      list.appendChild(div({
        className: `rail-check ${check.succeeded ? 'rail-check--came-off' : 'rail-check--missed'}`,
        text: `${check.what}: ${check.chancePct}% chance. ${check.succeeded ? 'It happened.' : 'It did not happen.'}`,
      }));
    }
    section.appendChild(list);
  }
  if (ruling.effects.length) section.appendChild(effectChips(ruling.effects, false));
  if (ruling.boundedNote) section.appendChild(div({ className: 'rail-note rail-brief__bounded', text: ruling.boundedNote }));
  return section;
};

const renderWorld = (options: RailBriefOptions): HTMLElement | null => {
  const { worldNarrative, situations } = options.model;
  if (!worldNarrative && !situations.length) return null;
  const section = div({ className: 'rail-brief__section rail-brief__world' });
  section.appendChild(sectionTitle('The world', situations.length ? String(situations.length) : ''));
  if (worldNarrative) section.appendChild(div({ className: 'rail-brief__line', text: worldNarrative }));
  for (const situation of situations) {
    const card = div({ className: 'rail-situation', dataset: { situation: situation.id } });
    card.append(
      div({ className: 'rail-situation__title', text: situation.title }),
      div({ className: 'rail-situation__text', text: situation.description }),
      div({ className: 'rail-situation__meta', text: `${situation.eachQuarter.length ? `Each quarter: ${situation.eachQuarter.join('; ')}. ` : 'No direct effect each quarter. '}${situation.ends}.` }),
    );
    section.appendChild(card);
  }
  return section;
};

const renderMoves = (options: RailBriefOptions): HTMLElement => {
  if (options.model.ruling) return renderRuling(options);
  const section = div({ className: 'rail-brief__section rail-brief__moves' });
  section.appendChild(sectionTitle('What you did'));
  const { moves } = options.model;
  if (!moves.length) {
    section.appendChild(div({ className: 'rail-empty', text: options.model.resolved ? 'You gave no orders. Research and your economy carried on.' : 'Nothing has resolved yet. Your first quarter starts when you advance.' }));
    return section;
  }
  for (const move of moves) {
    const row = div({ className: `rail-brief__item${move.failed ? ' is-failed' : ''}` });
    const head = div({ className: 'rail-brief__item-head' });
    head.append(
      span({ className: 'rail-brief__item-title', text: move.targetName ? `${move.title} to ${move.targetName}` : move.title }),
      span({ className: `rail-tag rail-tag--${move.openness === 'secret' ? 'secret' : 'open'}`, text: move.openness === 'secret' ? 'Secret' : 'Open' }),
    );
    row.appendChild(head);
    if (move.effects.length) row.appendChild(effectChips(move.effects, move.failed));
    section.appendChild(row);
  }
  return section;
};

const renderRivals = (options: RailBriefOptions): HTMLElement => {
  const section = div({ className: 'rail-brief__section rail-brief__rivals' });
  section.appendChild(sectionTitle('What rivals did'));
  if (!options.model.rivals.length) {
    section.appendChild(div({ className: 'rail-empty', text: options.model.resolved ? 'You saw no public moves from anyone else.' : 'Rival moves you can see will appear here.' }));
    return section;
  }
  for (const group of options.model.rivals) {
    const block = div({ className: 'rail-brief__group', dataset: { factionId: group.factionId } });
    const head = div({ className: 'rail-brief__group-head' });
    head.append(avatar(group.factionId, 22), span({ className: 'rail-brief__group-name', text: group.name }));
    block.appendChild(head);
    for (const line of group.lines) block.appendChild(div({ className: 'rail-brief__line', text: line }));
    section.appendChild(block);
  }
  return section;
};

const renderDecisions = (options: RailBriefOptions, callbacks: RailBriefCallbacks): HTMLElement => {
  const section = div({ className: 'rail-brief__section rail-brief__decisions' });
  const { decisions } = options.model;
  section.appendChild(sectionTitle('Needs a decision', decisions.length ? String(decisions.length) : ''));
  if (!decisions.length) {
    section.appendChild(div({ className: 'rail-empty', text: 'Nothing is waiting on you.' }));
    return section;
  }
  for (const decision of decisions) {
    const card = div({ className: `rail-decision rail-decision--${decision.kind}`, dataset: { decision: decision.id } });
    const body = div({ className: 'rail-decision__body' });
    body.append(div({ className: 'rail-decision__title', text: decision.title }), div({ className: 'rail-decision__detail', text: decision.detail }));
    const go = button({ className: 'rail-btn rail-decision__go', text: decision.go.label }) as HTMLButtonElement;
    go.addEventListener('click', () => callbacks.onGo(decision.go));
    card.append(body, go);
    section.appendChild(card);
  }
  return section;
};

const renderLog = (options: RailBriefOptions): HTMLElement => {
  const details = el('details', { className: 'rail-brief__log command-center__log' });
  details.open = Boolean(rail.open['brief:log']);
  details.addEventListener('toggle', () => { rail.open['brief:log'] = details.open; });
  details.appendChild(el('summary', { text: `Quarter log (${options.log.length})` }));
  const list = el('ul', { className: 'command-center__log-list' });
  const entries = options.log.slice(-40).reverse();
  if (!entries.length) list.appendChild(el('li', { className: 'command-center__log-item command-center__log-item--empty', text: 'Nothing logged yet.' }));
  for (const entry of entries) list.appendChild(el('li', { className: 'command-center__log-item', text: entry }));
  details.appendChild(list);
  return details;
};

export const renderBriefTab = (options: RailBriefOptions, callbacks: RailBriefCallbacks): HTMLElement => {
  const root = div({ className: 'rail-tab rail-brief' });
  const scroll = div({ className: 'rail-tab__scroll', dataset: { scrollKey: 'brief', stick: 'top' } });
  const head = div({ className: 'rail-brief__head' });
  head.appendChild(el('h2', { className: 'rail-brief__title', text: options.model.resolved ? `Last quarter, ${options.model.resolved}` : 'Opening brief' }));
  if (options.reviewCount > 0) {
    const review = button({ className: 'rail-link command-center__action-btn--review' }) as HTMLButtonElement;
    review.append(iconSpan('clipboard'), document.createTextNode(` Detailed review (${options.reviewCount})`));
    review.addEventListener('click', callbacks.onOpenReview);
    head.appendChild(review);
  }
  scroll.append(
    head,
    ...(options.windowCard ? [options.windowCard] : []),
    renderNarrative(options, callbacks),
    renderMoves(options),
    renderRivals(options),
    ...(renderWorld(options) ? [renderWorld(options)!] : []),
    renderDecisions(options, callbacks),
    renderLog(options),
  );
  root.appendChild(scroll);
  return root;
};
