import { FACTION_IDENTITIES, getFactionIdentity } from '../factionIdentity.js';
import type { StepContext, TourState, TutorialStep } from './types.js';

/**
 * The first-run tour. Steps anchor to selectors and skip themselves when the anchor is missing, so
 * parts of the interface that arrive later (resource bar, race strip, posture sliders, Talk tab)
 * switch on by themselves. Owners of new components can also tag an element with
 * `data-tutorial="<name>"`; those tags are tried before the class names below.
 */

const playerId = (ctx: StepContext): string => ctx.state()?.playerFactionId ?? 'us_lab_a';
const identity = (ctx: StepContext) => getFactionIdentity(playerId(ctx));
const isGovernment = (ctx: StepContext): boolean => identity(ctx).kind === 'government';

/** A one-sentence order that the interpreter can turn into real moves, per faction. */
export const EXAMPLE_ORDERS: Record<string, string> = {
  us_lab_a: 'Run safety research and publish our results.',
  us_lab_b: 'Launch a revenue product and build more compute.',
  cn_lab: 'Run capabilities research and build more compute.',
  us_gov: 'Subsidize OpenBrain and run safety research.',
  cn_gov: 'Subsidize DeepCent and run safety research.',
};
export const exampleOrderFor = (factionId: string): string =>
  EXAMPLE_ORDERS[factionId] ?? 'Run safety research and build more compute.';

const firstSentence = (text: string): string => {
  const match = text.match(/^.*?[.!?](?=\s|$)/);
  return (match ? match[0] : text).trim();
};

/** Everything that identifies the player's research choices in the game text, as one comparable string. */
export const researchSignature = (state: TourState | null): string => {
  const campaign = (state?.campaign ?? {}) as Record<string, unknown>;
  return JSON.stringify([
    campaign.researchTarget ?? null,
    campaign.researchTargets ?? null,
    campaign.researchFocus ?? null,
    campaign.researchFoci ?? null,
  ]);
};

const RESEARCH_BUTTON = ['[data-tutorial="research-button"]', '.command-center__action-btn--tech'];
const RESEARCH_SCREEN_ANCHORS = ['[data-tutorial="research-focus"]', '.rb-status', '.techtree'];
const PREPARED_MOVES = [
  '[data-tutorial="prepared-moves"]',
  '.rail-orders__prepared',
  '.rail-orders__failed',
  '.rail-orders__thread',
  '.campaign-panel__orders',
  '.command-center__directive-locker',
  '.command-center__directive',
];

