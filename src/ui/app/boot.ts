import { IntroSequence } from '../components/IntroSequence.js';
import { clearAutosave, probeAutosave } from '../saveManager.js';
import { createInitialState } from '../../core/state.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { installTutorialReplay, maybeStartTutorial } from '../tutorial.js';
import { loadFromLocalStorage } from '../../core/persistence.js';
import { mulberry32 } from '../../core/utils.js';
import { checkAgentServer, getAgentGameId, newAgentGame, warmAgents } from '../../ai/agentClient.js';
import { agentsEnabled } from '../../ai/agentRetry.js';
import '../styles/agents.css';
import { clearAgentWaits } from '../components/AgentWait.js';
import { recordGameStart } from '../statistics.js';
import { resetWorldMapView } from '../components/WorldMapCanvas.js';
import { grantPlayerStartingResearch, normalizeResearchForAllFactions } from './playerSetup.js';
import { clearDirectiveQueue, renderPlayerControls, resetPlayerOrdersForFaction, setActiveOrderRow, updateLockedDirectiveNote } from './directives.js';
import { app, autoStart, endgameOverlay, factionChatHistory, gamemaster, hooks, lastInboundTurnByFaction, ordersContainer, startOverlay } from './appState.js';
import { hideEndgameOverlay } from './endgame.js';
import { ensureSelectedChatFaction, updateFactionChatModalState } from './factionComms.js';
import { resetRailState } from '../rail/railState.js';
import { clearRegionThreads } from '../../ai/regionTalk.js';
import { resetRegionLife } from './regionLife.js';
import { resetRegionVoice } from './regionComms.js';
import { setTurnAdvanceLoading } from './asyncUi.js';
import { renderGamemasterPanelUI, requestAnalystText } from './gamemasterPanel.js';
import { initEventModal, updateGamemasterModalState } from './modals.js';
import { bindGearMenu, handleKeyboardShortcuts } from './shortcuts.js';
import { initTheme, installDebugHooks } from './debugHooks.js';
import { bindCommandCenterAdvance } from './render.js';
import { initAudioWiring } from '../audio/wiring.js';
import { initMusic } from '../audio/musicBoot.js';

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
  clearRegionThreads();
  resetRegionLife();
  resetRegionVoice();
  app.factionChatLoading = false;
  app.factionCommsUnreadCount = 0;
  lastInboundTurnByFaction.clear();
  resetRailState();
  app.turnNarrativeFeed = [];
  app.latestActionReviewItems = [];
  app.pendingActionReviewItems = [];
  app.actionReviewGenerationKey += 1;
  app.actionReviewModalInstance?.close(false);
  setTurnAdvanceLoading(false);
  app.gamemasterChatHistory = [];
  app.gamemasterNarrative = '';
  app.gamemasterLoading = false;
  app.analystFailed = false;
  app.analystRetries.clear();
  clearAgentWaits();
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

const CONNECT_NOTICE_ID = 'agentConnectNotice';

const removeConnectNotice = (): void => {
  document.getElementById(CONNECT_NOTICE_ID)?.remove();
};

/**
 * Connection check before a campaign starts (new or resumed). Every faction other than yours is a Claude agent
 * on the agent server, so a game cannot be played without it. Returns true when it is reachable. Otherwise the
 * start screen says so and offers Retry, which runs `onReady` once the server answers. Skipped under
 * `?no_llm=1` and `?autostart=1` (test tooling).
 */
export const ensureAgentsReachable = async (onReady: () => void): Promise<boolean> => {
  if (!agentsEnabled() || autoStart) return true;
  const result = await checkAgentServer();
  if (result.ok) {
    removeConnectNotice();
    return true;
  }
  removeConnectNotice();
  const notice = document.createElement('div');
  notice.id = CONNECT_NOTICE_ID;
  notice.className = 'agent-connect';
  notice.setAttribute('role', 'alertdialog');
  notice.setAttribute('aria-label', 'Agent server unreachable');
  notice.innerHTML = `
    <div class="agent-connect__card">
      <h2 class="agent-connect__title">The agent server is not reachable</h2>
      <p class="agent-connect__text">Every rival in AGI Race is played by a Claude agent, so the campaign cannot start without it (${result.reason}). Start the agent server with <code>npm run agent-server</code>, then retry.</p>
      <button type="button" class="agent-connect__btn" id="agentConnectRetry">Retry</button>
    </div>
  `;
  document.body.appendChild(notice);
  startOverlay?.classList.add('is-hidden');
  const retry = notice.querySelector('#agentConnectRetry') as HTMLButtonElement;
  retry.addEventListener('click', () => {
    retry.disabled = true;
    retry.textContent = 'Checking...';
    void ensureAgentsReachable(onReady).then((ok) => { if (ok) onReady(); });
  });
  retry.focus();
  return false;
};

/** Start the AI factions' warm processes (the player's own faction has no agent). */
const warmOpponents = (): void => {
  void warmAgents(getAgentGameId(), Object.keys(app.state.factions).filter((id) => id !== app.playerFactionId));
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

  warmOpponents();
  // Opening briefing from the analyst. If it does not arrive the Brief says so and offers Retry.
  await requestAnalystText(
    'opening',
    () => gamemaster.generateOpeningNarration(app.state, app.playerFactionId),
    (openingNarration) => {
      app.gamemasterNarrative = openingNarration;
      app.gamemasterChatHistory = [
        ...app.gamemasterChatHistory,
        { role: 'assistant' as const, content: openingNarration, timestamp: Date.now() },
      ];
    },
  );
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

  warmOpponents();
  await requestAnalystText(
    'opening',
    () => gamemaster.generateOpeningNarration(app.state, app.playerFactionId),
    (resumeNarration) => {
      app.gamemasterNarrative = resumeNarration;
      app.gamemasterChatHistory = [
        ...app.gamemasterChatHistory,
        { role: 'assistant' as const, content: resumeNarration, timestamp: Date.now() },
      ];
    },
  );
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
        const begin = (): void => { void startCampaign(); };
        void ensureAgentsReachable(begin).then((ok) => { if (ok) begin(); });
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
      const resume = (): void => { void resumeCampaign(); };
      void ensureAgentsReachable(resume).then((ok) => {
        if (!ok) return;
        continueEl.remove();
        resume();
      });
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
  initAudioWiring();
  initMusic();
  installTutorialReplay();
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
