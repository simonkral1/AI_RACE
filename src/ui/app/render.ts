import { withdrawDeployment } from '../../core/campaign.js';
import { BranchId, GameState } from '../../core/types.js';
import { autosave } from '../saveManager.js';
import { getVisibleLog } from '../../core/intelligence.js';
import { renderExpandedCommandCenter } from '../components/ExpandedCommandCenter.js';
import type { CampaignPanelCallbacks } from '../components/CampaignPanel.js';
import { setResearchTarget } from '../../core/tech.js';
import { limitedPosture, setPosture } from '../../core/posture.js';
import { renderEventPanel, renderFactions, renderFocusCard, renderHeader, renderLog, renderRaceStripPanel, renderVictoryTrackerUI, renderWorldMapPanel } from './panels.js';
import { buildContacts, buildTalkView, markThreadSeen, openTalk, renderCommsPanel, respondToOffer, retryTalk, selectContact, sendTalkMessage, talkBadge } from './factionComms.js';
import { renderGamemasterPanelUI } from './gamemasterPanel.js';
import { renderEndgameOverlay } from './endgame.js';
import { app, commandCenterContainer, hooks } from './appState.js';
import { normalizeOrders } from './orders.js';
import { commitPreparedPosture, editLockedDirective, focusDirective, prepareDirectivePlan, readPlayerOrders, removeLockedDirective, submitDirective } from './directives.js';
import { advance } from './turnFlow.js';
import { openActionReviewFlow, openTechTreeModal } from './modals.js';
import { rail, type RailTab } from '../rail/railState.js';
import { orderSuggestions } from '../rail/suggestions.js';
import { briefNarrativeText, buildBrief, type BriefDecision } from '../rail/briefModel.js';
import { readPendingResearchChoices } from '../rail/research.js';
import { renderLaunchWindowCard } from '../components/LaunchWindow.js';
import { buildWindowBoard } from '../launch/windowModel.js';
import { syncLaunchUi } from '../launch/sync.js';
import { renderBannerSlot, renderBeatSlot } from '../launch/mount.js';
import { syncAudioWithGame } from '../audio/wiring.js';
import { installLaunchTestHooks } from '../launch/testHooks.js';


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
    syncLaunchUi(state);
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
    renderBannerSlot(state, openLaunchWindow);
    renderBeatSlot(state);
    syncAudioWithGame();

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

/** Move the rail to a tab and redraw it. */
const selectTab = (tab: RailTab): void => {
  rail.tab = tab;
  renderCommandCenter();
};

/** Put text in the orders composer (after anything already there) and focus it. */
const prefillOrders = (text: string): void => {
  app.directiveDraft = app.directiveDraft.trim() ? `${app.directiveDraft.trim()}\n${text}` : text;
  rail.tab = 'orders';
  renderCommandCenter();
  focusDirective();
};

/** From the banner: open the Brief tab at the launch-window card. */
const openLaunchWindow = (): void => {
  selectTab('brief');
  document.getElementById('launchWindowCard')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
};

const goFromBrief =(go: BriefDecision['go']): void => {
  switch (go.to) {
    case 'talk':
      openTalk(go.contactId);
      break;
    case 'orders':
      if (go.prefill) prefillOrders(go.prefill);
      else selectTab('orders');
      break;
    case 'standing':
      selectTab('standing');
      break;
    case 'research':
      openTechTreeModal();
      break;
  }
};

const openActionReview = (): void => {
  const source = app.pendingActionReviewItems.length ? app.pendingActionReviewItems : app.latestActionReviewItems;
  if (!source.length) return;
  void openActionReviewFlow(source, app.pendingActionReviewItems.length > 0);
};

const persist = (): void => autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });

const standingCallbacks = (): CampaignPanelCallbacks => ({
  onResearchGoal: (techId) => {
    if (app.isAdvancing || app.state.gameOver) return;
    const faction = app.state.factions[app.playerFactionId];
    // The tech's track decides which goal it replaces; a default goal always exists, so there is no clearing.
    if (techId) setResearchTarget(faction, techId);
    persist();
    render(app.state);
  },
  onPostureChange: (posture) => {
    if (app.isAdvancing || app.state.gameOver) return;
    setPosture(app.state, app.playerFactionId, posture);
    persist();
    render(app.state);
  },
  onWithdrawDeployment: () => {
    if (app.isAdvancing || app.state.gameOver) return;
    withdrawDeployment(app.state, app.playerFactionId);
    render(app.state);
  },
});

/** Remember where the player was in the old rail so the new one can put them back. */
const captureRailPosition = (container: HTMLElement): { focusKey: string | null; selection: [number | null, number | null] | null } => {
  const oldScroll = container.querySelector<HTMLElement>('.rail-tab__scroll');
  const key = oldScroll?.dataset.scrollKey;
  if (oldScroll && key) {
    rail.scrollMemory[key] = {
      top: oldScroll.scrollTop,
      bottom: oldScroll.scrollHeight - oldScroll.scrollTop - oldScroll.clientHeight < 40,
    };
  }
  const active = document.activeElement as HTMLElement | null;
  const focusKey = active && container.contains(active) ? active.dataset.railInput ?? null : null;
  const selection = focusKey && active instanceof HTMLTextAreaElement ? [active.selectionStart, active.selectionEnd] as [number, number] : null;
  return { focusKey, selection };
};