export const TOUR_STEPS: readonly TutorialStep[] = [
  {
    id: 'welcome',
    title: (ctx) => `You lead ${identity(ctx).name}`,
    body: (ctx) => [
      `${firstSentence(identity(ctx).summary)} Your goal is to be first to launch AGI safely, or to stop someone else launching it recklessly.`,
      'The tour takes about three minutes, and you can skip it at any point.',
    ],
    nextLabel: 'Start the tour',
  },
  {
    id: 'map',
    title: 'The map',
    anchors: ['[data-tutorial="map"]', '.world-map__band', '#worldMap'],
    occluders: ['.panel--command-center'],
    body: [
      'Five factions race: three labs and two governments. You are the marker tagged you.',
      'Click a rival to open its dossier and see what you know about it.',
    ],
    task: {
      hint: 'Click a rival on the map.',
      begin(ctx) {
        ctx.data.focus = ctx.state()?.focusFactionId ?? null;
      },
      done(ctx) {
        const me = playerId(ctx);
        const hit = ctx.clicked('.world-map__marker[data-faction-id]');
        const clickedRival = hit?.closest('.world-map__marker[data-faction-id]')?.getAttribute('data-faction-id');
        if (clickedRival && clickedRival !== me) return true;
        const focus = ctx.state()?.focusFactionId ?? null;
        return focus !== null && focus !== me && focus !== ctx.data.focus;
      },
      assist: { run: (ctx) => ctx.game.inspectRival() },
    },
  },
  {
    id: 'numbers',
    title: 'Your numbers',
    anchors: ['[data-tutorial="resource-bar"]', '.resource-bar'],
    body: [
      'This bar shows your capital, compute, trust and assurance, with the change since last quarter.',
      'Assurance is how well your newest system has been validated. Watch it.',
    ],
  },
  {
    id: 'race',
    title: 'The race',
    anchors: ['[data-tutorial="race-strip"]', '.race-strip'],
    body: [
      'Four milestones mark four generations of AI, and each pip is a faction. A whisker on a rival means you are estimating, not knowing.',
    ],
  },
  {
    id: 'posture',
    title: 'Compute posture',
    anchors: ['[data-tutorial="posture"]', '.posture', '.posture__slider'],
    body: (ctx) =>
      isGovernment(ctx)
        ? [
            'Your compute splits three ways. National program builds capacity, oversight funds safety work and rules, and diplomacy earns influence.',
            'You can move at most 30 points a quarter, so every shift is a trade.',
          ]
        : [
            'Your compute splits three ways. Capability pushes toward the next generation, safety validates the system you already have, and products earn capital.',
            'You can move at most 30 points a quarter, so every shift is a trade.',
          ],
  },
  {
    id: 'research',
    title: 'Research',
    anchors: (ctx) => (ctx.has('.techtree') ? RESEARCH_SCREEN_ANCHORS : RESEARCH_BUTTON),
    // Over the research screen the card stays out of the graph and the details sheet.
    dock: (ctx) => (ctx.has('.techtree') ? 'bottom-left' : null),
    body: (ctx) =>
      ctx.has('.techtree')
        ? [
            'Each option says what you get and what it costs you. Pick one to start it; your compute pays for it over the coming quarters.',
            'At a fork you can take one approach, and the others close for this campaign.',
          ]
        : [
            'Research is a small number of big choices on two tracks, capability and safety. Your compute pays for whatever you choose.',
            'Open research and start a project.',
          ],
    task: {
      hint: (ctx) => (ctx.has('.techtree') ? 'Choose a project and confirm it.' : 'Open research.'),
      begin(ctx) {
        ctx.data.signature = researchSignature(ctx.state());
      },
      done: (ctx) => (ctx.has('.techtree') && ctx.game.hasResearchProject()) || researchSignature(ctx.state()) !== ctx.data.signature,
      assist: {
        run(ctx) {
          if (ctx.has('.techtree')) ctx.game.setResearchGoal();
          else ctx.game.openResearch();
        },
      },
    },
    exit: (ctx) => ctx.game.closeResearch(),
  },
  {
    id: 'orders',
    title: 'Orders',
    anchors: ['[data-tutorial="orders"]', '.command-center__directive-input', '.command-center__directive'],
    body: (ctx) => [
      'Tell your staff what you want in plain language, and an agent turns it into real moves with costs and effects.',
      `The box holds an example for ${identity(ctx).name}, so press Prepare.`,
    ],
    enter: (ctx) => ctx.game.prefillDirective(exampleOrderFor(playerId(ctx))),
    task: {
      hint: (ctx) =>
        ctx.state()?.directiveInterpretation?.pending ? 'The interpreter is reading your order.' : 'Press Prepare.',
      begin(ctx) {
        const state = ctx.state();
        ctx.data.locked = state?.lockedDirectives?.length ?? 0;
        ctx.data.note = state?.directiveInterpretation?.note ?? '';
      },
      done(ctx) {
        const state = ctx.state();
        if (!state || state.directiveInterpretation?.pending) return false;
        const note = state.directiveInterpretation?.note ?? '';
        const locked = state.lockedDirectives?.length ?? 0;
        return locked > (ctx.data.locked as number) || (note !== ctx.data.note && !/^Interpreting/i.test(note));
      },
      assist: {
        label: 'Prepare it for me',
        run: (ctx) => ctx.game.prepareDirective(exampleOrderFor(playerId(ctx))),
      },
    },
  },
  {
    id: 'prepared',
    title: 'Prepared moves',
    anchors: PREPARED_MOVES,
    body: (ctx) =>
      ctx.state()?.directiveInterpretation?.source === 'error'
        ? [
            'The interpreter could not turn that order into moves, and it says why here.',
            'Revise the wording and prepare again. Nothing happens until you advance the quarter.',
          ]
        : [
            'Each prepared move shows what it costs and what it does. If the interpreter misread you, revise the wording and prepare again.',
            'Nothing happens until you advance the quarter.',
          ],
  },
  {
    id: 'talk',
    title: 'Talk',
    anchors: ['[data-tutorial="talk-tab"]', '[data-rail-tab="talk"]', '.command-center__action-btn--comms'],
    body: [
      'You can message any faction, or your advisor, in your own words. Offers and warnings arrive as messages too.',
      'Each reply is written by an agent, so it takes a few seconds.',
    ],
  },
  {
    id: 'advance',
    title: 'Advance the quarter',
    anchors: ['.command-center__advance-btn'],
    enter: (ctx) => {
      ctx.data.cleared = ctx.game.discardUnpreparedExample(exampleOrderFor(playerId(ctx)));
    },
    body: (ctx) => [
      'Advancing ends the quarter. Your moves resolve, rival agents decide and events can fire.',
      ctx.data.cleared
        ? 'Your example order was cleared because it was not prepared, so this quarter runs without it.'
        : 'With live agents this takes a few seconds, and the game keeps running behind this card.',
    ],
    task: {
      hint: 'Press Advance quarter.',
      begin(ctx) {
        ctx.data.turn = ctx.state()?.turn ?? 0;
      },
      done(ctx) {
        const state = ctx.state();
        return Boolean(state) && ((state?.turn ?? 0) > (ctx.data.turn as number) || state?.gameOver === true);
      },
      assist: { run: (ctx) => ctx.game.advanceQuarter() },
    },
  },
  {
    id: 'results',
    title: 'Reading what happened',
    anchors: ['[data-tutorial="brief-tab"]', '[data-rail-tab="brief"]', '.world-map__console', '.command-center__narrative'],
    body: (ctx) =>
      ctx.has('[data-tutorial="brief-tab"]') || ctx.has('[data-rail-tab="brief"]')
        ? [
            'Open Brief for your results and what rivals did. The console under the map lists diplomatic traffic, relations and world events.',
          ]
        : [
            'The tabs under the map show diplomatic traffic, relations between factions and world events from the quarter.',
            'Your own results appear in the turn narrative in the rail.',
          ],
  },
  {
    id: 'closing',
    title: 'How the race ends',
    body: [
      'Each new generation of AI starts unvalidated, and validating it costs compute that could have gone elsewhere.',
      'Launching is a gamble, and launch risk is shown as a range, never a single number.',
      'A launch can succeed and win, be contained with setbacks, or end in catastrophe for everyone.',
    ],
    nextLabel: 'Start playing',
  },
];

/** Used by tests and docs: every faction has a tour example. */
export const TOUR_FACTION_IDS = Object.keys(FACTION_IDENTITIES);
