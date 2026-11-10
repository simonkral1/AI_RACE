import { IntroSequence } from '../components/IntroSequence.js';
import { clearAutosave, probeAutosave } from '../saveManager.js';
import { createInitialState } from '../../core/state.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { installTutorialReplay, maybeStartTutorial } from '../tutorial.js';
import { injectFactionChatModalStyles } from '../components/FactionChatModal.js';
import { injectGamemasterModalStyles } from '../components/GamemasterModal.js';
import { loadFromLocalStorage } from '../../core/persistence.js';
import { mulberry32 } from '../../core/utils.js';
import { newAgentGame } from '../../ai/agentClient.js';
import { recordGameStart } from '../statistics.js';
import { resetWorldMapView } from '../components/WorldMapCanvas.js';
import { grantPlayerStartingResearch, normalizeResearchForAllFactions } from './playerSetup.js';
import { clearDirectiveQueue, renderPlayerControls, resetPlayerOrdersForFaction, setActiveOrderRow, updateLockedDirectiveNote } from './directives.js';
import { app, autoStart, endgameOverlay, factionChatHistory, gamemaster, hooks, lastInboundTurnByFaction, ordersContainer, startOverlay } from './appState.js';
import { hideEndgameOverlay } from './endgame.js';
import { closeFactionChatModal, ensureSelectedChatFaction, updateFactionChatModalState } from './factionComms.js';
import { setTurnAdvanceLoading, withRequestTimeout } from './asyncUi.js';
import { renderGamemasterPanelUI } from './gamemasterPanel.js';
import { initEventModal, injectCommandCenterStyles, updateGamemasterModalState } from './modals.js';
import { bindGearMenu, handleKeyboardShortcuts } from './shortcuts.js';
import { initTheme, installDebugHooks } from './debugHooks.js';
import { bindCommandCenterAdvance } from './render.js';

export const reset = (): void => {
  app.seed += 7;
  app.rng = mulberry32(app.seed);
  app.state = createInitialState();
  app.playerFactionId = 'us_lab_a';
  app.focusFactionId = app.playerFactionId;
  grantPlayerStartingResearch();
  normalizeResearchForAllFactions();
  if (autoStart) {
    app.campaignStarted = true;
    startOverlay?.classList.add('is-hidden');
  } else {
    app.campaignStarted = false;
    startOverlay?.classList.remove('is-hidden');
  }
  hideEndgameOverlay();
  app.selectedTechId = null;
  app.directiveInterpretationRequestKey += 1;
  app.directiveInterpretationPending = false;
  resetPlayerOrdersForFaction();
  clearDirectiveQueue();
  app.pendingEvent = null;
  app.pendingEventChoices.clear();
  app.selectedMapFactionId = null;
  app.latestNegotiations = [];
  resetWorldMapView();
  newAgentGame(); // fresh persistent-agent sessions for all factions
  app.eventHistory = [];
  app.commsFeed = [];
  factionChatHistory.clear();
  app.factionChatLoading = false;
  app.factionCommsUnreadCount = 0;
  lastInboundTurnByFaction.clear();
  closeFactionChatModal();
  app.turnNarrativeFeed = [];
  app.latestActionReviewItems = [];
  app.pendingActionReviewItems = [];
  app.actionReviewGenerationKey += 1;
  app.actionReviewModalInstance?.close(false);
  setTurnAdvanceLoading(false);
  app.gamemasterChatHistory = [];
  app.gamemasterNarrative = '';
  app.gamemasterLoading = false;
  app.gamemasterPanelElement = null;
  gamemaster.clearHistory();
  app.activeBranch = 'capabilities';
  app.activeOrderIndex = 0;
  renderPlayerControls();
  renderStartOverlay();
  hooks.render(app.state);
};

