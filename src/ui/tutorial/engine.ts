import { writeTutorialRecord } from './storage.js';
import type {
  Resolvable,
  StepContext,
  TutorialEnv,
  TutorialStatus,
  TutorialStep,
  TutorialViewModel,
} from './types.js';

export interface TutorialEngineOptions {
  /** How long a finished task stays on screen before the tour moves on by itself. 0 disables. */
  autoAdvanceMs?: number;
  /** Called once when the tour ends for any reason. */
  onEnd?: (reason: Exclude<TutorialStatus, 'idle' | 'running'>) => void;
}

const resolve = <T>(value: Resolvable<T>, ctx: StepContext): T =>
  typeof value === 'function' ? (value as (c: StepContext) => T)(ctx) : value;

/**
 * Walks an ordered list of steps. A step is available when its `when` allows it and, if it names
 * anchors, one of them is visible. Unavailable steps are skipped silently in both directions.
 * Task steps complete when their predicate turns true while the step is showing.
 */
export class TutorialEngine {
  status: TutorialStatus = 'idle';
  private index = -1;
  private taskDone = false;
  private doneAt: number | null = null;
  private clicks: Element[] = [];
  private data: Record<string, unknown> = {};
  private listeners = new Set<() => void>();
  private cachedState: { at: number; value: ReturnType<TutorialEnv['readState']> } | null = null;
  private readonly ctx: StepContext;

  constructor(
    private readonly steps: readonly TutorialStep[],
    private readonly env: TutorialEnv,
    private readonly options: TutorialEngineOptions = {},
  ) {
    const self = this;
    this.ctx = {
      state: () => self.readStateCached(),
      has: (selector) => self.env.query(selector) !== null,
      clicked: (selector) => self.clicks.find((el) => el.closest(selector)) ?? null,
      get data() {
        return self.data;
      },
      game: env.game,
    };
  }

  private readStateCached() {
    const now = this.env.now();
    if (!this.cachedState || this.cachedState.at !== now) {
      this.cachedState = { at: now, value: this.env.readState() };
    }
    return this.cachedState.value;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  get currentStep(): TutorialStep | null {
    return this.status === 'running' ? (this.steps[this.index] ?? null) : null;
  }

  /** The selector currently spotlighted and its element, or null for a centred card. */
  resolveAnchor(step: TutorialStep | null = this.currentStep): { selector: string; element: Element } | null {
    if (!step?.anchors) return null;
    for (const selector of resolve(step.anchors, this.ctx)) {
      const element = this.env.query(selector);
      if (element) return { selector, element };
    }
    return null;
  }

  /** Elements that float over the current anchor and should be cut out of its spotlight. */
  resolveOccluders(): Element[] {
    const found: Element[] = [];
    for (const selector of this.currentStep?.occluders ?? []) {
      const el = this.env.query(selector);
      if (el) found.push(el);
    }
    return found;
  }

  private isAvailable(step: TutorialStep): boolean {
    if (step.when && !step.when(this.ctx)) return false;
    if (step.anchors && !this.resolveAnchor(step)) return false;
    return true;
  }

  private availableIndices(): number[] {
    const out: number[] = [];
    this.steps.forEach((step, i) => {
      if (i === this.index || this.isAvailable(step)) out.push(i);
    });
    return out;
  }

  /** Starts at the first available step. Returns false, and ends quietly, when there is none. */
  start(): boolean {
    if (this.status === 'running') return true;
    this.status = 'running';
    this.index = -1;
    const first = this.steps.findIndex((step) => this.isAvailable(step));
    if (first === -1) {
      this.status = 'stopped';
      this.notify();
      return false;
    }
    this.enterStep(first, 'forward');
    return true;
  }

  private enterStep(index: number, direction: 'forward' | 'back'): void {
    const leaving = this.steps[this.index];
    if (leaving && this.index !== index) leaving.exit?.(this.ctx);
    this.index = index;
    this.data = {};
    this.clicks = [];
    this.doneAt = null;
    this.cachedState = null;
    const step = this.steps[index];
    step.enter?.(this.ctx);
    if (step.task) {
      step.task.begin?.(this.ctx);
      // Coming back to a finished task, or arriving with the task already true, never auto-advances.
      this.taskDone = direction === 'back' || step.task.done(this.ctx);
    } else {
      this.taskDone = true;
    }
    this.notify();
  }

  next(): void {
    if (this.status !== 'running') return;
    const next = this.availableIndices().find((i) => i > this.index);
    if (next === undefined) this.end('finished');
    else this.enterStep(next, 'forward');
  }

  back(): void {
    if (this.status !== 'running') return;
    const earlier = this.availableIndices().filter((i) => i < this.index);
    if (earlier.length) this.enterStep(earlier[earlier.length - 1], 'back');
  }

  skip(): void {
    if (this.status === 'running') this.end('skipped');
  }

  /** Ends the tour without recording anything, for example when the game is reset underneath it. */
  stop(): void {
    if (this.status !== 'running') return;
    this.steps[this.index]?.exit?.(this.ctx);
    this.status = 'stopped';
    this.notify();
  }

  private end(reason: 'finished' | 'skipped'): void {
    this.steps[this.index]?.exit?.(this.ctx);
    this.status = reason;
    writeTutorialRecord(this.env.storage, reason === 'finished' ? 'completed' : 'skipped');
    this.notify();
    this.options.onEnd?.(reason);
  }

  recordClick(target: EventTarget | null): void {
    if (this.status === 'running' && typeof (target as Element | null)?.closest === 'function') this.clicks.push(target as Element);
  }

  /** Evaluates the current task. Call on a timer; it is cheap. */
  tick(): void {
    const step = this.currentStep;
    if (!step) return;
    this.cachedState = null;
    if (step.task && !this.taskDone && step.task.done(this.ctx)) {
      this.taskDone = true;
      this.doneAt = this.env.now();
      this.notify();
      return;
    }
    const wait = this.options.autoAdvanceMs ?? 0;
    if (wait > 0 && this.doneAt !== null && this.env.now() - this.doneAt >= wait) {
      this.doneAt = null;
      this.next();
    }
  }

  runAssist(): void {
    const step = this.currentStep;
    step?.task?.assist?.run(this.ctx);
    this.tick();
  }

  view(): TutorialViewModel | null {
    const step = this.currentStep;
    if (!step) return null;
    this.cachedState = null;
    const available = this.availableIndices();
    const task = step.task ? (this.taskDone ? 'done' : 'pending') : 'none';
    const isLast = !available.some((i) => i > this.index);
    const anchor = this.resolveAnchor(step);
    const nextLabel = task === 'pending' ? 'Skip step' : (step.nextLabel ?? (isLast ? 'Finish' : 'Next'));
    return {
      status: this.status,
      stepId: step.id,
      title: resolve(step.title, this.ctx),
      body: resolve(step.body, this.ctx),
      hint: step.task && task !== 'none' ? resolve(step.task.hint, this.ctx) : null,
      position: available.filter((i) => i <= this.index).length,
      total: available.length,
      task,
      hasAssist: Boolean(step.task?.assist) && task === 'pending',
      assistLabel: step.task?.assist?.label ?? 'Do this for me',
      canBack: available.some((i) => i < this.index),
      isLast,
      nextLabel,
      anchorSelector: anchor?.selector ?? null,
      dock: step.dock ? resolve(step.dock, this.ctx) : null,
    };
  }
}
