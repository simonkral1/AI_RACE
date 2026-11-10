import { AGREEMENT_TERMS, proposeAgreement, respondToAgreement, shouldAcceptAgreement, withdrawDeployment } from '../../core/campaign.js';
import { BranchId, GameState } from '../../core/types.js';
import { autosave } from '../saveManager.js';
import { getVisibleLog } from '../../core/intelligence.js';
import { renderExpandedCommandCenter } from '../components/ExpandedCommandCenter.js';
import { setResearchTarget } from '../../core/tech.js';
import { setPosture } from '../../core/posture.js';
import { renderEventPanel, renderFactions, renderFocusCard, renderHeader, renderLog, renderRaceStripPanel, renderVictoryTrackerUI, renderWorldMapPanel } from './panels.js';
import { appendFactionChatMessage, openFactionChatModal, renderCommsPanel } from './factionComms.js';
import { renderGamemasterPanelUI } from './gamemasterPanel.js';
import { renderEndgameOverlay } from './endgame.js';
import { app, commandCenterContainer, hooks } from './appState.js';
import { normalizeOrders } from './orders.js';
import { editLockedDirective, getPlayerAllowedActions, prepareDirectivePlan, readPlayerOrders, removeLockedDirective, submitDirective } from './directives.js';
import { toActionDossier } from './actionReview.js';
import { advance } from './turnFlow.js';
import { openActionReviewFlow, openGamemasterModal, openTechTreeModal } from './modals.js';

export const showRenderError = (err: unknown): void => {
  console.error('[AGI Race] Render error — state is autosaved, reload to continue:', err);
  if (!app.renderErrorBanner) {
    app.renderErrorBanner = document.createElement('div');
    app.renderErrorBanner.id = 'renderErrorBanner';
    app.renderErrorBanner.style.cssText = [
      'position:fixed',
      'top:0',
      'left:0',
      'right:0',
      'padding:10px 20px',
      'background:#8b2020',
      'color:#fff',
      'font-family:var(--mono,-apple-system,monospace)',
      'font-size:12px',
      'z-index:9000',
      'display:flex',
      'align-items:center',
      'justify-content:space-between',
    ].join(';');
    const msg = document.createElement('span');
    msg.textContent = 'Something broke rendering this turn — state is autosaved, reload to continue.';
    const dismiss = document.createElement('button');
    dismiss.textContent = 'Dismiss';
    dismiss.style.cssText = 'background:rgba(255,255,255,0.2);border:none;color:#fff;padding:4px 8px;cursor:pointer;font-size:12px;border-radius:2px';
    dismiss.onclick = () => { app.renderErrorBanner?.remove(); app.renderErrorBanner = null; };
    app.renderErrorBanner.appendChild(msg);
    app.renderErrorBanner.appendChild(dismiss);
  }
  // Always re-append in case it was removed
  if (!document.getElementById('renderErrorBanner')) {
    document.body.appendChild(app.renderErrorBanner);
  }
};

export const render = (state: GameState): void => {
  try {
    renderHeader(state);
    renderRaceStripPanel(state);
    renderFactions(state);
    renderWorldMapPanel(); // World map is the central screen
    renderCommandCenter(); // Command Center is now the main panel
    renderLog(state);
    renderFocusCard(state);
    renderVictoryTrackerUI(state);
    renderEventPanel();
    renderCommsPanel();
    renderGamemasterPanelUI();
    renderEndgameOverlay(state);

    // Update tech tree modal if open
    if (app.techTreeModalInstance?.isOpen()) {
      const faction = state.factions[app.playerFactionId];
      if (faction) {
        app.techTreeModalInstance.update(faction, {
          activeBranch: (app.activeBranch === 'all' ? 'capabilities' : app.activeBranch) as BranchId,
          selectedTechId: app.selectedTechId,
        });
      }
    }
  } catch (err) {
    showRenderError(err);
  }
};