const restoreRailPosition = (
  root: HTMLElement,
  position: { focusKey: string | null; selection: [number | null, number | null] | null },
): void => {
  const scroll = root.querySelector<HTMLElement>('.rail-tab__scroll');
  const key = scroll?.dataset.scrollKey;
  if (scroll && key) {
    const memory = rail.scrollMemory[key];
    scroll.scrollTop = scroll.dataset.stick === 'bottom'
      ? (!memory || memory.bottom ? scroll.scrollHeight : memory.top)
      : (memory?.top ?? 0);
  }
  if (position.focusKey) {
    const input = root.querySelector<HTMLTextAreaElement>(`[data-rail-input="${position.focusKey}"]`);
    input?.focus({ preventScroll: true });
    if (input && position.selection && position.selection[0] !== null && position.selection[1] !== null) {
      input.setSelectionRange(position.selection[0], position.selection[1]);
    }
  }
};

// Render the command rail: Orders, Talk, Brief, Standing.
export const renderCommandCenter = (): void => {
  if (!commandCenterContainer) return;
  const state = app.state;
  const playerId = app.playerFactionId;
  const player = state.factions[playerId];
  app.playerOrders = normalizeOrders(app.playerOrders);

  // A quarter just resolved: open the Brief. A smaller turn means a new campaign; a larger one with nothing
  // resolved in this session (a resumed save) is not a resolution, so the player stays where they are.
  if (rail.lastTurn === null || state.turn < rail.lastTurn) rail.lastTurn = state.turn;
  else if (state.turn > rail.lastTurn) {
    rail.lastTurn = state.turn;
    if (app.isAdvancing || app.latestActionReviewItems.length > 0) rail.tab = 'brief';
  }
  commitPreparedPosture();

  const contacts = buildContacts();
  const thread = buildTalkView(contacts);
  rail.contact = thread.contact.id;
  if (rail.tab === 'talk') markThreadSeen(thread.contact.id);
  const talk = talkBadge(contacts);

  const pendingChoices = readPendingResearchChoices(state, playerId);
  const brief = buildBrief(state, playerId, app.latestActionReviewItems, pendingChoices);
  const rawNarrative = app.gamemasterNarrative;
  const narrative = app.gamemasterLoading ? '' : briefNarrativeText(rawNarrative);

  const orders = readPlayerOrders();
  const failedOrders = app.directiveInterpretationSource === 'error' && app.lockedDirectives.length > 0 && !app.directiveInterpretationPending;
  const preparedPosture = player && rail.preparedPosture ? limitedPosture(player, rail.preparedPosture) : null;

  const position = captureRailPosition(commandCenterContainer);
  const commandCenter = renderExpandedCommandCenter(
    {
      gameState: state,
      playerFactionId: playerId,
      campaignStarted: app.campaignStarted,
      hasPendingEvent: !!app.pendingEvent,
      busy: app.isAdvancing,
      planPending: app.directiveInterpretationPending,
      tab: rail.tab,
      badges: {
        orders: { unread: 0, needsYou: failedOrders },
        talk: { unread: talk.unread, needsYou: talk.needsYou },
        brief: { unread: 0, needsYou: brief.decisions.length > 0 && rail.tab !== 'brief' },
        standing: { unread: 0, needsYou: false },
      },
      orders: {
        state,
        playerId,
        busy: app.isAdvancing,
        directives: [...app.lockedDirectives],
        draft: app.directiveDraft,
        pending: app.directiveInterpretationPending,
        note: app.directiveInterpretationNote,
        source: app.directiveInterpretationSource,
        orders,
        preparedPosture,
        suggestions: orderSuggestions(state, playerId),
      },
      talk: { contacts, thread, busy: app.isAdvancing, turn: state.turn },
      brief: {
        model: brief,
        narrative,
        narrativeLoading: app.gamemasterLoading,
        narrativeFailed: !app.gamemasterLoading && !narrative && app.analystFailed,
        log: getVisibleLog(state, playerId),
        reviewCount: app.latestActionReviewItems.length,
        windowCard: renderLaunchWindowCard(buildWindowBoard(state, playerId), {
          onOrder: prefillOrders,
          onWithdraw: () => standingCallbacks().onWithdrawDeployment?.(),
        }),
      },
      standing: { state, playerId, busy: app.isAdvancing },
    },
    {
      onAdvanceTurn: () => {
        if (app.campaignStarted && !app.state.gameOver && !app.pendingEvent) advance();
      },
      onOpenTechTree: openTechTreeModal,
      onSelectTab: selectTab,
      orders: {
        ...standingCallbacks(),
        onSubmit: submitDirective,
        onDraftChange: (text) => { app.directiveDraft = text; },
        onEditDirective: (index) => {
          editLockedDirective(index);
          renderCommandCenter();
          focusDirective();
        },
        onRemoveDirective: removeLockedDirective,
        onRetry: () => { void prepareDirectivePlan(); },
      },
      talk: {
        onSelect: selectContact,
        onSend: sendTalkMessage,
        onDraftChange: (contactId, text) => { rail.drafts[contactId] = text; },
        onRetry: retryTalk,
        onRespond: respondToOffer,
      },
      brief: { onGo: goFromBrief, onOpenReview: openActionReview, onRetryNarrative: () => { for (const retry of [...app.analystRetries.values()]) retry(); } },
      standing: standingCallbacks(),
    },
  );

  commandCenterContainer.replaceChildren(commandCenter);
  restoreRailPosition(commandCenter, position);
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
installLaunchTestHooks();
