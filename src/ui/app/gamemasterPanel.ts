import { type EventChoice, type EventDefinition } from '../../data/events.js';
import { type QuickActionType, injectGamemasterStyles, renderGamemasterPanel, updateGamemasterPanel } from '../GamemasterPanel.js';
import { withRequestTimeout } from './asyncUi.js';
import { app, gamemaster, gamemasterContainer, hooks } from './appState.js';
import { updateGamemasterModalState } from './modals.js';
import { ADVISOR_ID, rail } from '../rail/railState.js';
import type { ThreadMessage } from '../rail/types.js';
import { isGmUnavailableText } from '../../ai/gamemaster.js';

const ADVISOR_UNAVAILABLE = 'Your analyst did not answer. Check that the agent server is running, then retry.';
const QUICK_ACTION_FAILED = 'The analyst did not answer. Retry in a moment.';

/** Quarter each analyst message was first seen in; the history itself carries no quarter. */
const advisorTurns = new WeakMap<object, number>();

/** The analyst's side of Talk. Failed calls are not messages, so error entries are left out. */
export const getAdvisorThread = (): ThreadMessage[] =>
  app.gamemasterChatHistory
    .filter((message) => !isGmUnavailableText(message.content))
    .map((message) => {
      if (!advisorTurns.has(message)) advisorTurns.set(message, app.state.turn);
      return { role: message.role, content: message.content, timestamp: message.timestamp, turn: advisorTurns.get(message) };
    });

/** Ask the analyst from Talk. A failed call becomes an inline failure with Retry, never a message. */
export const askAdvisor = async (question: string, isRetry = false): Promise<void> => {
  if (!isRetry) {
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'user' as const, content: question, timestamp: Date.now() },
    ];
  }
  rail.failures.delete(ADVISOR_ID);
  rail.typing.add(ADVISOR_ID);
  hooks.renderCommandCenter?.();
  try {
    const response = await withRequestTimeout(gamemaster.askQuestion(question, app.state, app.playerFactionId));
    if (isGmUnavailableText(response?.trim())) throw new Error('analyst unavailable');
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'assistant' as const, content: response, timestamp: Date.now() },
    ];
  } catch {
    rail.failures.set(ADVISOR_ID, { message: ADVISOR_UNAVAILABLE, text: question });
  } finally {
    rail.typing.delete(ADVISOR_ID);
    hooks.renderCommandCenter?.();
  }
};

/**
 * Ask the analyst for text the Brief shows (opening briefing, quarter summary, event introduction). Never blocks
 * play: one automatic retry, then the Brief says the summary did not arrive and offers Retry (`app.analystRetries`).
 * No scripted text stands in for the analyst. `isStale` drops a result that belongs to an earlier quarter.
 */
export const requestAnalystText = async (
  kind: 'opening' | 'summary' | 'intro',
  call: () => Promise<string>,
  apply: (text: string) => void,
  options: { isStale?: () => boolean; keepTextOnFailure?: boolean } = {},
): Promise<void> => {
  app.analystRetries.delete(kind);
  app.analystFailed = app.analystRetries.size > 0;
  app.gamemasterLoading = true;
  renderGamemasterPanelUI();
  updateGamemasterModalState();
  hooks.renderCommandCenter?.();
  let text = '';
  for (let attempt = 0; attempt < 2 && !text; attempt += 1) {
    try {
      const reply = (await withRequestTimeout(call())).trim();
      text = isGmUnavailableText(reply) ? '' : reply;
    } catch {
      text = '';
    }
  }
  if (options.isStale?.()) return;
  if (text) {
    apply(text);
  } else {
    app.analystFailed = true;
    if (!options.keepTextOnFailure) app.gamemasterNarrative = '';
    app.analystRetries.set(kind, () => { void requestAnalystText(kind, call, apply, options); });
  }
  app.gamemasterLoading = false;
  renderGamemasterPanelUI();
  updateGamemasterModalState();
  hooks.render(app.state);
};

// Gamemaster message handler (kept for the legacy freeform panel)
export const handleGamemasterMessage = (message: string): Promise<void> => askAdvisor(message);

// Gamemaster quick action handler
export const handleGamemasterQuickAction = async (action: QuickActionType): Promise<void> => {
  app.gamemasterLoading = true;
  renderGamemasterPanelUI();

  const asked = async (label: string, run: () => Promise<string>): Promise<void> => {
    const response = await withRequestTimeout(run());
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'user' as const, content: label, timestamp: Date.now() },
      { role: 'assistant' as const, content: response, timestamp: Date.now() },
    ];
  };

  try {
    switch (action) {
      case 'explain-safety':
        await asked('Explain safety mechanics', () => gamemaster.explainMechanics('safety'));
        break;
      case 'explain-capability':
        await asked('Explain capability mechanics', () => gamemaster.explainMechanics('capability'));
        break;
      case 'explain-actions':
        await asked('Explain available actions', () => gamemaster.explainMechanics('actions'));
        break;
      case 'get-advice':
      case 'what-should-i-do':
        await asked('What should I do?', () => gamemaster.getStrategicAdvice(app.state, app.playerFactionId));
        break;
      case 'get-summary':
        await asked('Give me a game summary', () => gamemaster.getGameSummary(app.state, app.playerFactionId));
        break;
      default:
        break;
    }
  } catch {
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'assistant' as const, content: QUICK_ACTION_FAILED, timestamp: Date.now() },
    ];
  }

  app.gamemasterLoading = false;
  renderGamemasterPanelUI();
};

// Render the gamemaster panel
export const renderGamemasterPanelUI = (): void => {
  if (!gamemasterContainer) return;

  // Inject styles if not already done
  injectGamemasterStyles();

  if (!app.gamemasterPanelElement) {
    // First render - create the panel
    app.gamemasterPanelElement = renderGamemasterPanel({
      state: app.state,
      onSendMessage: handleGamemasterMessage,
      onQuickAction: handleGamemasterQuickAction,
      chatHistory: app.gamemasterChatHistory,
      currentNarrative: app.gamemasterNarrative || `Year ${app.state.year} Q${app.state.quarter}: The race for AGI intensifies...`,
      isLoading: app.gamemasterLoading,
      factionId: app.playerFactionId,
    });
    gamemasterContainer.replaceChildren(app.gamemasterPanelElement);
  } else {
    // Update existing panel
    updateGamemasterPanel(app.gamemasterPanelElement, {
      chatHistory: app.gamemasterChatHistory,
      currentNarrative: app.gamemasterNarrative || `Year ${app.state.year} Q${app.state.quarter}: The race for AGI intensifies...`,
      isLoading: app.gamemasterLoading,
      state: app.state,
    });
  }
};

// Update gamemaster narrative after events
export const updateGamemasterNarrative = async (event: EventDefinition, choice: EventChoice): Promise<void> => {
  try {
    app.gamemasterNarrative = await gamemaster.narrateEvent(event, choice);
    renderGamemasterPanelUI();
    updateGamemasterModalState();
  } catch {
    // Keep existing narrative on error
  }
};
