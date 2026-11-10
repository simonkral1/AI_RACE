/**
 * Race timeline chart (package U6): capability generation and assurance for every lab, quarter by quarter,
 * with launch windows and launches marked. Plain SVG, no chart library.
 */
import { createSvgElement } from './base.js';
import { factionColor, factionName } from '../factionIdentity.js';
import type { RaceHistory } from '../endgame/history.js';
import { quarterLabel } from '../rail/railState.js';
import { div, span } from './base.js';

const W = 720;
const LEFT = 46;
const RIGHT = 30;
const TOP = 26;
const PANEL_A = 112;
const GAP = 34;
const PANEL_B = 150;
const BOTTOM = 34;
const HEIGHT = TOP + PANEL_A + GAP + PANEL_B + BOTTOM;

const OUTCOME_COLOUR: Record<string, string> = { success: '#4db87e', contained: '#e0a040', catastrophe: '#f0705f' };
const OUTCOME_WORD: Record<string, string> = { success: 'held', contained: 'contained', catastrophe: 'catastrophe' };

type Attrs = Record<string, string | number>;

const node = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}, text?: string): SVGElementTagNameMap[K] => {
  const element = createSvgElement(tag, {});
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
};

export interface TimelineOptions {
  history: RaceHistory;
  playerId: string;
  /** Lab ids in drawing order. Defaults to every lab in the history. */
  labIds?: string[];
}

