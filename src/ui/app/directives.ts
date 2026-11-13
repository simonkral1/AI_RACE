import { ACTIONS } from '../../data/actions.js';
import { ActionChoice, ActionDefinition } from '../../core/types.js';
import { type DirectiveActionTarget } from '../../ai/gamemaster.js';
import { getAction } from '../../core/engine.js';
import { renderFreeformActions } from '../FreeformActions.js';
import { app, commandCenterContainer, gamemaster, hooks, ordersContainer } from './appState.js';
import { CHIEF_OF_STAFF_FAILED, askChiefOfStaff } from '../../ai/chiefOfStaff.js';
import { failureReason } from '../../ai/agentRetry.js';
import { normalizeOrders } from './orders.js';
import { handleGamemasterMessage } from './gamemasterPanel.js';
import { rail } from '../rail/railState.js';
import { POSTURE_KEYS, setPosture } from '../../core/posture.js';
import type { Posture } from '../../core/types.js';
import type { AgreementOffer } from '../../ai/agentOffers.js';

/** What the player reads when the chief of staff does not answer. Never a raw error marker. */
export const CHIEF_OF_STAFF_NOTE = CHIEF_OF_STAFF_FAILED;

export const TARGETED_ACTION_IDS = new Set(['espionage', 'subsidize', 'regulate', 'executive_order', 'strategic_initiative', 'form_alliance']);

export const getPlayerAllowedActions = (): ActionDefinition[] => {
  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return [];
  return ACTIONS.filter((action) => (
    action.allowedFor.includes(faction.type)
    && (!action.factionSpecific || action.factionSpecific === faction.id)
  ));
};

export const getPlayerActionTargets = (): DirectiveActionTarget[] =>
  Object.values(app.state.factions)
    .filter((faction) => faction.id !== app.playerFactionId)
    .map((faction) => ({ id: faction.id, name: faction.name, type: faction.type }));

export const summarizeOrdersForDirectiveNote = (
  orders: ActionChoice[],
  targets: DirectiveActionTarget[] = getPlayerActionTargets(),
): string => {
  const targetNames = new Map(targets.map((target) => [target.id, target.name]));
  return orders
    .map((order) => {
      const actionName = (() => {
        try {
          return getAction(order.actionId).name;
        } catch {
          return order.actionId;
        }
      })();
      const openness = order.openness === 'secret' ? 'private' : 'open';
      const target = order.targetFactionId
        ? ` targeting ${targetNames.get(order.targetFactionId) ?? order.targetFactionId}`
        : '';
      return `${actionName} (${openness})${target}`;
    })
    .join(' | ');
};

export const syncNarrativeDirective = (): void => {
  app.narrativeDirective = app.lockedDirectives.join(' | ').trim();
};

export const updateLockedDirectiveNote = (): void => {
  app.directiveInterpretationSource = 'fallback';
  if (!app.lockedDirectives.length) {
    app.directiveInterpretationNote = 'Write your orders below. Advancing without any continues ongoing projects and the economy only.';
    return;
  }
  const count = app.lockedDirectives.length;
  app.directiveInterpretationNote = `${count} directive${count === 1 ? '' : 's'} locked in for next turn.`;
};

export const resetPlayerOrdersForFaction = (): void => {
  app.playerOrders = [];
  app.cosReplies = [];
  app.activeOrderIndex = 0;
  updateLockedDirectiveNote();
};

/** Agreement offers the interpreter found in the player's orders; the turn flow proposes them as the quarter advances. */
let preparedOffers: AgreementOffer[] = [];
export const takePreparedOffers = (): AgreementOffer[] => {
  const offers = preparedOffers;
  preparedOffers = [];
  return offers;
};

/** The chief of staff read the orders as announcing the AGI deployment window or launching; the player's own launch call. */
let preparedLaunch = false;
export const takePreparedLaunch = (): boolean => {
  const launch = preparedLaunch;
  preparedLaunch = false;
  return launch;
};
export const peekPreparedLaunch = (): boolean => preparedLaunch;