// Bind player faction selector change handler
export const bindPlayerFactionHandler = () => {
  ordersContainer?.addEventListener('change', (event) => {
    const target = event.target as HTMLElement;
    if (target.id === 'playerFaction') {
      const value = (target as HTMLSelectElement).value;
      app.playerFactionId = value || app.playerFactionId;
      app.focusFactionId = app.playerFactionId;
      app.directiveInterpretationRequestKey += 1;
      app.directiveInterpretationPending = false;
      resetPlayerOrdersForFaction();
      clearDirectiveQueue();
      ensureSelectedChatFaction();
      updateFactionChatModalState();
      renderPlayerControls();
      hooks.render(app.state);
    }
  });
};

export const startCampaign = async (): Promise<void> => {
  // Starting a fresh campaign — discard any stale autosave so it cannot
  // surface on the next boot as a "Continue campaign" prompt.
  clearAutosave();
  app.campaignStarted = true;
  ensureSelectedChatFaction();
  app.directiveInterpretationRequestKey += 1;
  app.directiveInterpretationPending = false;
  resetPlayerOrdersForFaction();
  grantPlayerStartingResearch();
  normalizeResearchForAllFactions();
  app.introSequenceInstance?.close();
  startOverlay?.classList.add('is-hidden');
  hideEndgameOverlay();
  setActiveOrderRow(0);
  renderPlayerControls();
  hooks.render(app.state);

  // Record game start for statistics
  recordGameStart(app.playerFactionId);

  // First-run tutorial: starts now, runs beside the game, and never waits for the analyst.
  maybeStartTutorial();

  // Generate opening briefing from the analyst
  app.gamemasterLoading = true;
  renderGamemasterPanelUI();
  updateGamemasterModalState();
  try {
    const openingNarration = await withRequestTimeout(
      gamemaster.generateOpeningNarration(app.state, app.playerFactionId),
    );
    app.gamemasterNarrative = openingNarration;
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'assistant' as const, content: openingNarration, timestamp: Date.now() },
    ];
  } catch {
    app.gamemasterNarrative = `The year is ${app.state.year}. The race for AGI has begun. Choose your path wisely.`;
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'assistant' as const, content: app.gamemasterNarrative, timestamp: Date.now() },
    ];
  }
  app.gamemasterLoading = false;
  renderGamemasterPanelUI();
  updateGamemasterModalState();
};

/**
 * Resume a campaign from the autosave slot.
 * Restores GameState, playerFactionId, and eventHistory.
 * On any failure falls through to the normal new-campaign flow.
 */
export const resumeCampaign = async (): Promise<void> => {
  const probe = probeAutosave();
  if (!probe.exists) {
    // Nothing to resume — fall through to normal start
    renderStartOverlay();
    return;
  }

  const loadFromLocalStorage_fn = loadFromLocalStorage;
  const restoredState = loadFromLocalStorage_fn('autosave');

  if (!restoredState) {
    // Save was bad/incompatible — already cleared by loadFromLocalStorage
    renderStartOverlay();
    return;
  }

  // Restore session variables
  app.state = restoredState;
  ensureCampaignState(app.state);
  if (probe.playerFactionId && app.state.factions[probe.playerFactionId]) {
    app.playerFactionId = probe.playerFactionId;
    app.focusFactionId = app.playerFactionId;
  }
  if (probe.eventHistory) {
    app.eventHistory = probe.eventHistory;
  }

  normalizeResearchForAllFactions();
  app.pendingEvent = app.state.eventState?.pending?.[app.playerFactionId] ?? null;

  // Enter campaign mode directly
  app.campaignStarted = true;
  app.introSequenceInstance?.close();
  startOverlay?.classList.add('is-hidden');
  endgameOverlay?.classList.add('is-hidden');
  ensureSelectedChatFaction();
  app.directiveInterpretationRequestKey += 1;
  app.directiveInterpretationPending = false;
  resetPlayerOrdersForFaction();
  setActiveOrderRow(0);
  renderPlayerControls();
  hooks.render(app.state);

  recordGameStart(app.playerFactionId);

  app.gamemasterLoading = true;
  renderGamemasterPanelUI();
  updateGamemasterModalState();
  try {
    const resumeNarration = await withRequestTimeout(
      gamemaster.generateOpeningNarration(app.state, app.playerFactionId),
    );
    app.gamemasterNarrative = resumeNarration;
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'assistant' as const, content: resumeNarration, timestamp: Date.now() },
    ];
  } catch {
    app.gamemasterNarrative = `Welcome back. The year is ${app.state.year} Q${app.state.quarter}. The race continues.`;
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'assistant' as const, content: app.gamemasterNarrative, timestamp: Date.now() },
    ];
  }
  app.gamemasterLoading = false;
  renderGamemasterPanelUI();
  updateGamemasterModalState();
};

