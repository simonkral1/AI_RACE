import { ACTIONS } from '../../data/actions.js';
import { ACTION_POINTS_PER_TURN } from '../../core/constants.js';
import { ActionChoice, ActionDefinition } from '../../core/types.js';
import { type DirectiveActionTarget } from '../../ai/gamemaster.js';
import { getAction } from '../../core/engine.js';
import { renderFreeformActions } from '../FreeformActions.js';
import { withRequestTimeout } from './asyncUi.js';
import { app, commandCenterContainer, gamemaster, hooks, ordersContainer } from './appState.js';
import { normalizeOrders } from './orders.js';
import { handleGamemasterMessage } from './gamemasterPanel.js';
import { rail } from '../rail/railState.js';
import { POSTURE_KEYS, setPosture } from '../../core/posture.js';
import type { Posture } from '../../core/types.js';
import type { AgreementOffer } from '../../ai/agentOffers.js';

/** What the player reads when the interpreter fails: what happened and what to do, never a raw error marker. */
export const INTERPRETER_FAILED = 'The interpreter did not return usable moves. Reword your orders or retry.';

/** Strip the client's error marker; a generic transport failure becomes the standard message. */
export const friendlyInterpretNote = (note: string | undefined): string => {
  const text = (note ?? '').replace(/^\[AI Error\]\s*/i, '').trim();
  if (!text || /unable to interpret|llm|connection|proxy|failed|timed out/i.test(text)) return INTERPRETER_FAILED;
  return text;
};

/** A posture the interpreter prepared, if the result carries one (`posture` is added by the agent package). */
const readPreparedPosture = (interpretation: object): Partial<Posture> | null => {
  const raw = (interpretation as { posture?: unknown }).posture;
  if (!raw || typeof raw !== 'object') return null;
  const out: Partial<Posture> = {};
  for (const key of POSTURE_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
};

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

export const clearDirectiveQueue = (): void => {
  preparedOffers = [];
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

export const prepareDirectivePlan = async (): Promise<void> => {
  const text = app.lockedDirectives.join(' | ').trim();
  const requestKey = ++app.directiveInterpretationRequestKey;
  app.preparedDirective = '';
  rail.preparedPosture = null;
  preparedOffers = [];
  if (!text) { app.directiveInterpretationPending = false; updateLockedDirectiveNote(); hooks.render(app.state); return; }
  app.directiveInterpretationPending = true;
  app.directiveInterpretationNote = 'Interpreting your orders...';
  hooks.render(app.state);
  try {
    const interpretation = await withRequestTimeout(gamemaster.interpretDirectiveActions(
      text, app.state, app.playerFactionId, getPlayerAllowedActions(), getPlayerActionTargets(), ACTION_POINTS_PER_TURN,
    ));
    if (requestKey !== app.directiveInterpretationRequestKey) return;
    const posture = interpretation ? readPreparedPosture(interpretation) : null;
    if (!interpretation || interpretation.source === 'error' || (!interpretation.orders.length && !posture && !interpretation.offers?.length)) {
      app.directiveInterpretationSource = 'error';
      app.directiveInterpretationNote = friendlyInterpretNote(interpretation?.note);
    } else {
      app.playerOrders = normalizeOrders(interpretation.orders);
      app.preparedDirective = text;
      rail.preparedPosture = posture;
      preparedOffers = interpretation.offers ?? [];
      app.directiveInterpretationSource = interpretation.source;
      app.directiveInterpretationNote = 'Your orders are prepared. Review the expected effects, or edit your wording before advancing.';
    }
  } catch {
    if (requestKey !== app.directiveInterpretationRequestKey) return;
    app.directiveInterpretationSource = 'error';
    app.directiveInterpretationNote = INTERPRETER_FAILED;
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
  app.state.log.push(`Orders sent for planning: "${directive.substring(0, 90)}"`);
  void prepareDirectivePlan();
};

export const editLockedDirective = (index: number): void => {
  if (index < 0 || index >= app.lockedDirectives.length) return;
  // The text goes back into the composer, ahead of anything already typed there.
  app.directiveDraft = [app.lockedDirectives[index], app.directiveDraft.trim()].filter(Boolean).join('\n');
  app.lockedDirectives = app.lockedDirectives.filter((_, i) => i !== index);
  syncNarrativeDirective();
  updateLockedDirectiveNote();
  app.state.log.push('Orders moved back to the composer for editing.');
  void prepareDirectivePlan();
};

export const removeLockedDirective = (index: number): void => {
  if (index < 0 || index >= app.lockedDirectives.length) return;
  app.lockedDirectives = app.lockedDirectives.filter((_, i) => i !== index);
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
