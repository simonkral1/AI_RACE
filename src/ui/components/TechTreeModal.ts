/**
 * TechTreeModal: full-screen research overlay (package U3).
 *
 * Two lanes stacked vertically, Capability (capabilities, ops, hardPower) and
 * Assurance (safety, policy), with tiers running left to right. The graph pans
 * and zooms inside its own frame; the detail sheet is a separate grid column
 * (a bottom row on phones), so no node is ever covered by a panel.
 *
 * Kept under the old file name and class name so app wiring stays stable.
 */

import '../styles/techtree.css';
import { TECH_TREE } from '../../data/techTree.js';
import { getUnifiedResearchPool } from '../../core/research.js';
import type { FactionState, GameState, TechNode } from '../../core/types.js';
import { icon } from '../icons.js';
import { div, el, span } from './base.js';
import {
  BRANCH_LABELS,
  LANES,
  LANE_LABELS,
  getBranchLane,
  getResearchGoals,
  getTechEta,
  type Lane,
} from '../techtree/forecastAdapter.js';
import {
  LAYOUT,
  STATUS_LABELS,
  buildLayout,
  describeEffects,
  describeTrainingRun,
  getMilestone,
  getPathIds,
  getPerkLines,
  getTechStatus,
  matchesSearch,
  type PlacedNode,
  type TreeLayout,
} from '../techtree/model.js';
import { Viewport } from '../techtree/viewport.js';

export interface TechTreeModalCallbacks {
  onClose: () => void;
  /** Make this technology the faction's research goal (setResearchTarget). */
  onSetGoal: (techId: string) => void;
  /** Current game state, for forecasts. */
  getState: () => GameState;
}

/** Extra options accepted for compatibility with the old modal; only `selectedTechId` is used. */
export interface TechTreeOpenOptions {
  selectedTechId?: string | null;
  [key: string]: unknown;
}

type LaneFilter = 'all' | Lane;

const SVG_NS = 'http://www.w3.org/2000/svg';
const FAR_SCALE = 0.5;

const byId = new Map(TECH_TREE.map((n) => [n.id, n]));
const quarters = (n: number): string => `${n} quarter${n === 1 ? '' : 's'}`;
const rp = (n: number): string => `${Math.round(n)} RP`;

export class TechTreeModal {
  private root: HTMLElement | null = null;
  private faction: FactionState | null = null;
  private viewport: Viewport | null = null;
  private layout: TreeLayout | null = null;
  private selectedId: string | null = null;
  private laneFilter: LaneFilter = 'all';
  private showUnavailable = false;
  private query = '';
  private matches: string[] = [];
  private matchCursor = -1;
  private closing = false;
  private needsFit = true;
  private layoutKey = '';
  private returnFocus: HTMLElement | null = null;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private resizeHandler: (() => void) | null = null;

  private els = {
    pool: null as HTMLElement | null,
    goals: null as HTMLElement | null,
    frame: null as HTMLElement | null,
    world: null as HTMLElement | null,
    sheet: null as HTMLElement | null,
    zoom: null as HTMLElement | null,
    search: null as HTMLInputElement | null,
    count: null as HTMLElement | null,
    laneTabs: [] as HTMLButtonElement[],
    unavailable: null as HTMLInputElement | null,
  };

  constructor(private readonly callbacks: TechTreeModalCallbacks) {}

  isOpen(): boolean {
    return this.root !== null && !this.closing;
  }

  open(faction: FactionState, options: TechTreeOpenOptions = {}): void {
    if (this.root) this.destroy();
    this.faction = faction;
    this.closing = false;
    this.needsFit = true;
    this.query = '';
    this.matches = [];
    this.matchCursor = -1;
    this.showUnavailable = false;
    this.laneFilter = window.innerWidth < 720 ? this.defaultMobileLane(faction) : 'all';
    const goalId = faction.researchTarget;
    // Every faction now has a default goal far down the tree, so opening on the goal itself would
    // show only distant locked technologies. Open on the next step toward it instead.
    const nextStep = goalId && byId.has(goalId)
      ? [...getPathIds(faction, goalId)].find((id) => {
        const node = byId.get(id);
        return !!node && !faction.unlockedTechs.has(id) && node.prereqs.every((prereq) => faction.unlockedTechs.has(prereq));
      }) ?? goalId
      : null;
    this.selectedId = (options.selectedTechId && byId.has(options.selectedTechId) ? options.selectedTechId : null)
      ?? nextStep;
    if (this.selectedId && this.laneFilter !== 'all') this.laneFilter = getBranchLane(byId.get(this.selectedId)!.branch);

    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.root = this.build();
    document.body.appendChild(this.root);
    this.bindKeys();
    this.rebuildGraph();
    this.renderChrome();
    this.renderSheet();
    requestAnimationFrame(() => {
      this.root?.classList.add('is-visible');
      this.initialView();
      this.root?.focus({ preventScroll: true });
    });
  }