// Render the Command Center
export const renderCommandCenter = (): void => {
  if (!commandCenterContainer) return;
  const normalizedOrders = normalizeOrders(app.playerOrders);
  app.playerOrders = normalizedOrders;
  const allowedActions = getPlayerAllowedActions();

  const focused = document.activeElement as HTMLTextAreaElement | null;
  const editingDirective = focused?.classList.contains('command-center__directive-input');
  const selection = editingDirective ? [focused!.selectionStart, focused!.selectionEnd] : null;
  const commandCenter = renderExpandedCommandCenter(
    {
      gameState: app.state,
      playerFactionId: app.playerFactionId,
      campaignStarted: app.campaignStarted,
      hasPendingEvent: !!app.pendingEvent,
      pendingEventCount: app.pendingEvent ? 1 : 0,
      directiveText: app.directiveDraft,
      fullLogEntries: getVisibleLog(app.state, app.playerFactionId),
      narrativeFeed: app.turnNarrativeFeed.slice(0, 10),
      actionDossier: toActionDossier(app.latestActionReviewItems),
      pendingActionReviewCount: app.pendingActionReviewItems.length,
      lockedDirectives: [...app.lockedDirectives],
      allowedActions,
      commsUnreadCount: app.factionCommsUnreadCount,
      playerOrders: readPlayerOrders(),
      planPending: app.directiveInterpretationPending,
      planNote: app.directiveInterpretationNote,
      busy: app.isAdvancing,
    },
    {
      onAdvanceTurn: () => {
        if (app.campaignStarted && !app.state.gameOver && !app.pendingEvent) {
          advance();
        }
      },
      onDirectiveSubmit: submitDirective,
      onDirectiveChange: (text) => { app.directiveDraft = text; },
      onRetryDirective: () => { void prepareDirectivePlan(); },
      onResearchGoal: (techId) => {
        if (app.isAdvancing || app.state.gameOver) return;
        const faction = app.state.factions[app.playerFactionId];
        // The tech's track decides which goal it replaces; a default goal always exists, so there is no clearing.
        if (techId) setResearchTarget(faction, techId);
        autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
        render(app.state);
      },
      onPostureChange: (posture) => {
        if (app.isAdvancing || app.state.gameOver) return;
        setPosture(app.state, app.playerFactionId, posture);
        autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
        render(app.state);
      },
      onAgreementOffer: (targetId, kind) => {
        if (app.isAdvancing || app.state.gameOver) return;
        const offer = proposeAgreement(app.state, app.playerFactionId, targetId, kind);
        if (offer) {
          const accepted = shouldAcceptAgreement(app.state, offer);
          respondToAgreement(app.state, offer.id, targetId, accepted);
          appendFactionChatMessage(targetId, { role: 'assistant', content: `${accepted ? 'We accept' : 'We decline'} your proposed agreement. ${AGREEMENT_TERMS[kind]}`, timestamp: Date.now() });
        }
        autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
        render(app.state);
      },
      onAgreementRespond: (id, accept) => {
        if (app.isAdvancing || app.state.gameOver) return;
        respondToAgreement(app.state, id, app.playerFactionId, accept);
        autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
        render(app.state);
      },
      onWithdrawDeployment: () => {
        if (app.isAdvancing || app.state.gameOver) return;
        withdrawDeployment(app.state, app.playerFactionId);
        render(app.state);
      },
      onEditLockedDirective: (index) => {
        editLockedDirective(index);
      },
      onRemoveLockedDirective: (index) => {
        removeLockedDirective(index);
      },
      onOpenTechTree: openTechTreeModal,
      onOpenGamemaster: openGamemasterModal,
      onOpenFactionChat: openFactionChatModal,
      onOpenActionReview: () => {
        const source = app.pendingActionReviewItems.length ? app.pendingActionReviewItems : app.latestActionReviewItems;
        if (!source.length) return;
        void openActionReviewFlow(source, app.pendingActionReviewItems.length > 0);
      },
      onEventClick: () => {
        if (app.pendingEvent && app.eventModalInstance && !app.eventModalInstance.isOpen()) {
          app.eventModalInstance.open(app.pendingEvent);
        }
      },
      onReset: () => {},
      onStats: () => {},
      onHelp: () => {},
      onSuggestedAction: (responseText: string) => {
        submitDirective(responseText);
      },
    }
  );

  commandCenterContainer.replaceChildren(commandCenter);
  if (editingDirective) {
    const input = commandCenter.querySelector<HTMLTextAreaElement>('.command-center__directive-input');
    input?.focus({ preventScroll: true });
    if (selection) input?.setSelectionRange(selection[0], selection[1]);
  }
};

export const bindCommandCenterAdvance = (): void => {
  if (commandCenterContainer) {
    commandCenterContainer.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest('.command-center__advance-btn') as HTMLElement;
      if (target && !target.hasAttribute('disabled')) {
        if (app.pendingEvent) {
          if (app.eventModalInstance && !app.eventModalInstance.isOpen()) {
            app.eventModalInstance.open(app.pendingEvent);
          }
        } else if (app.campaignStarted && !app.state.gameOver) {
          advance();
        }
      }
    });
  }
};

hooks.render = render;
hooks.renderCommandCenter = renderCommandCenter;
