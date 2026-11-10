import { describe, expect, it } from 'vitest';
import { TutorialEngine } from '../../src/ui/tutorial/engine.js';
import { cutOccluders, placeCard } from '../../src/ui/tutorial/placement.js';
import {
  TUTORIAL_STORAGE_KEY,
  readTutorialRecord,
  shouldAutoStartTutorial,
  writeTutorialRecord,
} from '../../src/ui/tutorial/storage.js';
import { EXAMPLE_ORDERS, TOUR_STEPS, exampleOrderFor, researchSignature } from '../../src/ui/tutorial/steps.js';
import { FACTION_ORDER } from '../../src/ui/factionIdentity.js';
import type { GameActions, StepContext, TourState, TutorialEnv, TutorialStep } from '../../src/ui/tutorial/types.js';

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
};

const noopGame = (): GameActions & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    inspectRival: () => void calls.push('inspectRival'),
    openResearch: () => void calls.push('openResearch'),
    closeResearch: () => void calls.push('closeResearch'),
    setResearchGoal: () => void calls.push('setResearchGoal'),
    hasResearchProject: () => false,
    prefillDirective: (t) => void calls.push(`prefill:${t}`),
    prepareDirective: () => void calls.push('prepare'),
    advanceQuarter: () => void calls.push('advance'),
    discardUnpreparedExample: () => false,
  };
};

const makeEnv = (present: Set<string>, state: { value: TourState | null }, storage = memoryStorage()) => {
  const clock = { t: 1000 };
  const game = noopGame();
  const env: TutorialEnv = {
    query: (selector) => (present.has(selector) ? ({ matches: () => true } as unknown as Element) : null),
    readState: () => state.value,
    game,
    storage,
    now: () => clock.t,
  };
  return { env, clock, game, storage };
};

const info = (id: string, extra: Partial<TutorialStep> = {}): TutorialStep => ({
  id,
  title: id,
  body: [`${id} body`],
  ...extra,
});

describe('TutorialEngine ordering and skipping', () => {
  it('walks steps in order and finishes on the last Next', () => {
    const { env, storage } = makeEnv(new Set(), { value: {} });
    const engine = new TutorialEngine([info('a'), info('b'), info('c')], env);
    expect(engine.start()).toBe(true);
    expect(engine.view()?.stepId).toBe('a');
    engine.next();
    expect(engine.view()?.stepId).toBe('b');
    expect(engine.view()?.position).toBe(2);
    expect(engine.view()?.total).toBe(3);
    engine.next();
    expect(engine.view()?.isLast).toBe(true);
    expect(engine.view()?.nextLabel).toBe('Finish');
    engine.next();
    expect(engine.status).toBe('finished');
    expect(readTutorialRecord(storage)).toBe('completed');
  });

  it('skips steps whose anchor is missing, silently, in both directions', () => {
    const present = new Set(['#a', '#c']);
    const { env } = makeEnv(present, { value: {} });
    const engine = new TutorialEngine(
      [info('a', { anchors: ['#a'] }), info('b', { anchors: ['#b'] }), info('c', { anchors: ['#c'] })],
      env,
    );
    engine.start();
    expect(engine.view()?.stepId).toBe('a');
    expect(engine.view()?.total).toBe(2);
    engine.next();
    expect(engine.view()?.stepId).toBe('c');
    expect(engine.view()?.position).toBe(2);
    engine.back();
    expect(engine.view()?.stepId).toBe('a');
    // The anchor shows up later: the step switches on by itself.
    present.add('#b');
    engine.next();
    expect(engine.view()?.stepId).toBe('b');
  });

  it('tries anchors in priority order and reports which one matched', () => {
    const { env } = makeEnv(new Set(['.fallback']), { value: {} });
    const engine = new TutorialEngine([info('a', { anchors: ['[data-tutorial="x"]', '.fallback'] })], env);
    engine.start();
    expect(engine.view()?.anchorSelector).toBe('.fallback');
  });

  it('starts at the first available step and returns false when none apply', () => {
    const { env } = makeEnv(new Set(['#b']), { value: {} });
    const engine = new TutorialEngine([info('a', { anchors: ['#a'] }), info('b', { anchors: ['#b'] })], env);
    engine.start();
    expect(engine.view()?.stepId).toBe('b');

    const empty = new TutorialEngine([info('a', { anchors: ['#nope'] })], makeEnv(new Set(), { value: {} }).env);
    expect(empty.start()).toBe(false);
    expect(empty.status).toBe('stopped');
  });

  it('honours when() and a step with no anchor is always shown', () => {
    const { env } = makeEnv(new Set(), { value: { turn: 0 } });
    const engine = new TutorialEngine(
      [info('hidden', { when: (c) => (c.state()?.turn ?? 0) > 5 }), info('plain')],
      env,
    );
    engine.start();
    expect(engine.view()?.stepId).toBe('plain');
  });

  it('runs enter and exit hooks once per visit and keeps per-step data separate', () => {
    const log: string[] = [];
    const { env } = makeEnv(new Set(), { value: {} });
    const engine = new TutorialEngine(
      [
        info('a', { enter: (c) => { c.data.x = 1; log.push('enter a'); }, exit: () => void log.push('exit a') }),
        info('b', { enter: (c) => log.push(`enter b x=${String(c.data.x)}`) }),
      ],
      env,
    );
    engine.start();
    engine.next();
    expect(log).toEqual(['enter a', 'exit a', 'enter b x=undefined']);
  });
});