  /** Called from the app's render loop; keeps selection and viewport. */
  update(faction: FactionState, _options?: TechTreeOpenOptions): void {
    if (!this.root || this.closing) return;
    this.faction = faction;
    this.rebuildGraph();
    this.renderChrome();
    this.renderSheet();
  }

  close(): void {
    if (!this.root || this.closing) return;
    this.closing = true;
    const root = this.root;
    root.classList.remove('is-visible');
    this.unbindKeys();
    window.setTimeout(() => {
      if (this.root === root) this.destroy();
    }, 180);
    this.returnFocus?.focus?.({ preventScroll: true });
  }

  private destroy(): void {
    this.unbindKeys();
    this.viewport?.destroy();
    this.viewport = null;
    this.root?.remove();
    this.root = null;
    this.closing = false;
  }

  /* -------------------------------------------------------------- */
  /* Shell                                                           */
  /* -------------------------------------------------------------- */

  private defaultMobileLane(faction: FactionState): Lane {
    const goal = faction.researchTarget ? byId.get(faction.researchTarget) : undefined;
    return goal ? getBranchLane(goal.branch) : 'capability';
  }

  private build(): HTMLElement {
    const root = div({ className: 'techtree', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Research tree', tabindex: '-1' } });

    // Header: title, pool, goals, close
    const header = el('header', { className: 'tt-header' });
    const title = div({ className: 'tt-title' });
    title.append(span({ className: 'tt-title__label', text: 'Research' }), span({ className: 'tt-title__sub', text: 'What each technology does, and the route to your goals' }));
    this.els.pool = div({ className: 'tt-pool' });
    this.els.goals = div({ className: 'tt-goals' });
    const close = el('button', { className: 'tt-close', attrs: { type: 'button', 'aria-label': 'Close research tree', title: 'Close (Esc)' }, html: icon('x') });
    close.addEventListener('click', () => this.callbacks.onClose());
    header.append(title, this.els.pool, this.els.goals, close);

    // Toolbar: lanes, search, toggle, legend
    const toolbar = div({ className: 'tt-toolbar' });
    const tabs = div({ className: 'tt-lanes', attrs: { role: 'tablist', 'aria-label': 'Lane' } });
    const defs: Array<[LaneFilter, string]> = [['all', 'Both lanes'], ['capability', LANE_LABELS.capability], ['assurance', LANE_LABELS.assurance]];
    this.els.laneTabs = defs.map(([value, label]) => {
      const tab = el('button', { className: 'tt-lane-tab', text: label, attrs: { type: 'button', role: 'tab' }, dataset: { lane: value } });
      tab.addEventListener('click', () => this.setLaneFilter(value));
      tabs.appendChild(tab);
      return tab;
    });

    const searchWrap = div({ className: 'tt-search' });
    const search = el('input', { className: 'tt-search__input', attrs: { type: 'search', placeholder: 'Search technologies', 'aria-label': 'Search technologies', autocomplete: 'off', spellcheck: 'false' } });
    search.addEventListener('input', () => {
      this.query = search.value;
      this.updateMatches(true);
    });
    this.els.search = search;
    this.els.count = span({ className: 'tt-search__count' });
    searchWrap.append(search, this.els.count);

    const toggle = el('label', { className: 'tt-toggle' });
    const box = el('input', { attrs: { type: 'checkbox' } });
    box.addEventListener('change', () => {
      this.showUnavailable = box.checked;
      this.needsFit = true;
      this.rebuildGraph();
      this.initialView();
      this.renderSheet();
    });
    this.els.unavailable = box;
    toggle.append(box, span({ text: 'Show techs my faction cannot research (dimmed)' }));

    const legend = div({ className: 'tt-legend', attrs: { 'aria-hidden': 'true' } });
    for (const [cls, label] of [['owned', 'Owned'], ['available', 'Available'], ['locked', 'Locked'], ['goal', 'On goal path']] as const) {
      legend.appendChild(span({ className: `tt-legend__item tt-legend__item--${cls}`, text: label }));
    }
    toolbar.append(tabs, searchWrap, toggle, legend);

    // Body: graph + sheet (separate grid cells; the graph never sits under the sheet)
    const body = div({ className: 'tt-body' });
    const frame = div({ className: 'tt-graph', attrs: { 'aria-label': 'Technology graph. Drag to pan, scroll to zoom.' } });
    const world = div({ className: 'tt-world' });
    frame.appendChild(world);
    const controls = div({ className: 'tt-controls' });
    const zoomOut = el('button', { className: 'tt-controls__btn', text: '−', attrs: { type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out' } });
    const zoomIn = el('button', { className: 'tt-controls__btn', text: '+', attrs: { type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in' } });
    const fit = el('button', { className: 'tt-controls__btn tt-controls__btn--fit', text: 'Fit to screen', attrs: { type: 'button' } });
    this.els.zoom = span({ className: 'tt-controls__zoom', text: '100%' });
    zoomOut.addEventListener('click', () => this.viewport?.zoomBy(1 / 1.3));
    zoomIn.addEventListener('click', () => this.viewport?.zoomBy(1.3));
    fit.addEventListener('click', () => this.viewport?.fit());
    controls.append(zoomOut, this.els.zoom, zoomIn, fit);
    frame.appendChild(controls);

    const sheet = el('aside', { className: 'tt-sheet', attrs: { 'aria-live': 'polite', 'aria-label': 'Technology details' } });
    body.append(frame, sheet);

    this.els.frame = frame;
    this.els.world = world;
    this.els.sheet = sheet;
    root.append(header, toolbar, body);

    this.viewport = new Viewport(frame, world, {
      onChange: (scale) => {
        frame.classList.toggle('tt-far', scale < FAR_SCALE);
        if (this.els.zoom) this.els.zoom.textContent = `${Math.round(scale * 100)}%`;
      },
    });

    this.resizeHandler = () => {
      if (!this.root) return;
      this.viewport?.zoomBy(1);
    };
    window.addEventListener('resize', this.resizeHandler);
    return root;
  }

  /* -------------------------------------------------------------- */
  /* Header, toolbar                                                 */
  /* -------------------------------------------------------------- */

  private renderChrome(): void {
    const faction = this.faction;
    if (!faction) return;
    const state = this.callbacks.getState();
    const pool = getUnifiedResearchPool(faction);
    const anyId = faction.researchTarget ?? TECH_TREE.find((n) => getTechStatus(faction, n) === 'available')?.id ?? '';
    const income = anyId ? getTechEta(state, faction, anyId).incomePerQuarter : 0;
    if (this.els.pool) {
      this.els.pool.replaceChildren(
        span({ className: 'tt-pool__label', text: 'Research pool' }),
        span({ className: 'tt-pool__value', text: rp(pool) }),
        span({ className: 'tt-pool__rate', text: `about +${Math.round(income)} per quarter` }),
      );
    }
    if (this.els.goals) {
      const goals = getResearchGoals(faction);
      const chips: HTMLElement[] = [];
      for (const lane of LANES) {
        const id = goals[lane];
        const chip = el('button', { className: `tt-goal-chip${id ? '' : ' is-empty'}`, attrs: { type: 'button' } });
        chip.appendChild(span({ className: 'tt-goal-chip__lane', text: `${LANE_LABELS[lane]} goal` }));
        if (id) {
          const node = byId.get(id)!;
          const eta = getTechEta(state, faction, id);
          chip.appendChild(span({ className: 'tt-goal-chip__name', text: node.name }));
          chip.appendChild(span({ className: 'tt-goal-chip__eta', text: eta.etaQuarters === null ? 'unreachable' : `about ${quarters(eta.etaQuarters)}` }));
          chip.addEventListener('click', () => this.select(id, true));
        } else {
          chip.appendChild(span({ className: 'tt-goal-chip__name', text: 'None set' }));
          chip.disabled = true;
        }
        chips.push(chip);
      }
      this.els.goals.replaceChildren(...chips);
    }
    for (const tab of this.els.laneTabs) {
      const on = tab.dataset.lane === this.laneFilter;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', String(on));
    }
    this.updateCount();
  }

  private setLaneFilter(value: LaneFilter): void {
    if (this.laneFilter === value) return;
    this.laneFilter = value;
    if (this.selectedId && value !== 'all' && getBranchLane(byId.get(this.selectedId)!.branch) !== value) {
      this.selectedId = null;
    }
    this.needsFit = true;
    this.rebuildGraph();
    this.initialView();
    this.renderChrome();
    this.renderSheet();
  }

  private updateMatches(jump: boolean): void {
    const q = this.query.trim();
    const lower = q.toLowerCase();
    // Names that start with the query rank first, then word-boundary hits, then anywhere.
    const rank = (p: PlacedNode): number => {
      const name = p.node.name.toLowerCase();
      if (name.startsWith(lower)) return 0;
      return name.includes(` ${lower}`) || name.includes(`-${lower}`) ? 1 : 2;
    };
    this.matches = q && this.layout
      ? this.layout.order.filter((p) => matchesSearch(p.node, q)).sort((a, b) => rank(a) - rank(b) || a.tier - b.tier || a.y - b.y).map((p) => p.node.id)
      : [];
    this.matchCursor = -1;
    this.applyNodeClasses();
    this.updateCount();
    if (jump && this.matches.length > 0) this.stepMatch(1);
  }

  private stepMatch(dir: 1 | -1): void {
    if (this.matches.length === 0) return;
    this.matchCursor = (this.matchCursor + dir + this.matches.length) % this.matches.length;
    this.select(this.matches[this.matchCursor], true);
  }

  private updateCount(): void {
    if (!this.els.count) return;
    this.els.count.textContent = this.query.trim() ? `${this.matches.length} found` : '';
  }

  /* -------------------------------------------------------------- */
  /* Graph                                                           */
  /* -------------------------------------------------------------- */

  private rebuildGraph(): void {
    const faction = this.faction;
    const world = this.els.world;
    if (!faction || !world || !this.viewport) return;
    const lanes = this.laneFilter === 'all' ? undefined : [this.laneFilter];
    this.layout = buildLayout(faction, { showUnavailable: this.showUnavailable, lanes });
    const layout = this.layout;
    this.viewport.setContentSize(layout.width, layout.height);
    world.style.width = `${layout.width}px`;
    world.style.height = `${layout.height}px`;
    world.replaceChildren();

    // Lane and band backgrounds
    for (const lane of layout.lanes) {
      const laneEl = div({ className: `tt-lane tt-lane--${lane.lane}`, attrs: { style: `top:${lane.top}px;height:${lane.height}px;width:${layout.width}px` } });
      laneEl.appendChild(span({ className: 'tt-lane__title', text: LANE_LABELS[lane.lane] }));
      // Tier labels along the top of the lane
      for (let t = 0; t <= layout.maxTier; t++) {
        laneEl.appendChild(span({ className: 'tt-lane__tier', text: `Tier ${t + 1}`, attrs: { style: `left:${LAYOUT.gutter + t * LAYOUT.colW}px;width:${LAYOUT.nodeW}px` } }));
      }
      world.appendChild(laneEl);
      for (const band of lane.bands) {
        const bandEl = div({ className: `tt-band tt-band--${band.branch}`, attrs: { style: `top:${band.top}px;height:${band.height}px;width:${layout.width}px` } });
        bandEl.appendChild(span({ className: 'tt-band__label', text: BRANCH_LABELS[band.branch] }));
        world.appendChild(bandEl);
      }
    }

    // Edges
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'tt-edges');
    svg.setAttribute('width', String(layout.width));
    svg.setAttribute('height', String(layout.height));
    svg.setAttribute('aria-hidden', 'true');
    for (const edge of layout.edges) {
      const a = layout.nodes.get(edge.from)!;
      const b = layout.nodes.get(edge.to)!;
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const dx = Math.max(36, (x2 - x1) * 0.45);
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`);
      path.setAttribute('class', 'tt-edge');
      path.dataset.from = edge.from;
      path.dataset.to = edge.to;
      svg.appendChild(path);
    }
    world.appendChild(svg);

    // Nodes
    for (const placed of layout.order) world.appendChild(this.buildNode(placed));
    this.applyNodeClasses();
    this.updateMatches(false);
  }

  private buildNode(placed: PlacedNode): HTMLElement {
    const faction = this.faction!;
    const node = placed.node;
    const status = getTechStatus(faction, node);
    const effects = describeEffects(node);
    const perks = getPerkLines(node.id);
    const milestone = getMilestone(node.id);

    const card = div({
      className: 'tt-node',
      dataset: { techId: node.id, branch: node.branch, status },
      attrs: { role: 'button', tabindex: '0', style: `left:${placed.x}px;top:${placed.y}px;width:${placed.w}px;height:${placed.h}px`, 'aria-label': `${node.name}, ${STATUS_LABELS[status]}, ${node.cost} research` },
    });
    if (placed.milestone) card.classList.add('tt-node--milestone');

    const head = div({ className: 'tt-node__head' });
    head.appendChild(span({ className: 'tt-node__name', text: node.name }));
    card.appendChild(head);

    const meta = div({ className: 'tt-node__meta' });
    meta.appendChild(span({ className: 'tt-node__cost', text: `${node.cost} RP` }));
    meta.appendChild(span({ className: 'tt-node__state', text: STATUS_LABELS[status] }));
    if (placed.milestone) meta.appendChild(span({ className: 'tt-node__badge', text: 'Milestone' }));
    card.appendChild(meta);

    if (effects.length) card.appendChild(span({ className: 'tt-node__line tt-node__effects', text: effects.join(', '), attrs: { title: effects.join(', ') } }));
    if (milestone?.trainingRun) {
      const t = milestone.trainingRun;
      card.appendChild(span({ className: 'tt-node__line tt-node__train', text: `Training run: ${t.computeThreshold} compute, ${t.capital} capital, ${t.quarters} qtr` }));
    } else if (perks.length) {
      card.appendChild(span({ className: 'tt-node__line tt-node__perk', text: perks.join(', '), attrs: { title: perks.join(', ') } }));
    }

    card.addEventListener('click', () => {
      if (this.viewport?.wasDrag()) return;
      this.select(node.id, false);
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === ' ') {
        e.preventDefault();
        this.select(node.id, false);
      }
    });
    return card;
  }

  /** Recompute highlight classes (selection, goal path, search) without rebuilding. */
  private applyNodeClasses(): void {
    const world = this.els.world;
    const faction = this.faction;
    const layout = this.layout;
    if (!world || !faction || !layout) return;
    const goalId = faction.researchTarget && byId.has(faction.researchTarget) ? faction.researchTarget : null;
    const goalPath = goalId ? getPathIds(faction, goalId) : new Set<string>();
    const selPath = this.selectedId ? getPathIds(faction, this.selectedId) : new Set<string>();
    const selected = this.selectedId;
    const searching = this.query.trim().length > 0;
    const matchSet = new Set(this.matches);
    // The selection also lights up its dependents' edges one step out, so you can see what it unlocks.
    const dependents = new Set(selected ? layout.children.get(selected) ?? [] : []);

    world.classList.toggle('has-selection', Boolean(selected));
    world.querySelectorAll<HTMLElement>('.tt-node').forEach((card) => {
      const id = card.dataset.techId!;
      const status = card.dataset.status as string;
      card.classList.toggle('is-selected', id === selected);
      card.classList.toggle('is-goal', id === goalId);
      card.classList.toggle('on-goal-path', goalPath.has(id) && id !== goalId);
      card.classList.toggle('on-sel-path', selPath.has(id) && id !== selected);
      card.classList.toggle('is-dependent', dependents.has(id));
      card.classList.toggle('is-match', searching && matchSet.has(id));
      card.classList.toggle('is-dim', status === 'unavailable' || (searching && !matchSet.has(id)));
    });
    world.querySelectorAll<SVGPathElement>('.tt-edge').forEach((path) => {
      const from = path.dataset.from!;
      const to = path.dataset.to!;
      path.classList.toggle('on-goal-path', goalPath.has(from) && goalPath.has(to));
      path.classList.toggle('on-sel-path', selPath.has(from) && selPath.has(to));
      path.classList.toggle('to-dependent', selected === from && dependents.has(to));
      path.classList.toggle('is-owned', faction.unlockedTechs.has(from) && faction.unlockedTechs.has(to));
    });
    // Draw highlighted edges last so they sit on top.
    const svg = world.querySelector('.tt-edges');
    svg?.querySelectorAll('.on-goal-path, .on-sel-path, .to-dependent').forEach((p) => svg.appendChild(p));
  }

  private initialView(): void {
    const vp = this.viewport;
    const layout = this.layout;
    if (!vp || !layout || !this.needsFit) return;
    this.needsFit = false;
    const fit = vp.fitScale();
    const sel = this.selectedId ? layout.nodes.get(this.selectedId) : null;
    if (fit >= 0.6) {
      vp.fit();
    } else if (sel) {
      vp.centerOn(sel.x + sel.w / 2, sel.y + sel.h / 2, 0.85);
    } else {
      // Too big to read in one view: open at the start of the tree, legible.
      vp.setView(this.els.frame && this.els.frame.clientWidth < 600 ? 0.7 : 0.85, 12, 12);
    }
  }

  /* -------------------------------------------------------------- */
  /* Selection                                                       */
  /* -------------------------------------------------------------- */

  private select(id: string | null, center: boolean): void {
    this.selectedId = id;
    this.applyNodeClasses();
    this.renderSheet();
    if (id && this.layout && this.viewport) {
      const placed = this.layout.nodes.get(id);
      if (placed) {
        if (center) this.viewport.centerOn(placed.x + placed.w / 2, placed.y + placed.h / 2, Math.max(this.viewport.scale, 0.7));
        else this.viewport.reveal(placed.x, placed.y, placed.w, placed.h);
      }
    }
  }

  /** Arrow-key navigation between connected nodes and column neighbours. */
  private moveSelection(dir: 'left' | 'right' | 'up' | 'down'): void {
    const layout = this.layout;
    if (!layout) return;
    if (!this.selectedId || !layout.nodes.has(this.selectedId)) {
      const first = layout.order.filter((p) => getTechStatus(this.faction!, p.node) === 'available').sort((a, b) => a.tier - b.tier || a.y - b.y)[0] ?? layout.order[0];
      if (first) this.select(first.node.id, true);
      return;
    }
    const cur = layout.nodes.get(this.selectedId)!;
    const cy = cur.y + cur.h / 2;
    let next: PlacedNode | undefined;
    const closest = (ids: string[]): PlacedNode | undefined =>
      ids.map((i) => layout.nodes.get(i)).filter((p): p is PlacedNode => Boolean(p))
        .sort((a, b) => Math.abs(a.y + a.h / 2 - cy) - Math.abs(b.y + b.h / 2 - cy))[0];
    if (dir === 'right') next = closest(layout.children.get(cur.node.id) ?? []);
    else if (dir === 'left') next = closest(layout.parents.get(cur.node.id) ?? []);
    else {
      const column = layout.order.filter((p) => p.tier === cur.tier).sort((a, b) => a.y - b.y);
      const i = column.findIndex((p) => p.node.id === cur.node.id);
      next = column[i + (dir === 'down' ? 1 : -1)];
    }
    if (next) this.select(next.node.id, false);
  }

  /* -------------------------------------------------------------- */
  /* Detail sheet                                                    */
  /* -------------------------------------------------------------- */

  private renderSheet(): void {
    const sheet = this.els.sheet;
    const faction = this.faction;
    if (!sheet || !faction) return;
    const node = this.selectedId ? byId.get(this.selectedId) : undefined;
    if (!node) {
      sheet.replaceChildren(this.emptySheet());
      return;
    }
    const state = this.callbacks.getState();
    const status = getTechStatus(faction, node);
    const eta = getTechEta(state, faction, node.id);
    const lane = getBranchLane(node.branch);
    const placed = this.layout?.nodes.get(node.id);
    const milestone = getMilestone(node.id);
    const isGoal = faction.researchTarget === node.id;

    const wrap = div({ className: 'tt-sheet__inner' });
    wrap.appendChild(div({ className: 'tt-sheet__eyebrow', text: `${LANE_LABELS[lane]} lane, ${BRANCH_LABELS[node.branch]}${placed ? `, tier ${placed.tier + 1}` : ''}` }));
    const title = div({ className: 'tt-sheet__title' });
    title.appendChild(span({ text: node.name }));
    if (milestone) title.appendChild(span({ className: 'tt-node__badge', text: 'Milestone' }));
    wrap.appendChild(title);
    wrap.appendChild(div({ className: 'tt-sheet__chips', children: [
      span({ className: `tt-chip tt-chip--${status}`, text: STATUS_LABELS[status] }),
      span({ className: 'tt-chip', text: `${node.cost} RP` }),
      ...(isGoal ? [span({ className: 'tt-chip tt-chip--goal', text: 'Current goal' })] : []),
    ] }));

    // What it does
    const effects = describeEffects(node);
    const perks = getPerkLines(node.id);
    const does = this.section('What it does');
    if (effects.length === 0 && perks.length === 0) does.appendChild(div({ className: 'tt-sheet__muted', text: 'No direct stat change; it opens later technologies.' }));
    const list = el('ul', { className: 'tt-sheet__list' });
    for (const e of effects) list.appendChild(el('li', { text: e }));
    for (const p of perks) list.appendChild(el('li', { className: 'is-perk', text: p }));
    if (list.childElementCount) does.appendChild(list);
    wrap.appendChild(does);

    if (milestone) {
      const m = this.section(milestone.kind === 'lab' ? 'Training run' : 'Institutional milestone');
      m.appendChild(div({ className: 'tt-sheet__note', text: milestone.trainingRun
        ? describeTrainingRun(milestone.trainingRun)
        : 'One of your four strategic milestones. Completing all four is how a government secures the race.' }));
      wrap.appendChild(m);
    }

    // Prerequisites and unlocks
    const prereqs = node.prereqs.map((id) => byId.get(id)).filter((n): n is TechNode => Boolean(n));
    if (prereqs.length) {
      const sec = this.section('Requires');
      sec.appendChild(this.linkList(prereqs));
      wrap.appendChild(sec);
    }
    const dependents = TECH_TREE.filter((n) => n.prereqs.includes(node.id) && (this.showUnavailable || getTechStatus(faction, n) !== 'unavailable'));
    if (dependents.length) {
      const sec = this.section('Leads to');
      sec.appendChild(this.linkList(dependents));
      wrap.appendChild(sec);
    }

    // Route and estimate
    const route = this.section('Route');
    if (eta.owned) {
      route.appendChild(div({ className: 'tt-sheet__note', text: 'You already have this technology.' }));
    } else if (status === 'unavailable') {
      route.appendChild(div({ className: 'tt-sheet__note', text: 'Your faction type cannot research this.' }));
    } else {
      const stats = div({ className: 'tt-sheet__stats' });
      stats.append(
        this.stat('Techs to buy', String(eta.remainingTechs)),
        this.stat('Remaining cost', rp(eta.totalRemainingCost)),
        this.stat('Estimate', eta.etaQuarters === null ? 'Out of reach' : `about ${quarters(eta.etaQuarters)}`),
      );
      route.appendChild(stats);
      route.appendChild(div({ className: 'tt-sheet__muted', text: `Pool ${rp(eta.pool)}, earning about ${rp(eta.incomePerQuarter)} per quarter; at most one unlock per quarter.` }));
      const steps = el('ol', { className: 'tt-sheet__steps' });
      const stepsData = getPathSteps(faction, node.id);
      for (const s of stepsData) {
        const li = el('li');
        const b = el('button', { className: 'tt-link', text: `${s.name}`, attrs: { type: 'button' } });
        b.addEventListener('click', () => this.select(s.id, true));
        li.append(b, span({ className: 'tt-sheet__muted', text: ` ${s.cost} RP` }));
        steps.appendChild(li);
      }
      route.appendChild(steps);
    }
    wrap.appendChild(route);

    // Actions
    const actions = div({ className: 'tt-sheet__actions' });
    const canSet = !eta.owned && status !== 'unavailable' && !isGoal;
    const goalBtn = el('button', { className: 'tt-btn tt-btn--primary tt-goal-btn', attrs: { type: 'button' }, text: isGoal ? 'Current research goal' : eta.owned ? 'Already researched' : 'Set as research goal' });
    goalBtn.disabled = !canSet;
    goalBtn.addEventListener('click', () => this.setGoal(node.id));
    actions.appendChild(goalBtn);
    const find = el('button', { className: 'tt-btn', text: 'Show on graph', attrs: { type: 'button' } });
    find.addEventListener('click', () => this.select(node.id, true));
    actions.appendChild(find);
    wrap.appendChild(actions);
    wrap.appendChild(div({ className: 'tt-sheet__hint', text: 'Enter sets the goal. Arrow keys move between connected technologies.' }));

    sheet.replaceChildren(wrap);
    sheet.scrollTop = 0;
  }

  private setGoal(id: string): void {
    this.callbacks.onSetGoal(id);
    // The app re-renders (which calls update()); also refresh immediately in case it does not.
    this.applyNodeClasses();
    this.renderChrome();
    this.renderSheet();
  }

  private emptySheet(): HTMLElement {
    const wrap = div({ className: 'tt-sheet__inner tt-sheet__inner--empty' });
    wrap.appendChild(div({ className: 'tt-sheet__title', text: 'Pick a technology' }));
    wrap.appendChild(div({ className: 'tt-sheet__note', text: 'Select a node to see what it does, the full route to it, what it costs and roughly how many quarters it will take.' }));
    const keys = el('ul', { className: 'tt-sheet__list' });
    for (const text of ['Drag to pan, scroll or pinch to zoom', 'Arrow keys move between connected technologies', 'Enter sets the selected technology as your goal', 'Esc closes this screen']) keys.appendChild(el('li', { text }));
    wrap.appendChild(keys);
    return wrap;
  }

  private section(label: string): HTMLElement {
    const sec = div({ className: 'tt-sheet__section' });
    sec.appendChild(div({ className: 'tt-sheet__label', text: label }));
    return sec;
  }

  private stat(label: string, value: string): HTMLElement {
    return div({ className: 'tt-stat', children: [span({ className: 'tt-stat__value', text: value }), span({ className: 'tt-stat__label', text: label })] });
  }

  private linkList(nodes: TechNode[]): HTMLElement {
    const faction = this.faction!;
    const ul = el('ul', { className: 'tt-sheet__links' });
    for (const n of nodes) {
      const status = getTechStatus(faction, n);
      const li = el('li', { className: `is-${status}` });
      const b = el('button', { className: 'tt-link', text: n.name, attrs: { type: 'button' } });
      b.addEventListener('click', () => this.select(n.id, true));
      li.append(span({ className: `tt-dot tt-dot--${status}` }), b, span({ className: 'tt-sheet__muted', text: STATUS_LABELS[status] }));
      ul.appendChild(li);
    }
    return ul;
  }

  /* -------------------------------------------------------------- */
  /* Keys                                                            */
  /* -------------------------------------------------------------- */

  private bindKeys(): void {
    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.isOpen()) return;
      const target = e.target as HTMLElement | null;
      const typing = target?.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox';
      const key = e.key;

      if (key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (typing && this.query) {
          this.query = '';
          if (this.els.search) this.els.search.value = '';
          this.updateMatches(false);
        } else {
          this.callbacks.onClose();
        }
        return;
      }
      if (typing) {
        if (key === 'Enter') {
          e.preventDefault();
          this.stepMatch(e.shiftKey ? -1 : 1);
        } else if (key === 'ArrowDown' || key === 'ArrowUp') {
          e.preventDefault();
          this.stepMatch(key === 'ArrowDown' ? 1 : -1);
        }
        e.stopPropagation();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Let T through so the global shortcut still toggles the screen closed.
      if (key.toLowerCase() === 't') return;

      const arrows: Record<string, 'left' | 'right' | 'up' | 'down'> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
      if (arrows[key]) {
        e.preventDefault();
        this.moveSelection(arrows[key]);
      } else if (key === 'Enter' && target?.tagName !== 'BUTTON') {
        e.preventDefault();
        if (this.selectedId) {
          const node = byId.get(this.selectedId);
          if (node && this.faction && getTechStatus(this.faction, node) !== 'owned' && getTechStatus(this.faction, node) !== 'unavailable') this.setGoal(node.id);
        }
      } else if (key === '+' || key === '=') {
        this.viewport?.zoomBy(1.25);
      } else if (key === '-') {
        this.viewport?.zoomBy(0.8);
      } else if (key === '0') {
        this.viewport?.fit();
      } else if (key === '/' ) {
        e.preventDefault();
        this.els.search?.focus();
      } else if (key === 'Enter' || key === ' ') {
        // A focused button handles its own activation; keep the app's advance-turn shortcut out of it.
        if (key === ' ' && target?.tagName !== 'BUTTON' && target?.getAttribute('role') !== 'button') e.preventDefault();
      }
      // The tree is modal: nothing else (advance turn, save, theme...) may react to keys while it is open.
      e.stopPropagation();
    };
    document.addEventListener('keydown', this.keyHandler, true);
  }

  private unbindKeys(): void {
    if (this.keyHandler) document.removeEventListener('keydown', this.keyHandler, true);
    this.keyHandler = null;
    if (this.resizeHandler) window.removeEventListener('resize', this.resizeHandler);
    this.resizeHandler = null;
  }
}

/** Steps to buy for a target in dependency order, with names and costs. */
const getPathSteps = (faction: FactionState, techId: string): Array<{ id: string; name: string; cost: number }> => {
  const seen = new Set<string>();
  const out: Array<{ id: string; name: string; cost: number }> = [];
  const visit = (id: string): void => {
    if (seen.has(id) || faction.unlockedTechs.has(id)) return;
    seen.add(id);
    const n = byId.get(id);
    if (!n) return;
    n.prereqs.forEach(visit);
    out.push({ id: n.id, name: n.name, cost: n.cost });
  };
  visit(techId);
  return out;
};
