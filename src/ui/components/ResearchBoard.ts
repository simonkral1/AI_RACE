/**
 * ResearchBoard: the full-screen research overlay (package R1b). Replaces the old tech-tree graph.
 *
 * One screen: the road (milestones as stations with the forks between them), the bet lines, the strategic
 * projects and a status strip. Selecting an option opens a plain confirmation; confirming calls the engine
 * adapter. The root keeps the class `techtree` so unrelated tests that look for the old overlay still work.
 */

import '../styles/research.css';
import type { FactionState, GameState } from '../../core/types.js';
import { icon } from '../icons.js';
import { factionName, factionSigil } from '../factionIdentity.js';
import { div, el, span } from './base.js';
import { moveFocus, pushKeyLayer } from '../research/keys.js';
import { cancelWithConfirm, chooseWithConfirm, modelFor, type FlowContext } from '../research/controller.js';
import { optionCard, progressBar } from '../research/parts.js';
import { quartersText, TRACKS, type BoardModel, type ForkView, type LineView, type OptionView, type ProjectCardView, type RoadItem, type StationView } from '../research/viewModel.js';

export interface ResearchBoardCallbacks {
  onClose: () => void;
  getState: () => GameState;
  /** Called after a choice or cancel was accepted, to save and redraw the game. */
  onChanged: () => void;
}

/** Options accepted for compatibility with the old modal; the board ignores them. */
export interface ResearchBoardOpenOptions {
  [key: string]: unknown;
}

const ROMAN = ['I', 'II', 'III'];

let rivalsOn = false;

export class ResearchBoard {
  private root: HTMLElement | null = null;
  private faction: FactionState | null = null;
  private content: HTMLElement | null = null;
  private layer: HTMLElement | null = null;
  private signature = '';
  private closing = false;
  private popKeys: (() => void) | null = null;
  private returnFocus: HTMLElement | null = null;
  private notice: HTMLElement | null = null;
  private rivalsBtn: HTMLButtonElement | null = null;

  constructor(private readonly callbacks: ResearchBoardCallbacks) {}

  isOpen(): boolean {
    return this.root !== null && !this.closing;
  }