export const clearDirectiveQueue = (): void => {
  preparedOffers = [];
  preparedLaunch = false;
  app.cosReplies = [];
  app.preparedDirective = '';
  app.directiveInterpretationPending = false;
  app.directiveInterpretationRequestKey += 1;
  app.lockedDirectives = [];
  app.directiveDraft = '';
  rail.preparedPosture = null;
  syncNarrativeDirective();
  updateLockedDirectiveNote();
};

export const findInvalidTargetedOrder = (orders: ActionChoice[]): ActionChoice | null =>
  orders.find((order) => TARGETED_ACTION_IDS.has(order.actionId) && !order.targetFactionId) ?? null;

/**
 * Ask the chief of staff about the orders written so far. The reply is an adviser's read in plain speech and at most
 * one question; the orders themselves are never rewritten. A posture change, agreement offers and an announced launch ride along
 * and are applied as the quarter advances. Failure shows Retry; the orders still go to the gamemaster as written.
 */
let planInFlight: Promise<void> | null = null;
export const prepareDirectivePlan = (): Promise<void> => {
  const run = runDirectivePlan();
  planInFlight = run;
  void run.finally(() => { if (planInFlight === run) planInFlight = null; });
  return run;
};

/**
 * Before a quarter advances with agents on: wait for the chief of staff's reply to the orders as they stand, so a posture
 * change, an offer or a launch asked for in words is picked up. One press of Advance is enough; a chief of staff that
 * does not answer never holds the quarter, because the orders go to the gamemaster as written either way.
 */
export const settleDirectivePlan = async (): Promise<void> => {
  if (planInFlight) await planInFlight.catch(() => undefined);
  const queued = app.lockedDirectives.join(' | ').trim();
  if (queued && app.preparedDirective !== queued && app.directiveInterpretationSource !== 'error') await prepareDirectivePlan().catch(() => undefined);
};

const runDirectivePlan = async (): Promise<void> => {
  const messages = [...app.lockedDirectives];
  const text = messages.join(' | ').trim();
  const requestKey = ++app.directiveInterpretationRequestKey;
  app.preparedDirective = '';
  rail.preparedPosture = null;
  preparedOffers = [];
  preparedLaunch = false;
  if (!text) { app.directiveInterpretationPending = false; updateLockedDirectiveNote(); hooks.render(app.state); return; }
  app.directiveInterpretationPending = true;
  app.directiveInterpretationNote = 'Your chief of staff is reading your orders...';
  hooks.render(app.state);
  try {
    const reply = await askChiefOfStaff(app.state, app.playerFactionId, messages);
    if (requestKey !== app.directiveInterpretationRequestKey) return;
    if (!reply) {
      app.directiveInterpretationSource = 'error';
      app.directiveInterpretationNote = CHIEF_OF_STAFF_NOTE;
    } else {
      app.cosReplies = Array.from({ length: messages.length }, (_, i) => (i === messages.length - 1 ? reply : app.cosReplies[i] ?? null));
      app.preparedDirective = text;
      rail.preparedPosture = reply.posture ?? null;
      preparedOffers = reply.offers ?? [];
      preparedLaunch = reply.launch === true;
      app.directiveInterpretationSource = 'llm';
      app.directiveInterpretationNote = reply.question ? 'Your chief of staff has a question. Answer it, revise your orders, or advance.' : 'Your orders go to the gamemaster as written. Add to them, or advance the quarter.';
    }
  } catch (error) {
    if (requestKey !== app.directiveInterpretationRequestKey) return;
    app.directiveInterpretationSource = 'error';
    app.directiveInterpretationNote = CHIEF_OF_STAFF_NOTE;
    void failureReason(error);
  } finally {
    if (requestKey === app.directiveInterpretationRequestKey) { app.directiveInterpretationPending = false; hooks.render(app.state); }
  }
};

