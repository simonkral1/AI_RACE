/**
 * Tutorial engine types. The engine is DOM-free: everything it needs from the page comes through
 * `TutorialEnv`, so steps and the engine can be unit-tested without a browser.
 */

/** Parsed `window.render_game_to_text()`; only the fields steps read are typed, the rest stays loose. */
export interface TourState {
  mode?: string;
  turn?: number;
  playerFactionId?: string;
  focusFactionId?: string;
  gameOver?: boolean;
  lockedDirectives?: string[];
  directiveInterpretation?: { note?: string; source?: string; pending?: boolean };
  campaign?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Things "Do this for me" and step hooks can do to the game. Implemented against the real page in game.ts. */
export interface GameActions {
  inspectRival(): void;
  openResearch(): void;
  closeResearch(): void;
  setResearchGoal(): void;
  /** True once the player has a research project under way on either track. */
  hasResearchProject(): boolean;
  prefillDirective(text: string): void;
  prepareDirective(fallbackText: string): void;
  advanceQuarter(): void;
  /** Clears the tour's example order if it is locked in but never got prepared. True when it did. */
  discardUnpreparedExample(text: string): boolean;
}

export interface TutorialEnv {
  /** First visible element matching the selector, or null. */
  query(selector: string): Element | null;
  /** Current game state, or null when the page cannot report it. */
  readState(): TourState | null;
  game: GameActions;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  now(): number;
}

export interface StepContext {
  state(): TourState | null;
  /** True when a visible element matches. */
  has(selector: string): boolean;
  /** The first element the player clicked since this step began that matches the selector. */
  clicked(selector: string): Element | null;
  /** Scratch space, reset whenever a step is entered. */
  data: Record<string, unknown>;
  game: GameActions;
}

export type Dock = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export type Resolvable<T> = T | ((ctx: StepContext) => T);

export interface TutorialTask {
  /** What the player should do, shown under the text. */
  hint: Resolvable<string>;
  /** Called on entering the step to remember a starting point in `ctx.data`. */
  begin?(ctx: StepContext): void;
  /** True when the player has done the thing. */
  done(ctx: StepContext): boolean;
  /** "Do this for me": performs the next missing part of the task. */
  assist?: { label?: string; run(ctx: StepContext): void };
}

export interface TutorialStep {
  id: string;
  title: Resolvable<string>;
  /** Paragraphs of plain text; two or three short sentences in all. */
  body: Resolvable<string[]>;
  /**
   * CSS selectors for the element to spotlight, in priority order. The step is skipped when none is
   * visible at the moment the player navigates to it. Omit for a centred card with no anchor.
   */
  anchors?: Resolvable<string[]>;
  /**
   * Selectors of elements drawn over the anchor (a floating rail over a full-width map). Where one
   * covers a whole edge of the anchor, the spotlight stops at it.
   */
  occluders?: string[];
  /** Where the card should sit when the anchor is a whole screen the player needs to use. */
  dock?: Resolvable<Dock | null>;
  /** Extra availability condition. */
  when?(ctx: StepContext): boolean;
  task?: TutorialTask;
  enter?(ctx: StepContext): void;
  exit?(ctx: StepContext): void;
  nextLabel?: string;
}

export type TutorialStatus = 'idle' | 'running' | 'finished' | 'skipped' | 'stopped';

export interface TutorialViewModel {
  status: TutorialStatus;
  stepId: string;
  title: string;
  body: string[];
  hint: string | null;
  /** Position among the steps that are available now (1-based). */
  position: number;
  total: number;
  task: 'none' | 'pending' | 'done';
  hasAssist: boolean;
  assistLabel: string;
  canBack: boolean;
  isLast: boolean;
  nextLabel: string;
  anchorSelector: string | null;
  dock: Dock | null;
}
