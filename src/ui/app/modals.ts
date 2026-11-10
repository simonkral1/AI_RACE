import { type ActionReviewItem, ActionReviewModal } from '../components/ActionReviewModal.js';
import { BranchId } from '../../core/types.js';
import { EventModal } from '../components/EventModal.js';
import { TECH_TREE } from '../../data/techTree.js';
import { TechTreeModal } from '../components/TechTreeModal.js';
import { autosave } from '../saveManager.js';
import { computeGlobalSafety } from '../../core/stats.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { setResearchTarget } from '../../core/tech.js';
import { app, hooks } from './appState.js';

/** Set the player's research goal from the tech tree; the quarterly turn funds the route to it. */
export const handleResearchGoal = (techId: string): void => {
  if (app.isAdvancing || app.state.gameOver || app.pendingEvent) return;
  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return;
  const tech = TECH_TREE.find(entry => entry.id === techId);
  if (!tech) return;
  if (setResearchTarget(faction, techId)) {
    app.state.log.push(`${faction.name} set ${tech.name} as the research goal; prerequisites and cost will be funded across quarters.`);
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

// Open the Tech Tree modal
export const openTechTreeModal = (): void => {
  if (app.techTreeModalInstance?.isOpen()) return; // Already open

  const faction = app.state.factions[app.playerFactionId];
  if (!faction) return;

  if (!app.techTreeModalInstance) {
    app.techTreeModalInstance = new TechTreeModal({
      onClose: closeTechTreeModal,
      onSetGoal: handleResearchGoal,
      getState: () => app.state,
    });
  }

  app.techTreeModalInstance.open(faction, { selectedTechId: app.selectedTechId });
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


/**
 * The analyst no longer has a pop-up: Talk shows it. The turn flow still calls this when the analyst summary or an
 * event introduction arrives, so it refreshes the command rail (Brief streams the new text in).
 */
export const updateGamemasterModalState = (): void => {
  hooks.renderCommandCenter?.();
};
