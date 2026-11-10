import { type ActionReviewItem, ActionReviewModal } from '../components/ActionReviewModal.js';
import { BranchId } from '../../core/types.js';
import { EXPANDED_COMMAND_CENTER_STYLES } from '../components/ExpandedCommandCenter.js';
import { EventModal } from '../components/EventModal.js';
import { type ChatMessage as GMChatMessage, type QuickActionType as GMQuickActionType, hideGamemasterModal, showGamemasterModal, updateGamemasterModal } from '../components/GamemasterModal.js';
import { TECH_TREE } from '../../data/techTree.js';
import { ResearchBoard } from '../components/ResearchBoard.js';
import { OPEN_RESEARCH_EVENT } from '../research/status.js';
import { autosave } from '../saveManager.js';
import { computeGlobalSafety } from '../../core/stats.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { chooseResearch } from '../../core/researchChoice.js';
import { withRequestTimeout } from './asyncUi.js';
import { app, gamemaster, hooks } from './appState.js';

/** Set the player's research goal from the tech tree; the quarterly turn funds the route to it. */
export const handleResearchGoal = (techId: string): void => {
  if (app.isAdvancing || app.state.gameOver || app.pendingEvent) return;
  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return;
  const tech = TECH_TREE.find(entry => entry.id === techId);
  if (!tech) return;
  if (chooseResearch(app.state, faction.id, techId).ok) {
    app.state.log.push(`${faction.name} started researching ${tech.name}; it completes at the end of the quarter in which the pool covers its cost.`);
  } else {
    app.state.log.push('This research cannot be started now: it is owned, closed, locked behind another bet, or your track is busy.');
  }
  app.state.globalSafety = computeGlobalSafety(app.state);
  autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
  hooks.render(app.state);
};

// Initialize event modal
export const initEventModal = (): void => {
  if (app.eventModalInstance) return;

  app.eventModalInstance = new EventModal({
    onChoice: (choiceId: string) => {
      if (!app.pendingEvent) return;
      hooks.resolveEventChoice(choiceId);
    },
  });
};

export const initActionReviewModal = (): void => {
  if (app.actionReviewModalInstance) return;
  app.actionReviewModalInstance = new ActionReviewModal();
};

export const openActionReviewFlow = async (
  items: ActionReviewItem[],
  consumePending: boolean,
): Promise<void> => {
  if (!items.length) return;
  initActionReviewModal();

  await new Promise<void>((resolve) => {
    app.actionReviewModalInstance?.open({
      items,
      onComplete: () => {
        if (consumePending) {
          app.pendingActionReviewItems = [];
        }
        hooks.render(app.state);
        resolve();
      },
    });
  });
};