/** The chart plus its legend. A short message instead when there is nothing to draw. */
export const renderRaceTimeline = (options: TimelineOptions): HTMLElement => {
  const { history, playerId } = options;
  const root = div({ className: 'eg-timeline' });
  const points = history.points;
  const labIds = options.labIds ?? Object.keys(points[points.length - 1]?.labs ?? {});

  if (points.length < 2 || !labIds.length) {
    root.appendChild(div({ className: 'eg-empty', text: 'There is not enough history to draw the race. It is recorded as you play, so a campaign loaded from a save charts only from the quarter you resumed.' }));
    return root;
  }

  const first = points[0].turn;
  const last = points[points.length - 1].turn;
  const span_ = Math.max(1, last - first);
  const x = (turn: number): number => LEFT + ((turn - first) / span_) * (W - LEFT - RIGHT);
  const aTop = TOP;
  const aBottom = TOP + PANEL_A;
  const bTop = aBottom + GAP;
  const bBottom = bTop + PANEL_B;
  const yGen = (gen: number): number => aBottom - (gen / 4) * PANEL_A;
  const yAssurance = (value: number): number => bBottom - (Math.max(0, Math.min(100, value)) / 100) * PANEL_B;

  const svg = node('svg', { viewBox: `0 0 ${W} ${HEIGHT}`, class: 'eg-timeline__svg', role: 'img', preserveAspectRatio: 'xMidYMid meet' });
  const title = node('title', {}, 'Capability generation and assurance for each lab, by quarter, with launch windows and launches marked');
  svg.appendChild(title);

  // Panel titles and grid.
  const label = (text: string, px: number, py: number, cls = 'eg-timeline__label', anchor = 'start'): SVGElement => node('text', { x: px, y: py, class: cls, 'text-anchor': anchor }, text);
  svg.appendChild(label('Capability generation', LEFT, aTop - 10, 'eg-timeline__panel-title'));
  svg.appendChild(label('Assurance', LEFT, bTop - 10, 'eg-timeline__panel-title'));
  for (let g = 0; g <= 4; g += 1) {
    svg.appendChild(node('line', { x1: LEFT, x2: W - RIGHT, y1: yGen(g), y2: yGen(g), class: 'eg-timeline__grid' }));
    svg.appendChild(label(g === 0 ? '0' : `${g}`, LEFT - 8, yGen(g) + 4, 'eg-timeline__tick', 'end'));
  }
  for (const v of [0, 25, 50, 75, 100]) {
    svg.appendChild(node('line', { x1: LEFT, x2: W - RIGHT, y1: yAssurance(v), y2: yAssurance(v), class: 'eg-timeline__grid' }));
    svg.appendChild(label(String(v), LEFT - 8, yAssurance(v) + 4, 'eg-timeline__tick', 'end'));
  }
  svg.appendChild(node('line', { x1: LEFT, x2: W - RIGHT, y1: yAssurance(90), y2: yAssurance(90), class: 'eg-timeline__required' }));
  svg.appendChild(label('90 needed', W - RIGHT, yAssurance(90) - 4, 'eg-timeline__tick eg-timeline__tick--required', 'end'));

  // Quarter ticks along the bottom.
  const step = span_ <= 10 ? 1 : span_ <= 20 ? 2 : 4;
  for (let turn = first; turn <= last; turn += step) {
    svg.appendChild(node('line', { x1: x(turn), x2: x(turn), y1: bBottom, y2: bBottom + 4, class: 'eg-timeline__grid' }));
    svg.appendChild(label(quarterLabel(turn), x(turn), bBottom + 18, 'eg-timeline__tick', 'middle'));
  }

  // Window and launch markers behind the lines.
  for (const w of history.windows) {
    if (w.turn < first || w.turn > last) continue;
    svg.appendChild(node('line', { x1: x(w.turn), x2: x(w.turn), y1: aTop - 4, y2: bBottom, class: 'eg-timeline__window' }));
  }

  const lines = [...labIds].sort((a, b) => Number(a === playerId) - Number(b === playerId));
  for (const id of lines) {
    const colour = factionColor(id);
    const width = id === playerId ? 3 : 2;
    const present = points.filter((p) => p.labs[id]);
    // Generation: a step line.
    let d = '';
    present.forEach((p, i) => {
      const px = x(p.turn);
      const py = yGen(p.labs[id].gen);
      d += i === 0 ? `M${px.toFixed(1)} ${py.toFixed(1)}` : ` H${px.toFixed(1)} V${py.toFixed(1)}`;
    });
    svg.appendChild(node('path', { d, fill: 'none', stroke: colour, 'stroke-width': width, 'stroke-linejoin': 'round', class: 'eg-timeline__line', 'data-lab': id }));
    // Assurance: a line.
    const a = present.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.turn).toFixed(1)} ${yAssurance(p.labs[id].assurance).toFixed(1)}`).join(' ');
    svg.appendChild(node('path', { d: a, fill: 'none', stroke: colour, 'stroke-width': width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'eg-timeline__line', 'data-lab': id }));
  }

  // Launch markers on top.
  for (const mark of history.launches) {
    const turn = Math.min(Math.max(mark.turn, first), last);
    const colour = OUTCOME_COLOUR[mark.outcome];
    const px = x(turn);
    svg.appendChild(node('line', { x1: px, x2: px, y1: aTop - 4, y2: bBottom, stroke: colour, 'stroke-width': 1.5, class: 'eg-timeline__launch' }));
    svg.appendChild(node('path', { d: `M${px} ${aTop - 12} l6 6 l-6 6 l-6 -6 z`, fill: colour, stroke: 'var(--surface-1)', 'stroke-width': 1, class: 'eg-timeline__diamond', 'data-outcome': mark.outcome }));
    const name = factionName(mark.labId);
    svg.appendChild(label(`${name} ${OUTCOME_WORD[mark.outcome]}`, px + (px > W - 150 ? -10 : 10), aTop - 8, 'eg-timeline__marker-label', px > W - 150 ? 'end' : 'start'));
  }

  const scroll = div({ className: 'eg-timeline__scroll' });
  scroll.appendChild(svg);
  root.appendChild(scroll);
  root.appendChild(div({ className: 'eg-timeline__hint', text: 'Scroll sideways to see the whole race.' }));

  const legend = div({ className: 'eg-legend' });
  for (const id of labIds) {
    const item = span({ className: 'eg-legend__item' });
    const swatch = span({ className: 'eg-legend__swatch' });
    swatch.style.background = factionColor(id);
    item.append(swatch, document.createTextNode(`${factionName(id)}${id === playerId ? ' (you)' : ''}`));
    legend.appendChild(item);
  }
  const windowKey = span({ className: 'eg-legend__item' });
  windowKey.append(span({ className: 'eg-legend__dash' }), document.createTextNode('Launch window announced'));
  const launchKey = span({ className: 'eg-legend__item' });
  const diamond = span({ className: 'eg-legend__diamond' });
  launchKey.append(diamond, document.createTextNode('Launch resolved'));
  legend.append(windowKey, launchKey);
  root.appendChild(legend);
  return root;
};