  open(faction: FactionState, _options: ResearchBoardOpenOptions = {}): void {
    if (this.root) this.destroy();
    this.faction = faction;
    this.closing = false;
    this.signature = '';
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.root = this.build();
    document.body.appendChild(this.root);
    this.popKeys = pushKeyLayer({
      onKey: (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          this.callbacks.onClose();
        } else if (event.key.startsWith('Arrow')) {
          const items = Array.from(this.root?.querySelectorAll<HTMLElement>('[data-bet-id]') ?? []);
          if (!moveFocus(event, items)) return;
        }
      },
    });
    this.render();
    requestAnimationFrame(() => {
      this.root?.classList.add('is-visible');
      const first = this.root?.querySelector<HTMLElement>('.rb-opt.is-choosable') ?? this.root?.querySelector<HTMLElement>('[data-bet-id]');
      (first ?? this.root)?.focus({ preventScroll: true });
    });
  }

  /** Called from the app's render loop. Redraws only when something the board shows has changed. */
  update(faction: FactionState, _options?: ResearchBoardOpenOptions): void {
    if (!this.root || this.closing) return;
    this.faction = faction;
    this.render();
  }

  close(): void {
    if (!this.root || this.closing) return;
    this.closing = true;
    const root = this.root;
    root.classList.remove('is-visible');
    this.popKeys?.();
    this.popKeys = null;
    window.setTimeout(() => {
      if (this.root === root) this.destroy();
    }, 160);
    this.returnFocus?.focus?.({ preventScroll: true });
  }

  private destroy(): void {
    this.popKeys?.();
    this.popKeys = null;
    this.root?.remove();
    this.root = null;
    this.content = null;
    this.layer = null;
    this.closing = false;
  }

  /* -------------------------------------------------------------- */

  private flow(): FlowContext {
    return {
      host: this.layer ?? document.body,
      state: () => this.callbacks.getState(),
      factionId: () => this.faction!.id,
      onChanged: () => {
        this.signature = '';
        this.callbacks.onChanged();
        this.render();
      },
      onError: (message) => this.say(message),
    };
  }

  private say(message: string): void {
    if (!this.notice) return;
    this.notice.textContent = message;
    this.notice.classList.toggle('is-visible', message.length > 0);
  }

  private build(): HTMLElement {
    const root = div({ className: 'techtree rb', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Research board', tabindex: '-1' } });

    const head = el('header', { className: 'rb-head' });
    const title = div({ className: 'rb-head__title' });
    title.append(
      el('h2', { className: 'rb-head__label', text: 'Research' }),
      span({ className: 'rb-head__sub', text: 'A few big bets. Each one is a commitment you can read before you make it.' }),
    );
    this.notice = div({ className: 'rb-notice', attrs: { role: 'status', 'aria-live': 'polite' } });
    const rivals = el('button', { className: 'rb-btn rb-rivals-btn', attrs: { type: 'button', 'aria-pressed': String(rivalsOn) }, dataset: { action: 'rivals' } });
    rivals.innerHTML = `${icon('users')}<span>Rivals</span>`;
    rivals.addEventListener('click', () => {
      rivalsOn = !rivalsOn;
      this.render();
    });
    this.rivalsBtn = rivals;
    const close = el('button', { className: 'rb-close', attrs: { type: 'button', 'aria-label': 'Close research board', title: 'Close (Esc)' }, html: icon('x') });
    close.addEventListener('click', () => this.callbacks.onClose());
    head.append(title, this.notice, rivals, close);

    this.content = div({ className: 'rb-content' });
    this.layer = div({ className: 'rb-layer' });
    root.append(head, this.content, this.layer);
    return root;
  }

  private render(): void {
    if (!this.content || !this.faction) return;
    const state = this.callbacks.getState();
    const model = modelFor(state, this.faction.id);
    const signature = JSON.stringify([model, rivalsOn]);
    if (signature === this.signature) return;
    this.signature = signature;

    const focusId = (document.activeElement as HTMLElement | null)?.dataset?.betId ?? null;
    this.rivalsBtn?.setAttribute('aria-pressed', String(rivalsOn));
    this.root?.classList.toggle('rb--rivals', rivalsOn);
    this.root?.classList.toggle('rb--gov', model.factionType === 'government');

    this.content.replaceChildren(
      this.renderStatus(model),
      this.renderRoad(model),
      this.renderLower(model),
    );
    if (focusId) this.content.querySelector<HTMLElement>(`[data-bet-id="${focusId}"]`)?.focus({ preventScroll: true });
  }

  /* -------------------------------------------------------------- status strip */

  private renderStatus(model: BoardModel): HTMLElement {
    const strip = div({ className: 'rb-status' });
    for (const track of TRACKS) {
      const t = model.tracks[track];
      const box = div({ className: 'rb-track', dataset: { track } });
      const top = div({ className: 'rb-track__top' });
      top.append(
        span({ className: 'rb-track__label', text: t.label }),
        span({ className: 'rb-track__pool', text: `${Math.round(t.pool)} RP in pool, +${Math.round(t.income)} per quarter` }),
      );
      box.append(top);
      if (t.project) {
        const row = div({ className: 'rb-track__project' });
        row.append(span({ className: 'rb-track__name', text: t.project.option.name }));
        row.append(progressBar(t.project.progress, t.project.cost));
        row.append(span({ className: 'rb-track__eta', text: quartersText(t.project.eta) }));
        if (t.project.cancellable) {
          const cancel = el('button', { className: 'rb-link', text: 'Cancel', attrs: { type: 'button' }, dataset: { action: 'cancel', track } });
          cancel.addEventListener('click', () => void cancelWithConfirm(this.flow(), track));
          row.append(cancel);
        }
        box.append(row);
      } else {
        const row = div({ className: 'rb-track__project' });
        row.append(span({ className: t.decisionNeeded ? 'rb-badge' : 'rb-track__idle', text: t.decisionNeeded ? 'Decision needed' : 'Nothing to start yet' }));
        if (t.decisionNeeded) row.append(span({ className: 'rb-track__idle', text: 'Pick an available option below.' }));
        box.append(row);
      }
      strip.append(box);
    }
    const approach = div({ className: 'rb-approach' });
    approach.append(span({ className: 'rb-approach__label', text: 'Your approach so far' }), span({ className: 'rb-approach__text', text: model.approach }));
    strip.append(approach);
    return strip;
  }

  /* -------------------------------------------------------------- road */

  private activate = (option: OptionView): void => {
    if (option.canChoose) void chooseWithConfirm(this.flow(), option);
    else if (option.state === 'available' && option.busyWith) this.say(`Your ${option.track === 'safety' ? 'safety' : 'capability'} track is busy with ${option.busyWith}. Cancel it or wait for it to finish.`);
    else if (option.state === 'locked') this.say(`${option.name}: ${option.lockedReason ?? 'not available yet'}.`);
    else if (option.state === 'closed') this.say(`${option.name} is closed for this campaign: you took ${option.closedBy}.`);
    else this.say('');
  };

  private renderRoad(model: BoardModel): HTMLElement {
    const road = el('section', { className: 'rb-road', attrs: { 'aria-label': 'Capability road' } });
    const stations = model.road.filter((i): i is Extract<RoadItem, { type: 'station' }> => i.type === 'station').map((i) => i.station);
    const segs = Math.max(1, stations.length - 1);
    road.style.setProperty('--segs', String(segs));

    // Rail: the milestones as stations, sitting on the boundaries between segments.
    const rail = div({ className: 'rb-rail' });
    stations.forEach((s, i) => {
      const node = this.renderStation(s);
      node.style.gridRow = '1';
      if (i === 0) node.style.gridColumn = '1';
      else if (i === stations.length - 1) node.style.gridColumn = String(segs);
      else node.style.gridColumn = `${i} / span 2`;
      node.classList.add(i === 0 ? 'is-first' : i === stations.length - 1 ? 'is-last' : 'is-mid');
      rail.append(node);
    });
    road.append(rail);

    // Segments: the fork after each milestone, or the next milestone's description when there is no fork.
    const segments = div({ className: 'rb-segments' });
    let stationIndex = -1;
    const forksAfter = new Map<number, ForkView>();
    for (const item of model.road) {
      if (item.type === 'station') stationIndex = item.station.index;
      else forksAfter.set(stationIndex, item.fork);
    }
    for (let i = 0; i < segs; i += 1) {
      const fork = forksAfter.get(i);
      segments.append(fork ? this.renderFork(fork) : this.renderGap(stations[i + 1]));
    }
    road.append(segments);
    return road;
  }

  /** A stretch of the road with no fork: say what the next milestone gives. */
  private renderGap(next: StationView | undefined): HTMLElement {
    const gap = div({ className: 'rb-gap' });
    if (!next) return gap;
    const head = div({ className: 'rb-fork__head' });
    head.append(el('h3', { className: 'rb-fork__q', text: 'No fork on this stretch' }), span({ className: 'rb-fork__note', text: `Next milestone: ${next.option.name}` }));
    const body = div({ className: 'rb-gap__body' });
    body.append(span({ className: 'rb-opt__label', text: 'You get' }), span({ className: 'rb-opt__text', text: next.option.summary }));
    gap.append(head, body);
    return gap;
  }

  private renderStation(s: StationView): HTMLElement {
    const o = s.option;
    const station = el('button', {
      className: `rb-station rb-opt rb-opt--${o.state}${o.canChoose ? ' is-choosable' : ''}`,
      dataset: { betId: o.id, state: o.state, kind: 'milestone' },
      attrs: { type: 'button', title: `${o.summary}${o.lockedReason ? ` (${o.lockedReason})` : ''}`, 'aria-label': `${s.label}: ${o.name}. ${o.summary}` },
    });
    const top = span({ className: 'rb-station__top' });
    top.append(span({ className: 'rb-station__label', text: s.label }));
    const state = span({ className: 'rb-station__state' });
    if (o.state === 'owned') state.innerHTML = `${icon('check')}Reached`;
    else if (o.state === 'building') state.textContent = 'In progress';
    else if (o.state === 'available') state.textContent = o.busyWith ? 'Track busy' : `${o.cost} RP`;
    else state.innerHTML = `${icon('lock')}${o.cost} RP`;
    top.append(state);
    station.append(top, span({ className: 'rb-station__name', text: o.name }));
    // Training run (R4): what the run is doing, or exactly what it waits for.
    if (o.runText) station.append(span({ className: 'rb-station__run', text: o.runText, attrs: { 'data-run': 'true' } }));
    station.addEventListener('click', () => this.activate(o));
    return station;
  }

  private renderFork(f: ForkView): HTMLElement {
    const fork = div({ className: `rb-fork rb-fork--${f.status}`, dataset: { fork: f.id, status: f.status } });
    const head = div({ className: 'rb-fork__head' });
    head.append(el('h3', { className: 'rb-fork__q', text: f.question }));
    let note: string;
    if (f.status === 'chosen') note = `You chose ${f.chosenName}. The others are closed.`;
    else if (f.status === 'open') note = 'Choose one. The other two close for this campaign.';
    else note = f.options[0]?.lockedReason ?? 'Locked';
    head.append(span({ className: 'rb-fork__note', text: note }));
    fork.append(head);

    const opts = div({ className: 'rb-fork__opts' });
    for (const o of f.options) opts.append(optionCard(o, { variant: 'board', rivals: rivalsOn, reason: false, onActivate: this.activate }));
    fork.append(opts);

    if (rivalsOn) {
      const row = div({ className: 'rb-fork__rivals' });
      row.append(span({ className: 'rb-fork__rivals-label', text: 'Rivals' }));
      if (f.rivals.length === 0) row.append(span({ className: 'rb-rival rb-rival--unknown', text: 'No rival is in this position' }));
      for (const r of f.rivals) {
        const chip = span({ className: `rb-rival${r.optionName ? '' : ' rb-rival--unknown'}`, html: factionSigil(r.factionId, 14, { tint: true }) });
        chip.append(document.createTextNode(`${factionName(r.factionId)}: ${r.optionName ?? 'unknown'}`));
        row.append(chip);
      }
      fork.append(row);
    }
    return fork;
  }

  /* -------------------------------------------------------------- lines and projects */

  private renderLower(model: BoardModel): HTMLElement {
    const lower = div({ className: `rb-lower${model.projects.length ? '' : ' rb-lower--solo'}` });
    if (model.lines.length) lower.append(this.renderLines(model));
    if (model.projects.length) lower.append(this.renderProjects(model));
    return lower;
  }

  private renderLines(model: BoardModel): HTMLElement {
    const sec = el('section', { className: 'rb-sec rb-lines', attrs: { 'aria-label': model.factionType === 'government' ? 'Policy bets' : 'Assurance bets' } });
    const head = div({ className: 'rb-sec__head' });
    head.append(
      el('h3', { className: 'rb-sec__title', text: model.factionType === 'government' ? 'Policy bets' : 'Assurance bets' }),
      span({ className: 'rb-sec__sub', text: this.sectionNote(model.lines.map((l) => l.next), 'Three levels each, bought in order.') }),
    );
    sec.append(head);
    const list = div({ className: 'rb-lines__list' });
    for (const l of model.lines) list.append(this.renderLine(l));
    sec.append(list);
    return sec;
  }

  private renderLine(l: LineView): HTMLElement {
    const next = l.next;
    if (!next) {
      const done = div({ className: 'rb-line rb-line--done', dataset: { line: l.id } });
      const top = div({ className: 'rb-line__top' });
      top.append(span({ className: 'rb-line__name', text: l.name }), this.pips(l.levels));
      done.append(top, span({ className: 'rb-line__done', html: `${icon('check')}All levels done` }));
      return done;
    }
    const card = el('button', {
      className: `rb-line rb-opt rb-opt--${next.state}${next.canChoose ? ' is-choosable' : ''}`,
      dataset: { betId: next.id, state: next.state, kind: next.kind, line: l.id },
      attrs: { type: 'button', 'aria-disabled': String(!next.canChoose && !next.taken) },
    });
    const top = span({ className: 'rb-opt__head' });
    const right = span({ className: 'rb-line__right' });
    right.append(this.pips(l.levels));
    if (next.state === 'building') right.append(span({ className: 'rb-opt__meta', text: 'Building' }));
    else right.append(span({ className: 'rb-opt__meta', text: next.busyWith || next.state !== 'available' ? `${next.cost} RP` : `${next.cost} RP, ${quartersText(next.eta)}` }));
    top.append(span({ className: 'rb-line__name', text: l.name }), right);
    card.append(top, span({ className: 'rb-line__blurb', text: l.blurb }));
    const get = span({ className: 'rb-opt__row' });
    get.append(span({ className: 'rb-opt__label', text: `${next.levelLabel ?? 'Next'} gives` }), span({ className: 'rb-opt__text', text: next.summary }));
    card.append(get);
    if (next.busyWith) card.append(span({ className: 'rb-opt__foot', text: `Busy with ${next.busyWith}` }));
    card.addEventListener('click', () => this.activate(next));
    return card;
  }

  /** One shared reason when everything in a section is locked for the same reason, otherwise the default note. */
  private sectionNote(nexts: (OptionView | null)[], fallback: string): string {
    const open = nexts.filter((n): n is OptionView => n !== null);
    const reasons = new Set(open.map((n) => n.lockedReason));
    if (open.length && reasons.size === 1 && open[0].lockedReason) return `${open[0].lockedReason}.`;
    return fallback;
  }

  private pips(levels: OptionView[]): HTMLElement {
    const pips = span({ className: 'rb-pips', attrs: { role: 'img', 'aria-label': `${levels.filter((o) => o.state === 'owned').length} of ${levels.length} levels done` } });
    levels.forEach((o, i) => {
      pips.append(span({ className: `rb-pip rb-pip--${o.state}`, text: ROMAN[i] ?? String(i + 1), attrs: { title: `${o.name}, ${o.cost} RP` } }));
    });
    return pips;
  }

  private renderProjects(model: BoardModel): HTMLElement {
    const sec = el('section', { className: 'rb-sec rb-projects', attrs: { 'aria-label': 'Strategic projects' } });
    const head = div({ className: 'rb-sec__head' });
    head.append(
      el('h3', { className: 'rb-sec__title', text: 'Strategic projects' }),
      span({ className: 'rb-sec__sub', text: this.sectionNote(model.projects.map((p) => p.next), 'One-off investments.') }),
    );
    sec.append(head);
    const grid = div({ className: 'rb-projects__grid' });
    for (const p of model.projects) grid.append(this.renderProject(p));
    sec.append(grid);
    return sec;
  }

  private renderProject(p: ProjectCardView): HTMLElement {
    const wrap = div({ className: `rb-proj${p.irreversible ? ' rb-proj--irreversible' : ''}`, dataset: { project: p.id } });
    if (p.next) {
      const card = optionCard(p.next, { variant: 'compact', rivals: rivalsOn, reason: false, onActivate: this.activate });
      if (p.irreversible) {
        card.querySelector('.rb-opt__name')?.after(span({ className: 'rb-flag', text: 'Irreversible' }));
      }
      if (p.levels.length > 1) card.querySelector('.rb-opt__name')?.after(this.pips(p.levels));
      wrap.append(card);
    } else {
      const done = div({ className: 'rb-proj__done', html: `${icon('check')}<span>${p.name}: done</span>` });
      wrap.append(done);
    }
    return wrap;
  }
}