// Open the Gamemaster modal
export const openGamemasterModal = (): void => {
  if (app.gamemasterModalOverlay) return; // Already open

  app.gamemasterModalOverlay = showGamemasterModal({
    state: app.state,
    chatHistory: app.gamemasterChatHistory as GMChatMessage[],
    isLoading: app.gamemasterLoading,
    factionId: app.playerFactionId,
    onSendMessage: async (message: string) => {
      // Add user message to history
      app.gamemasterChatHistory.push({ role: 'user', content: message, timestamp: Date.now() });
      app.gamemasterLoading = true;
      updateGamemasterModalState();

      try {
        // Get response from gamemaster using askQuestion
        const response = await withRequestTimeout(gamemaster.askQuestion(message, app.state, app.playerFactionId));
        app.gamemasterChatHistory.push({ role: 'assistant', content: response, timestamp: Date.now() });
      } catch (error) {
        app.gamemasterChatHistory.push({
          role: 'assistant',
          content: '[AI Error] Analyst LLM request failed. Check proxy/model and retry.',
          timestamp: Date.now(),
        });
      }

      app.gamemasterLoading = false;
      updateGamemasterModalState();
    },
    onQuickAction: async (action: GMQuickActionType) => {
      app.gamemasterLoading = true;
      updateGamemasterModalState();

      try {
        let response: string;
        switch (action) {
          case 'what-should-i-do':
            app.gamemasterChatHistory.push({ role: 'user', content: 'What should I focus on this turn?', timestamp: Date.now() });
            response = await withRequestTimeout(gamemaster.getStrategicAdvice(app.state, app.playerFactionId));
            break;
          case 'explain-safety':
            app.gamemasterChatHistory.push({ role: 'user', content: 'Explain how safety works in this game.', timestamp: Date.now() });
            response = await withRequestTimeout(gamemaster.explainMechanics('safety'));
            break;
          case 'explain-capability':
            app.gamemasterChatHistory.push({ role: 'user', content: 'Explain how capability progression works.', timestamp: Date.now() });
            response = await withRequestTimeout(gamemaster.explainMechanics('capability'));
            break;
          case 'get-summary':
            app.gamemasterChatHistory.push({ role: 'user', content: 'Give me a summary of the current game state.', timestamp: Date.now() });
            response = await withRequestTimeout(gamemaster.getGameSummary(app.state, app.playerFactionId));
            break;
          default:
            response = 'I do not understand that request.';
        }
        app.gamemasterChatHistory.push({ role: 'assistant', content: response, timestamp: Date.now() });
      } catch (error) {
        app.gamemasterChatHistory.push({
          role: 'assistant',
          content: '[AI Error] Analyst LLM request failed. Check proxy/model and retry.',
          timestamp: Date.now(),
        });
      }

      app.gamemasterLoading = false;
      updateGamemasterModalState();
    },
    onClose: () => {
      closeGamemasterModal();
    },
  });
};

// Close the Gamemaster modal
export const closeGamemasterModal = (): void => {
  if (app.gamemasterModalOverlay) {
    hideGamemasterModal(app.gamemasterModalOverlay);
    app.gamemasterModalOverlay = null;
  }
};

// Update the Gamemaster modal with current state
export const updateGamemasterModalState = (): void => {
  if (app.gamemasterModalOverlay) {
    updateGamemasterModal(app.gamemasterModalOverlay, {
      chatHistory: app.gamemasterChatHistory as GMChatMessage[],
      isLoading: app.gamemasterLoading,
      state: app.state,
    });
  }
};

// Open the research board (the full-screen replacement for the old tech tree)
export const openTechTreeModal = (): void => {
  if (app.techTreeModalInstance?.isOpen()) return; // Already open

  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return;

  if (!app.techTreeModalInstance) {
    app.techTreeModalInstance = new ResearchBoard({
      onClose: closeTechTreeModal,
      getState: () => app.state,
      onChanged: () => {
        autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
        hooks.render(app.state);
      },
    });
  }

  app.techTreeModalInstance.open(faction);
};

// Close the research board
export const closeTechTreeModal = (): void => {
  if (app.techTreeModalInstance?.isOpen()) {
    app.techTreeModalInstance.close();
  }
};

// Toggle the research board
export const toggleTechTreeModal = (): void => {
  if (app.techTreeModalInstance?.isOpen()) {
    closeTechTreeModal();
  } else {
    openTechTreeModal();
  }
};

// Widgets and prompts ask for the board through this event.
if (typeof window !== 'undefined') window.addEventListener(OPEN_RESEARCH_EVENT, () => openTechTreeModal());

// Inject Command Center and Tech Tree Modal styles
export const injectCommandCenterStyles = (): void => {
  // Inject Expanded Command Center styles
  if (!document.getElementById('expanded-command-center-styles')) {
    const commandCenterStyle = document.createElement('style');
    commandCenterStyle.id = 'expanded-command-center-styles';
    commandCenterStyle.textContent = EXPANDED_COMMAND_CENTER_STYLES;
    document.head.appendChild(commandCenterStyle);
  }
};
