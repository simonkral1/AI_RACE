import '../styles/tutorial.css';
import type { TutorialEngine } from './engine.js';
import { cutOccluders, placeCard, type Rect } from './placement.js';
import type { TutorialViewModel } from './types.js';

const SPOT_PAD = 6;
const TICK_MS = 250;

/** While any of these is open the player is dealing with the game, so the tour steps aside. */
const BLOCKING = [
  '.event-modal-overlay.is-visible',
  '.action-review-overlay.is-visible',
  '#startOverlay:not(.is-hidden)',
  '#endgameOverlay:not(.is-hidden)',
].join(',');

const isTyping = (el: Element | null): boolean =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};

/**
 * Spotlight and card for a running TutorialEngine. The anchor is re-queried every frame, so the
 * spotlight follows scroll, resize and the rail's frequent re-renders without holding references.
 */
export class TutorialView {
  private root = h('div', 'tut');
  private spot = h('div', 'tut__spot');
  private card = h('section', 'tut__card');
  private counter = h('span', 'tut__count');
  private skipBtn = h('button', 'tut__skip', 'Skip tutorial');
  private bar = h('div', 'tut__bar');
  private barFill = h('div', 'tut__bar-fill');
  private live = h('div', 'tut__live');
  private title = h('h2', 'tut__title');
  private bodyEl = h('div', 'tut__body');
  private taskRow = h('div', 'tut__task');
  private taskMark = h('span', 'tut__task-mark');
  private taskText = h('span', 'tut__task-text');
  private assistBtn = h('button', 'tut__btn tut__btn--ghost', 'Do this for me');
  private backBtn = h('button', 'tut__btn tut__btn--ghost', 'Back');
  private nextBtn = h('button', 'tut__btn tut__btn--primary', 'Next');
  private confirm = h('div', 'tut__confirm');
  private confirmYes = h('button', 'tut__btn tut__btn--danger', 'Skip tutorial');
  private confirmNo = h('button', 'tut__btn tut__btn--ghost', 'Keep going');
  private actions = h('div', 'tut__actions');

