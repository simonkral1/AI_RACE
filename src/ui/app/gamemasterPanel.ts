import { type EventChoice, type EventDefinition } from '../../data/events.js';
import { type QuickActionType, injectGamemasterStyles, renderGamemasterPanel, updateGamemasterPanel } from '../GamemasterPanel.js';
import { withRequestTimeout } from './asyncUi.js';
import { app, gamemaster, gamemasterContainer } from './appState.js';
import { updateGamemasterModalState } from './modals.js';

// Gamemaster message handler
export const handleGamemasterMessage = async (message: string): Promise<void> => {
  // Add user message to history
  app.gamemasterChatHistory = [
    ...app.gamemasterChatHistory,
    { role: 'user' as const, content: message, timestamp: Date.now() },
  ];
  app.gamemasterLoading = true;
  renderGamemasterPanelUI();

  try {
    // Ask the gamemaster
    const response = await withRequestTimeout(gamemaster.askQuestion(message, app.state, app.playerFactionId));
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'assistant' as const, content: response, timestamp: Date.now() },
    ];
  } catch (error) {
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      {
        role: 'assistant' as const,
        content: '[AI Error] Analyst LLM request failed. Check proxy/model and retry.',
        timestamp: Date.now(),
      },
    ];
  }

  app.gamemasterLoading = false;
  renderGamemasterPanelUI();
};

// Gamemaster quick action handler
export const handleGamemasterQuickAction = async (action: QuickActionType): Promise<void> => {
  app.gamemasterLoading = true;
  renderGamemasterPanelUI();

  let response: string;

  try {
    switch (action) {
      case 'explain-safety':
        response = await withRequestTimeout(gamemaster.explainMechanics('safety'));
        app.gamemasterChatHistory = [
          ...app.gamemasterChatHistory,
          { role: 'user' as const, content: 'Explain safety mechanics', timestamp: Date.now() },
          { role: 'assistant' as const, content: response, timestamp: Date.now() },
        ];
        break;

      case 'explain-capability':
        response = await withRequestTimeout(gamemaster.explainMechanics('capability'));
        app.gamemasterChatHistory = [
          ...app.gamemasterChatHistory,
          { role: 'user' as const, content: 'Explain capability mechanics', timestamp: Date.now() },
          { role: 'assistant' as const, content: response, timestamp: Date.now() },
        ];
        break;

      case 'explain-actions':
        response = await withRequestTimeout(gamemaster.explainMechanics('actions'));
        app.gamemasterChatHistory = [
          ...app.gamemasterChatHistory,
          { role: 'user' as const, content: 'Explain available actions', timestamp: Date.now() },
          { role: 'assistant' as const, content: response, timestamp: Date.now() },
        ];
        break;

      case 'get-advice':
      case 'what-should-i-do':
        response = await withRequestTimeout(gamemaster.getStrategicAdvice(app.state, app.playerFactionId));
        app.gamemasterChatHistory = [
          ...app.gamemasterChatHistory,
          { role: 'user' as const, content: 'What should I do?', timestamp: Date.now() },
          { role: 'assistant' as const, content: response, timestamp: Date.now() },
        ];
        break;

      case 'get-summary':
        response = await withRequestTimeout(gamemaster.getGameSummary(app.state, app.playerFactionId));
        app.gamemasterChatHistory = [
          ...app.gamemasterChatHistory,
          { role: 'user' as const, content: 'Give me a game summary', timestamp: Date.now() },
          { role: 'assistant' as const, content: response, timestamp: Date.now() },
        ];
        break;

      default:
        response = 'Unknown action.';
    }
  } catch (error) {
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      {
        role: 'assistant' as const,
        content: '[AI Error] Analyst LLM request failed. Check proxy/model and retry.',
        timestamp: Date.now(),
      },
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