describe('TutorialEngine tasks', () => {
  const taskStep = (state: { value: TourState }): TutorialStep =>
    info('task', {
      task: {
        hint: 'Do it',
        begin: (c) => { c.data.start = c.state()?.turn; },
        done: (c) => (c.state()?.turn ?? 0) > (c.data.start as number),
        assist: { run: (c) => c.game.advanceQuarter() },
      },
    });

  it('completes when the predicate turns true, then advances after the delay', () => {
    const state = { value: { turn: 1 } as TourState };
    const { env, clock } = makeEnv(new Set(), state);
    const engine = new TutorialEngine([taskStep(state), info('after')], env, { autoAdvanceMs: 1000 });
    engine.start();
    expect(engine.view()?.task).toBe('pending');
    expect(engine.view()?.nextLabel).toBe('Skip step');
    engine.tick();
    expect(engine.view()?.task).toBe('pending');

    state.value = { turn: 2 };
    engine.tick();
    expect(engine.view()?.task).toBe('done');
    expect(engine.view()?.nextLabel).toBe('Next');
    clock.t += 500;
    engine.tick();
    expect(engine.view()?.stepId).toBe('task');
    clock.t += 600;
    engine.tick();
    expect(engine.view()?.stepId).toBe('after');
  });

  it('does not auto-advance a task that was already true on entry', () => {
    const state = { value: { turn: 1 } as TourState };
    const { env, clock } = makeEnv(new Set(), state);
    const step = info('t', { task: { hint: 'h', done: () => true } });
    const engine = new TutorialEngine([step, info('after')], env, { autoAdvanceMs: 100 });
    engine.start();
    expect(engine.view()?.task).toBe('done');
    clock.t += 5000;
    engine.tick();
    expect(engine.view()?.stepId).toBe('t');
    engine.next();
    expect(engine.view()?.stepId).toBe('after');
  });

  it('lets the player skip a pending task and never gates on it', () => {
    const state = { value: { turn: 1 } as TourState };
    const { env } = makeEnv(new Set(), state);
    const engine = new TutorialEngine([taskStep(state), info('after')], env);
    engine.start();
    engine.next();
    expect(engine.view()?.stepId).toBe('after');
  });

  it('Back to a task step shows it done and does not bounce forward', () => {
    const state = { value: { turn: 1 } as TourState };
    const { env, clock } = makeEnv(new Set(), state);
    const engine = new TutorialEngine([info('first'), taskStep(state), info('last')], env, { autoAdvanceMs: 100 });
    engine.start();
    engine.next();
    engine.next();
    engine.back();
    expect(engine.view()?.stepId).toBe('task');
    expect(engine.view()?.task).toBe('done');
    clock.t += 1000;
    engine.tick();
    expect(engine.view()?.stepId).toBe('task');
  });

  it('runs the assist and re-checks the task straight away', () => {
    const state = { value: { turn: 1 } as TourState };
    const { env, game } = makeEnv(new Set(), state);
    const engine = new TutorialEngine([taskStep(state)], env);
    engine.start();
    expect(engine.view()?.hasAssist).toBe(true);
    state.value = { turn: 2 };
    engine.runAssist();
    expect(game.calls).toContain('advance');
    expect(engine.view()?.task).toBe('done');
    expect(engine.view()?.hasAssist).toBe(false);
  });

  it('exposes click tracking to predicates and resets it between steps', () => {
    const state = { value: {} as TourState };
    const { env } = makeEnv(new Set(), state);
    const hit = { closest: (sel: string) => (sel === '.marker' ? {} : null) } as unknown as Element;
    const engine = new TutorialEngine(
      [
        info('click', { task: { hint: 'h', done: (c) => c.clicked('.marker') !== null } }),
        info('click2', { task: { hint: 'h', done: (c) => c.clicked('.marker') !== null } }),
      ],
      env,
    );
    engine.start();
    engine.tick();
    expect(engine.view()?.task).toBe('pending');
    engine.recordClick(hit);
    engine.tick();
    expect(engine.view()?.task).toBe('done');
    engine.next();
    expect(engine.view()?.task).toBe('pending');
  });
});