  private rafId = 0;
  private timer = 0;
  private lastSignature = '';
  private lastStepId = '';
  private lastAnchor: Element | null = null;
  private lastRect = '';
  private lastDock: TutorialViewModel['dock'] = null;
  private confirming = false;
  private suspended = false;
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly engine: TutorialEngine, private readonly onGone: () => void) {
    this.build();
  }

  private build(): void {
    const { root, card } = this;
    root.setAttribute('data-tutorial-root', '');
    this.spot.setAttribute('aria-hidden', 'true');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Tutorial');
    card.setAttribute('aria-modal', 'false');
    card.tabIndex = -1;

    this.skipBtn.type = 'button';
    this.bar.setAttribute('aria-hidden', 'true');
    this.bar.append(this.barFill);
    const head = h('div', 'tut__head');
    head.append(this.counter, this.skipBtn);

    this.live.setAttribute('aria-live', 'polite');
    this.live.setAttribute('aria-atomic', 'true');
    this.live.append(this.title, this.bodyEl);

    this.taskRow.append(this.taskMark, this.taskText);
    const taskWrap = h('div', 'tut__task-wrap');
    taskWrap.append(this.taskRow, this.assistBtn);

    const acts: Array<[HTMLButtonElement, string]> = [
      [this.skipBtn, 'skip'],
      [this.assistBtn, 'assist'],
      [this.backBtn, 'back'],
      [this.nextBtn, 'next'],
      [this.confirmYes, 'confirm-skip'],
      [this.confirmNo, 'keep-going'],
    ];
    for (const [b, act] of acts) {
      b.type = 'button';
      b.dataset.act = act;
    }
    const spacer = h('span', 'tut__spacer');
    this.actions.append(this.backBtn, spacer, this.nextBtn);

    const ask = h('p', 'tut__confirm-text', 'Skip the tutorial? You can replay it from the gear menu.');
    const confirmActions = h('div', 'tut__actions');
    confirmActions.append(this.confirmNo, h('span', 'tut__spacer'), this.confirmYes);
    this.confirm.append(ask, confirmActions);
    this.confirm.hidden = true;

    card.append(head, this.bar, this.live, taskWrap, this.actions, this.confirm);
    root.append(this.spot, card);

    this.skipBtn.addEventListener('click', () => this.askToSkip());
    this.confirmYes.addEventListener('click', () => this.engine.skip());
    this.confirmNo.addEventListener('click', () => this.cancelSkip());
    this.backBtn.addEventListener('click', () => this.engine.back());
    this.nextBtn.addEventListener('click', () => this.engine.next());
    this.assistBtn.addEventListener('click', () => this.engine.runAssist());
  }

  mount(): void {
    document.body.appendChild(this.root);
    this.unsubscribe = this.engine.subscribe(() => this.sync());
    document.addEventListener('keydown', this.onKey, true);
    document.addEventListener('click', this.onDocClick, true);
    this.timer = window.setInterval(() => this.poll(), TICK_MS);
    this.sync();
    this.frame();
  }

  destroy(): void {
    this.unsubscribe?.();
    document.removeEventListener('keydown', this.onKey, true);
    document.removeEventListener('click', this.onDocClick, true);
    window.clearInterval(this.timer);
    cancelAnimationFrame(this.rafId);
    // Hand focus back to the page instead of leaving it on a removed node.
    if (this.root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    this.root.remove();
  }

  private onDocClick = (event: MouseEvent): void => {
    if (this.root.contains(event.target as Node)) return;
    this.engine.recordClick(event.target);
  };

  private onKey = (event: KeyboardEvent): void => {
    if (this.suspended || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const active = document.activeElement;
    // Keys only count while focus is in the card, so map arrows, T and Esc keep working in the game.
    if (!active || !this.card.contains(active) || isTyping(active)) return;
    const onButton = active instanceof HTMLButtonElement && active !== this.card;
    if (!['ArrowRight', 'ArrowLeft', 'Enter', 'Escape', ' '].includes(event.key)) return;
    // The game binds Enter, Esc and arrows globally (advance, camera). While the card has focus
    // these keys belong to the card, so keep them from reaching the game. Buttons still click.
    event.stopPropagation();
    if (this.confirming) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.cancelSkip();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        this.engine.next();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        this.engine.back();
        break;
      case 'Enter':
        if (!onButton) {
          event.preventDefault();
          this.engine.next();
        }
        break;
      case 'Escape':
        event.preventDefault();
        this.askToSkip();
        break;
      default:
    }
  };

  private askToSkip(): void {
    this.confirming = true;
    this.renderMode();
    this.confirmYes.focus();
  }

  private cancelSkip(): void {
    this.confirming = false;
    this.renderMode();
    this.nextBtn.focus();
  }

  private renderMode(): void {
    this.confirm.hidden = !this.confirming;
    this.actions.hidden = this.confirming;
  }

  private poll(): void {
    const state = (() => {
      try {
        const raw = (window as unknown as { render_game_to_text?: () => string }).render_game_to_text?.();
        return raw ? (JSON.parse(raw) as { mode?: string }) : null;
      } catch {
        return null;
      }
    })();
    // A reset or an ended game ends the tour quietly; the player has not finished or skipped it.
    if (state && (state.mode === 'setup' || state.mode === 'ended')) {
      this.engine.stop();
      return;
    }
    const blocked = document.querySelector(BLOCKING) !== null;
    if (blocked !== this.suspended) {
      this.suspended = blocked;
      this.root.classList.toggle('is-suspended', blocked);
      // Back from an event or review: put focus on the card again unless the player is typing.
      if (!blocked && (!document.activeElement || document.activeElement === document.body)) {
        this.card.focus({ preventScroll: true });
      }
    }
    this.engine.tick();
    this.sync();
  }

  /** Writes text and controls when the view model changes. */
  private sync(): void {
    const vm = this.engine.view();
    if (!vm) {
      this.onGone();
      return;
    }
    const signature = JSON.stringify(vm);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.render(vm);
    if (vm.stepId !== this.lastStepId) {
      this.lastStepId = vm.stepId;
      this.confirming = false;
      this.renderMode();
      this.lastAnchor = null;
      this.lastRect = '';
      // Move focus to the new card so screen readers announce it and the keyboard works at once.
      this.card.focus({ preventScroll: true });
    }
  }

  private render(vm: TutorialViewModel): void {
    this.counter.textContent = `Step ${vm.position} of ${vm.total}`;
    this.barFill.style.width = `${Math.round((vm.position / Math.max(1, vm.total)) * 100)}%`;
    this.title.textContent = vm.title;
    this.bodyEl.replaceChildren(...vm.body.map((text) => h('p', 'tut__p', text)));
    this.taskRow.hidden = vm.task === 'none';
    this.taskRow.classList.toggle('is-done', vm.task === 'done');
    this.taskMark.textContent = vm.task === 'done' ? '✓' : '';
    this.taskText.textContent = vm.task === 'done' ? 'Done.' : (vm.hint ?? '');
    this.assistBtn.hidden = !vm.hasAssist;
    this.assistBtn.textContent = vm.assistLabel;
    this.backBtn.disabled = !vm.canBack;
    this.nextBtn.textContent = vm.nextLabel;
    this.nextBtn.classList.toggle('tut__btn--primary', vm.task !== 'pending');
    this.nextBtn.classList.toggle('tut__btn--ghost', vm.task === 'pending');
    this.lastDock = vm.dock;
    this.lastRect = '';
    this.root.dataset.step = vm.stepId;
    this.root.dataset.task = vm.task;
  }

  /** Per-frame layout: spotlight on the live anchor, card beside it. */
  private frame = (): void => {
    this.rafId = requestAnimationFrame(this.frame);
    if (this.suspended || this.engine.status !== 'running') return;
    const anchor = this.engine.resolveAnchor();
    const element = anchor?.element ?? null;
    if (element && element !== this.lastAnchor) {
      this.lastAnchor = element;
      this.revealAnchor(element);
    }
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    let spot: Rect | null = null;
    if (element) {
      const br = element.getBoundingClientRect();
      const cut = cutOccluders(
        { x: br.left, y: br.top, w: br.width, h: br.height },
        this.engine.resolveOccluders().map((o) => {
          const orr = o.getBoundingClientRect();
          return { x: orr.left, y: orr.top, w: orr.width, h: orr.height };
        }),
      );
      const r = { left: cut.x, top: cut.y, right: cut.x + cut.w, bottom: cut.y + cut.h };
      const x = Math.max(0, r.left - SPOT_PAD);
      const y = Math.max(0, r.top - SPOT_PAD);
      const right = Math.min(vw, r.right + SPOT_PAD);
      const bottom = Math.min(vh, r.bottom + SPOT_PAD);
      if (right > x && bottom > y) spot = { x, y, w: right - x, h: bottom - y };
    }
    const cardRect = this.card.getBoundingClientRect();
    const cardSize = { w: Math.round(cardRect.width), h: Math.round(cardRect.height) };
    const placement = placeCard(spot, cardSize, { w: vw, h: vh }, { dock: this.lastDock });
    const key = [spot ? `${spot.x}|${spot.y}|${spot.w}|${spot.h}` : 'none', Math.round(placement.x), Math.round(placement.y), vw, vh, cardSize.h].join(',');
    if (key === this.lastRect) return;
    this.lastRect = key;
    this.root.classList.toggle('is-centered', !spot);
    this.spot.hidden = !spot;
    if (spot) {
      const s = this.spot.style;
      s.transform = `translate(${spot.x}px, ${spot.y}px)`;
      s.width = `${spot.w}px`;
      s.height = `${spot.h}px`;
    }
    this.card.style.transform = `translate(${Math.round(placement.x)}px, ${Math.round(placement.y)}px)`;
    this.card.dataset.side = placement.side;
  };

  private revealAnchor(element: Element): void {
    const r = element.getBoundingClientRect();
    const vh = window.innerHeight;
    if (r.height > vh * 0.8) return;
    if (r.top < 0 || r.bottom > vh) element.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
}