export const renderStartOverlay = () => {
  if (!startOverlay) return;
  if (autoStart) {
    app.campaignStarted = true;
    startOverlay.classList.add('is-hidden');
    hideEndgameOverlay();
    return;
  }

  // Check for a valid autosave to offer "Continue campaign"
  const probe = probeAutosave();
  const hasContinue = probe.exists && !!probe.meta && probe.meta.turn > 0;

  if (!app.introSequenceInstance) {
    app.introSequenceInstance = new IntroSequence(startOverlay, {
      onComplete: (selectedFactionId: string) => {
        app.playerFactionId = selectedFactionId;
        app.focusFactionId = selectedFactionId;
        void startCampaign();
      },
      onSkip: () => {},
    });
  }

  app.campaignStarted = false;
  hideEndgameOverlay();
  startOverlay.classList.remove('is-hidden');

  // Inject a "Continue campaign" button at the top of the start overlay when
  // a valid autosave is present, above the intro sequence content.
  const existingContinue = startOverlay.querySelector('#continueOverlay');
  if (hasContinue && !existingContinue) {
    const meta = probe.meta!;
    const savedAt = new Date(meta.savedAt).toLocaleString();
    const continueEl = document.createElement('div');
    continueEl.id = 'continueOverlay';
    continueEl.className = 'continue-overlay';
    continueEl.innerHTML = `
      <div class="continue-card">
        <div class="continue-card__label">Campaign in progress</div>
        <div class="continue-card__meta">${meta.year} Q${meta.quarter} &mdash; Turn ${meta.turn}</div>
        <div class="continue-card__date">Last saved ${savedAt}</div>
        <div class="continue-card__actions">
          <button class="continue-card__btn continue-card__btn--resume" id="continueResumeBtn">Continue campaign</button>
          <button class="continue-card__btn continue-card__btn--new" id="continueNewBtn">New campaign</button>
        </div>
      </div>
    `;
    startOverlay.prepend(continueEl);

    startOverlay.querySelector('#continueResumeBtn')?.addEventListener('click', () => {
      continueEl.remove();
      void resumeCampaign();
    });

    startOverlay.querySelector('#continueNewBtn')?.addEventListener('click', () => {
      clearAutosave();
      continueEl.remove();
      app.introSequenceInstance!.open({ showBriefing: IntroSequence.shouldShow() });
    });

    // Show the continue card; keep the intro sequence hidden until "New campaign"
    return;
  } else if (!hasContinue) {
    existingContinue?.remove();
  }

  app.introSequenceInstance.open({
    showBriefing: IntroSequence.shouldShow(),
  });
};

export const bootApp = (): void => {
  grantPlayerStartingResearch();
  normalizeResearchForAllFactions();
  updateLockedDirectiveNote();
  bindCommandCenterAdvance();
  document.addEventListener('keydown', handleKeyboardShortcuts);
  installDebugHooks();
  initTheme();
  bindGearMenu();
  installTutorialReplay();
  injectGamemasterModalStyles();
  injectFactionChatModalStyles();
  injectCommandCenterStyles();
  initEventModal();
  bindPlayerFactionHandler();
  const bootNotice = document.getElementById('bootNotice');
  if (bootNotice) bootNotice.hidden = true;
  document.querySelectorAll('[data-js-hidden]').forEach(el => {
    el.removeAttribute('data-js-hidden');
  });
  renderStartOverlay();
  renderPlayerControls();
  hooks.render(app.state);
};

hooks.reset = reset;