describe('TutorialEngine ending and persistence', () => {
  it('skip records skipped and calls onEnd once', () => {
    const { env, storage } = makeEnv(new Set(), { value: {} });
    const ends: string[] = [];
    const engine = new TutorialEngine([info('a'), info('b')], env, { onEnd: (r) => ends.push(r) });
    engine.start();
    engine.skip();
    engine.skip();
    expect(engine.status).toBe('skipped');
    expect(ends).toEqual(['skipped']);
    expect(readTutorialRecord(storage)).toBe('skipped');
    expect(engine.view()).toBeNull();
  });

  it('stop leaves no record, so a reset campaign can offer the tour again', () => {
    const { env, storage } = makeEnv(new Set(), { value: {} });
    const engine = new TutorialEngine([info('a')], env);
    engine.start();
    engine.stop();
    expect(engine.status).toBe('stopped');
    expect(readTutorialRecord(storage)).toBeNull();
  });

  it('runs the exit hook of the last step when the tour ends', () => {
    const exits: string[] = [];
    const { env } = makeEnv(new Set(), { value: {} });
    const engine = new TutorialEngine([info('a', { exit: () => void exits.push('a') })], env);
    engine.start();
    engine.skip();
    expect(exits).toEqual(['a']);
  });
});

describe('start policy', () => {
  it('offers the tour on a first run and never again once recorded', () => {
    const storage = memoryStorage();
    expect(shouldAutoStartTutorial('', storage)).toBe(true);
    writeTutorialRecord(storage, 'completed');
    expect(storage.map.get(TUTORIAL_STORAGE_KEY)).toBe('completed');
    expect(shouldAutoStartTutorial('', storage)).toBe(false);
    const other = memoryStorage();
    writeTutorialRecord(other, 'skipped');
    expect(shouldAutoStartTutorial('', other)).toBe(false);
  });

  it('never starts under ?autostart=1 or ?tutorial=0', () => {
    const storage = memoryStorage();
    expect(shouldAutoStartTutorial('?autostart=1', storage)).toBe(false);
    expect(shouldAutoStartTutorial('?autostart=1&no_llm=1', storage)).toBe(false);
    expect(shouldAutoStartTutorial('?no_llm=1&tutorial=0', storage)).toBe(false);
    expect(shouldAutoStartTutorial('?no_llm=1', storage)).toBe(true);
  });

  it('survives unavailable storage', () => {
    const broken = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    expect(shouldAutoStartTutorial('', broken)).toBe(true);
    expect(() => writeTutorialRecord(broken, 'completed')).not.toThrow();
    expect(shouldAutoStartTutorial('', null)).toBe(true);
  });
});

