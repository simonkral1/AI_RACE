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
    app.directiveInterpretationNote = 'Write your directive above. Advancing without one continues ongoing projects and the economy only.';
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

export const clearDirectiveQueue = (): void => {
  app.preparedDirective = '';
  app.directiveInterpretationPending = false;
  app.directiveInterpretationRequestKey += 1;
  app.lockedDirectives = [];
  app.directiveDraft = '';
  syncNarrativeDirective();
  updateLockedDirectiveNote();
};

export const findInvalidTargetedOrder = (orders: ActionChoice[]): ActionChoice | null =>
  orders.find((order) => TARGETED_ACTION_IDS.has(order.actionId) && !order.targetFactionId) ?? null;

export const prepareDirectivePlan = async (): Promise<void> => {
  const text = app.lockedDirectives.join(' | ').trim();
  const requestKey = ++app.directiveInterpretationRequestKey;
  app.preparedDirective = '';
  if (!text) { app.directiveInterpretationPending = false; updateLockedDirectiveNote(); hooks.render(app.state); return; }
  app.directiveInterpretationPending = true;
  app.directiveInterpretationNote = 'Interpreting your directive...';
  hooks.render(app.state);
  try {
    const interpretation = await withRequestTimeout(gamemaster.interpretDirectiveActions(
      text, app.state, app.playerFactionId, getPlayerAllowedActions(), getPlayerActionTargets(), ACTION_POINTS_PER_TURN,
    ));
    if (requestKey !== app.directiveInterpretationRequestKey) return;
    if (!interpretation || !interpretation.orders.length || interpretation.source === 'error') {
      app.directiveInterpretationSource = 'error';
      app.directiveInterpretationNote = interpretation?.note || '[AI Error] Unable to interpret directive. Revise your directive or retry.';
    } else {
      app.playerOrders = normalizeOrders(interpretation.orders);
      app.preparedDirective = text;
      app.directiveInterpretationSource = interpretation.source;
      app.directiveInterpretationNote = 'Your directive is prepared. Review the expected effects, or revise your wording before advancing.';
    }
  } catch {
    if (requestKey !== app.directiveInterpretationRequestKey) return;
    app.directiveInterpretationSource = 'error';
    app.directiveInterpretationNote = '[AI Error] Directive interpretation failed. Revise your directive or retry.';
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
  app.state.log.push(`Directive locked for planning: "${directive.substring(0, 90)}"`);
  void prepareDirectivePlan();
};

export const editLockedDirective = (index: number): void => {
  if (index < 0 || index >= app.lockedDirectives.length) return;
  app.directiveDraft = app.lockedDirectives[index];
  app.lockedDirectives = app.lockedDirectives.filter((_, i) => i !== index);
  syncNarrativeDirective();
  updateLockedDirectiveNote();
  app.state.log.push('Directive unlocked for editing.');
  void prepareDirectivePlan();
};

export const removeLockedDirective = (index: number): void => {
  if (index < 0 || index >= app.lockedDirectives.length) return;
  app.lockedDirectives = app.lockedDirectives.filter((_, i) => i !== index);
  syncNarrativeDirective();
  updateLockedDirectiveNote();
  app.state.log.push('Locked directive removed.');
  void prepareDirectivePlan();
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