export const submitDirective = (rawDirective: string): void => {
  const directive = rawDirective.trim();
  if (!directive || app.isAdvancing || app.state.gameOver) return;
  app.lockedDirectives = [...app.lockedDirectives, directive];
  syncNarrativeDirective();
  app.directiveDraft = '';
  gamemaster.recordDirective(app.state.turn, app.playerFactionId, directive);
  app.state.log.push(`Orders sent to your chief of staff: "${directive.substring(0, 90)}"`);
  void prepareDirectivePlan();
};

export const editLockedDirective = (index: number): void => {
  if (index < 0 || index >= app.lockedDirectives.length) return;
  // The text goes back into the composer, ahead of anything already typed there.
  app.directiveDraft = [app.lockedDirectives[index], app.directiveDraft.trim()].filter(Boolean).join('\n');
  app.lockedDirectives = app.lockedDirectives.filter((_, i) => i !== index);
  app.cosReplies = app.cosReplies.slice(0, index);
  syncNarrativeDirective();
  updateLockedDirectiveNote();
  app.state.log.push('Orders moved back to the composer for editing.');
  void prepareDirectivePlan();
};

export const removeLockedDirective = (index: number): void => {
  if (index < 0 || index >= app.lockedDirectives.length) return;
  app.lockedDirectives = app.lockedDirectives.filter((_, i) => i !== index);
  app.cosReplies = app.cosReplies.slice(0, index);
  syncNarrativeDirective();
  updateLockedDirectiveNote();
  app.state.log.push('Orders removed.');
  void prepareDirectivePlan();
};

/**
 * Commit the posture change the interpreter prepared, once, as the quarter starts to advance. The turn flow sets
 * `isAdvancing` and redraws before it resolves anything, so the rail calls this on that redraw.
 */
export const commitPreparedPosture = (): void => {
  if (!app.isAdvancing || !rail.preparedPosture) return;
  const prepared = rail.preparedPosture;
  rail.preparedPosture = null;
  setPosture(app.state, app.playerFactionId, prepared);
};

export const renderOrdersSection = (): void => {
  if (!ordersContainer) return;

  const playerFaction = app.state.factions[app.playerFactionId];
  if (!playerFaction) return;

  renderFreeformActions(ordersContainer, playerFaction, app.state, {
    onDirectiveSubmit: submitDirective,
    onSuggestedAction: async (question) => {
      await handleGamemasterMessage(question);
    },
  });
};

export const renderPlayerControls = (): void => {
  const playerFactionSelect = ordersContainer?.querySelector('#playerFaction') as HTMLSelectElement | null;
  if (playerFactionSelect) {
    playerFactionSelect.innerHTML = '';
    for (const faction of Object.values(app.state.factions)) {
      const option = document.createElement('option');
      option.value = faction.id;
      option.textContent = faction.name;
      if (faction.id === app.playerFactionId) option.selected = true;
      playerFactionSelect.appendChild(option);
    }
    playerFactionSelect.disabled = app.campaignStarted;
  }

  renderOrdersSection();
};

export const setActiveOrderRow = (index: number) => {
  app.activeOrderIndex = Math.max(0, Math.min(app.playerOrders.length - 1, index));
  renderOrdersSection();
};

export const focusDirective = (): void => {
  // The composer lives on the Orders tab: bring the player there first.
  if (rail.tab !== 'orders') {
    rail.tab = 'orders';
    hooks.renderCommandCenter();
  }
  const input = commandCenterContainer?.querySelector<HTMLTextAreaElement>('.command-center__directive-input');
  input?.focus({ preventScroll: true });
  input?.setSelectionRange(input.value.length, input.value.length);
};

// Only a successfully prepared, current directive may produce player actions.
export const readPlayerOrders = (): ActionChoice[] => {
  app.playerOrders = normalizeOrders(app.playerOrders);
  const queued = app.lockedDirectives.join(' | ').trim();
  return queued && app.preparedDirective === queued ? [...app.playerOrders] : [];
};