describe('placement', () => {
  const vp = { w: 1440, h: 900 };
  const card = { w: 372, h: 300 };

  it('centres the card when there is no anchor', () => {
    const p = placeCard(null, card, vp);
    expect(p.side).toBe('center');
    expect(p.x).toBe((1440 - 372) / 2);
  });

  it('puts the card beside the anchor without covering it', () => {
    const anchor = { x: 100, y: 100, w: 300, h: 200 };
    const p = placeCard(anchor, card, vp);
    expect(p.overlap).toBe(0);
    expect(p.side).toBe('right');
  });

  it('keeps the card inside the viewport', () => {
    const anchor = { x: 1300, y: 780, w: 120, h: 100 };
    const p = placeCard(anchor, card, vp);
    expect(p.x).toBeGreaterThanOrEqual(12);
    expect(p.y).toBeGreaterThanOrEqual(12);
    expect(p.x + card.w).toBeLessThanOrEqual(vp.w - 12);
    expect(p.y + card.h).toBeLessThanOrEqual(vp.h - 12);
    expect(p.overlap).toBe(0);
  });

  it('docks on the far edge on a phone', () => {
    const top = placeCard({ x: 0, y: 40, w: 390, h: 300 }, { w: 366, h: 300 }, { w: 390, h: 844 });
    expect(top.y).toBeGreaterThan(340);
    const bottom = placeCard({ x: 10, y: 700, w: 300, h: 80 }, { w: 366, h: 300 }, { w: 390, h: 844 });
    expect(bottom.y).toBe(12);
  });

  it('falls back to the least overlap when the anchor fills the screen', () => {
    const p = placeCard({ x: 0, y: 0, w: 1440, h: 900 }, card, vp);
    expect(p.overlap).toBeGreaterThan(0);
    expect(p.x).toBeGreaterThanOrEqual(12);
  });

  it('cuts a floating panel out of a full-width anchor', () => {
    const map = { x: 0, y: 133, w: 1440, h: 604 };
    const rail = { x: 1012, y: 60, w: 416, h: 828 };
    const cut = cutOccluders(map, [rail]);
    expect(cut).toEqual({ x: 0, y: 133, w: 1012, h: 604 });
    // A corner overlap is left alone.
    const corner = cutOccluders(map, [{ x: 1300, y: 600, w: 200, h: 200 }]);
    expect(corner).toEqual(map);
  });
});

