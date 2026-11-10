import { type ActionReviewItem, ActionReviewModal } from '../components/ActionReviewModal.js';
import { BranchId } from '../../core/types.js';
import { EXPANDED_COMMAND_CENTER_STYLES } from '../components/ExpandedCommandCenter.js';
import { EventModal } from '../components/EventModal.js';
import { type ChatMessage as GMChatMessage, type QuickActionType as GMQuickActionType, hideGamemasterModal, showGamemasterModal, updateGamemasterModal } from '../components/GamemasterModal.js';
import { INTRO_SEQUENCE_STYLES } from '../components/IntroSequence.js';
import { TECH_TREE } from '../../data/techTree.js';
import { TECH_TREE_MODAL_STYLES, TechTreeModal } from '../components/TechTreeModal.js';
import { autosave } from '../saveManager.js';
import { computeGlobalSafety } from '../../core/stats.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { purchaseTech, setResearchTarget } from '../../core/tech.js';
import { withRequestTimeout } from './asyncUi.js';
import { app, gamemaster, hooks } from './appState.js';

export const handleTechResearch = (techId: string): void => {
  if (app.isAdvancing || app.state.gameOver || app.pendingEvent) return;
  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return;
  const tech = TECH_TREE.find(entry => entry.id === techId);
  if (!tech) return;
  const campaign = ensureCampaignState(app.state).factions[app.playerFactionId];
  if (campaign.lastResearchPurchaseTurn !== app.state.turn && purchaseTech(faction, techId)) {
    campaign.lastResearchPurchaseTurn = app.state.turn;
    app.state.log.push(`${faction.name} unlocked ${tech.name}.`);
  } else if (setResearchTarget(faction, techId)) {
    app.state.log.push(`${faction.name} committed research to ${tech.name}; prerequisites and cost will be funded across quarters.`);
  } else {
    app.state.log.push('This technology is already owned or unavailable to your faction.');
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

// Open the Tech Tree modal
export const openTechTreeModal = (): void => {
  if (app.techTreeModalInstance?.isOpen()) return; // Already open

  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return;

  if (!app.techTreeModalInstance) {
    app.techTreeModalInstance = new TechTreeModal({
      onClose: closeTechTreeModal,
      onResearch: handleTechResearch,
    });
  }

  app.techTreeModalInstance.open(faction, {
    activeBranch: (app.activeBranch === 'all' ? 'capabilities' : app.activeBranch) as BranchId,
    selectedTechId: app.selectedTechId,
  });
};

// Close the Tech Tree modal
export const closeTechTreeModal = (): void => {
  if (app.techTreeModalInstance?.isOpen()) {
    app.techTreeModalInstance.close();
  }
};

// Toggle the Tech Tree modal
export const toggleTechTreeModal = (): void => {
  if (app.techTreeModalInstance?.isOpen()) {
    closeTechTreeModal();
  } else {
    openTechTreeModal();
  }
};

// Inject Command Center and Tech Tree Modal styles
export const injectCommandCenterStyles = (): void => {
  // Inject Intro Sequence styles
  if (!document.getElementById('intro-sequence-styles')) {
    const introStyle = document.createElement('style');
    introStyle.id = 'intro-sequence-styles';
    introStyle.textContent = INTRO_SEQUENCE_STYLES;
    document.head.appendChild(introStyle);
  }

  // Inject Tech Tree Modal styles
  if (!document.getElementById('tech-tree-modal-styles')) {
    const techTreeStyle = document.createElement('style');
    techTreeStyle.id = 'tech-tree-modal-styles';
    techTreeStyle.textContent = TECH_TREE_MODAL_STYLES;
    document.head.appendChild(techTreeStyle);
  }

  // Inject Expanded Command Center styles
  if (!document.getElementById('expanded-command-center-styles')) {
    const commandCenterStyle = document.createElement('style');
    commandCenterStyle.id = 'expanded-command-center-styles';
    commandCenterStyle.textContent = EXPANDED_COMMAND_CENTER_STYLES;
    document.head.appendChild(commandCenterStyle);
  }
};
