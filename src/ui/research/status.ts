/**
 * Research status widget for the command rail: current project per track with progress and ETA, and a
 * "Decision needed" badge when a track is idle with something to start. Mount it with
 * `renderResearchStatus(container, state, factionId)`; it replaces the container's contents each call.
 */

import '../styles/research.css';
import type { GameState } from '../../core/types.js';
import { div, el, span } from '../components/base.js';
import { readBoardInput } from './engineAdapter.js';
import { progressBar } from './parts.js';
import { buildBoardModel, quartersText, TRACKS } from './viewModel.js';

export const OPEN_RESEARCH_EVENT = 'research-board:open';

export interface ResearchStatusOptions {
  /** Called when the player clicks the widget or its badge. Default: asks the app to open the research board. */
  onOpen?: () => void;
}

export function renderResearchStatus(
  container: HTMLElement,
  state: GameState,
  factionId: string,
  options: ResearchStatusOptions = {},
): void {
  const model = buildBoardModel(readBoardInput(state, factionId));
  const open = options.onOpen ?? (() => window.dispatchEvent(new CustomEvent(OPEN_RESEARCH_EVENT)));
  const root = div({ className: 'rs', dataset: { component: 'research-status' } });
  const needed = TRACKS.some((t) => model.tracks[t].decisionNeeded);

  const head = div({ className: 'rs__head' });
  head.append(span({ className: 'rs__title', text: 'Research' }));
  if (needed) {
    const badge = el('button', { className: 'rb-badge rs__badge', text: 'Decision needed', attrs: { type: 'button', 'aria-label': 'Research decision needed. Open the research board.' } });
    badge.addEventListener('click', open);
    head.append(badge);
  }
  const board = el('button', { className: 'rb-link rs__open', text: 'Open board', attrs: { type: 'button' } });
  board.addEventListener('click', open);
  head.append(board);
  root.append(head);

  for (const track of TRACKS) {
    const t = model.tracks[track];
    const row = div({ className: 'rs__row', dataset: { track } });
    row.append(span({ className: 'rs__label', text: t.label }));
    if (t.project) {
      row.append(span({ className: 'rs__name', text: t.project.option.name }));
      row.append(progressBar(t.project.progress, t.project.cost));
      row.append(span({ className: 'rs__eta', text: quartersText(t.project.eta) }));
      if (t.project.runText) row.append(span({ className: 'rs__run', text: t.project.runText, attrs: { 'data-run': 'true' } }));
    } else {
      row.append(span({ className: 'rs__idle', text: t.decisionNeeded ? 'Idle. Choose a project.' : 'Nothing to start yet' }));
      row.append(span({ className: 'rs__eta', text: `${Math.round(t.pool)} RP` }));
    }
    root.append(row);
  }
  container.replaceChildren(root);
}