describe('first-run tour content', () => {
  const ctxFor = (playerFactionId: string, extra: Partial<TourState> = {}): StepContext => ({
    state: () => ({ playerFactionId, ...extra }),
    has: () => false,
    clicked: () => null,
    data: {},
    game: noopGame(),
  });
  const resolveText = <T,>(value: T | ((c: StepContext) => T), ctx: StepContext): T =>
    typeof value === 'function' ? (value as (c: StepContext) => T)(ctx) : value;

  it('has unique ids in the agreed order', () => {
    const ids = TOUR_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      'welcome', 'map', 'numbers', 'race', 'posture', 'research', 'orders', 'prepared', 'talk', 'advance', 'results', 'closing',
    ]);
  });

  it('keeps to the copy rules for every faction and state', () => {
    for (const faction of FACTION_ORDER) {
      for (const ctx of [
        ctxFor(faction),
        ctxFor(faction, { directiveInterpretation: { source: 'error' } }),
        { ...ctxFor(faction), has: () => true },
      ]) {
        for (const step of TOUR_STEPS) {
          const text = [
            resolveText(step.title, ctx),
            ...resolveText(step.body, ctx),
            step.task ? resolveText(step.task.hint, ctx) : '',
            step.nextLabel ?? '',
          ].join(' ');
          expect(text, `${step.id}/${faction}`).not.toMatch(/!/);
          expect(text, `${step.id}/${faction}`).not.toMatch(/\b(simply|just)\b/i);
          // No emoji or pictographs.
          expect(text, `${step.id}/${faction}`).not.toMatch(/\p{Extended_Pictographic}/u);
          expect(resolveText(step.title, ctx).length).toBeGreaterThan(0);
          const sentences = resolveText(step.body, ctx).join(' ').split(/(?<=[.?])\s+/).filter(Boolean);
          expect(sentences.length, `${step.id} sentence count`).toBeLessThanOrEqual(3);
        }
      }
    }
  });

  it('names the player faction on the welcome card and gives each faction an example order', () => {
    const welcome = TOUR_STEPS[0];
    expect(resolveText(welcome.title, ctxFor('cn_lab'))).toBe('You lead DeepCent');
    expect(resolveText(welcome.body, ctxFor('us_gov')).join(' ')).toMatch(/first to launch AGI safely/);
    for (const faction of FACTION_ORDER) expect(EXAMPLE_ORDERS[faction]).toBeTruthy();
    expect(exampleOrderFor('nobody')).toBeTruthy();
  });

  it('describes posture for governments with their own slot names', () => {
    const posture = TOUR_STEPS.find((s) => s.id === 'posture')!;
    expect(resolveText(posture.body, ctxFor('us_gov')).join(' ')).toMatch(/National program/);
    expect(resolveText(posture.body, ctxFor('us_lab_a')).join(' ')).toMatch(/Capability/);
  });

  it('detects research changes through the game text', () => {
    const a = researchSignature({ campaign: { researchTarget: 'cap_foundation_model' } });
    const b = researchSignature({ campaign: { researchTarget: 'cap_foundation_model' } });
    const c = researchSignature({ campaign: { researchTargets: { capability: 'x', safety: 'y' } } });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('runs end to end on a fake page, skipping steps whose anchors are missing', () => {
    const present = new Set([
      '.world-map__band', '.command-center__action-btn--tech', '.command-center__directive',
      '.command-center__action-btn--comms', '.command-center__advance-btn', '.world-map__console',
    ]);
    const state = {
      value: { mode: 'running', turn: 0, playerFactionId: 'us_lab_a', focusFactionId: 'us_lab_a', lockedDirectives: [] } as TourState,
    };
    const { env, game } = makeEnv(present, state);
    const engine = new TutorialEngine(TOUR_STEPS, env);
    engine.start();
    const seen: string[] = [];
    for (let i = 0; i < 30 && engine.status === 'running'; i++) {
      seen.push(engine.view()!.stepId);
      engine.next();
    }
    // Resource bar, race strip and posture are not on this page yet, so they are skipped.
    expect(seen).toEqual(['welcome', 'map', 'research', 'orders', 'prepared', 'talk', 'advance', 'results', 'closing']);
    expect(engine.status).toBe('finished');
    // Entering the orders step prefilled the example, and leaving research closed it.
    expect(game.calls.some((c) => c.startsWith('prefill:'))).toBe(true);
    expect(game.calls).toContain('closeResearch');
  });

  it('lights the optional steps up when their anchors appear', () => {
    const present = new Set(['.resource-bar', '.race-strip', '.posture__slider', '[data-tutorial="talk-tab"]']);
    const { env } = makeEnv(present, { value: { mode: 'running', playerFactionId: 'us_lab_a' } });
    const engine = new TutorialEngine(TOUR_STEPS, env);
    engine.start();
    const seen: string[] = [];
    for (let i = 0; i < 30 && engine.status === 'running'; i++) {
      seen.push(engine.view()!.stepId);
      engine.next();
    }
    expect(seen).toEqual(['welcome', 'numbers', 'race', 'posture', 'talk', 'closing']);
  });

  it('completes the map task from a click on a rival marker or a focus change', () => {
    const present = new Set(['.world-map__band']);
    const state = { value: { mode: 'running', playerFactionId: 'us_lab_a', focusFactionId: 'us_lab_a' } as TourState };
    const { env } = makeEnv(present, state);
    const engine = new TutorialEngine(TOUR_STEPS, env);
    engine.start();
    engine.next();
    expect(engine.view()?.stepId).toBe('map');
    engine.tick();
    expect(engine.view()?.task).toBe('pending');
    state.value = { ...state.value, focusFactionId: 'cn_lab' };
    engine.tick();
    expect(engine.view()?.task).toBe('done');
  });

  it('completes the orders task once the interpreter has answered, even with an error note', () => {
    const present = new Set(['.command-center__directive']);
    const state = {
      value: {
        mode: 'running',
        playerFactionId: 'us_lab_a',
        lockedDirectives: [],
        directiveInterpretation: { note: 'Write your directive above.', pending: false, source: 'fallback' },
      } as TourState,
    };
    const { env } = makeEnv(present, state);
    const engine = new TutorialEngine(TOUR_STEPS, env);
    engine.start();
    engine.next();
    expect(engine.view()?.stepId).toBe('orders');
    state.value = { ...state.value, lockedDirectives: ['x'], directiveInterpretation: { note: 'Interpreting your directive...', pending: true } };
    engine.tick();
    expect(engine.view()?.task).toBe('pending');
    expect(engine.view()?.hint).toMatch(/reading/);
    state.value = { ...state.value, directiveInterpretation: { note: '[AI Error] Unable to interpret directive.', pending: false, source: 'error' } };
    engine.tick();
    expect(engine.view()?.task).toBe('done');
  });
});
