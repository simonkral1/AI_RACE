import { AGREEMENT_TERMS, type AgreementKind, proposeAgreement, respondToAgreement, shouldAcceptAgreement } from '../../core/campaign.js';
import { type FactionChatMessage, type FactionChatTarget, hideFactionChatModal, showFactionChatModal, updateFactionChatModal } from '../components/FactionChatModal.js';
import { autosave } from '../saveManager.js';
import { getFactionChatReply } from '../../ai/factionComms.js';
import { app, commsLog, factionChatHistory, hooks } from './appState.js';

export const getFactionChatTargets = (): FactionChatTarget[] =>
  Object.values(app.state.factions)
    .filter((faction) => faction.id !== app.playerFactionId)
    .map((faction) => ({
      id: faction.id,
      name: faction.name,
      type: faction.type,
    }));

export const getChatHistoryForFaction = (factionId: string): FactionChatMessage[] =>
  [...(factionChatHistory.get(factionId) ?? [])];

export const appendFactionChatMessage = (
  factionId: string,
  message: FactionChatMessage,
  maxMessages = 24,
): void => {
  const next = [...getChatHistoryForFaction(factionId), message].slice(-maxMessages);
  factionChatHistory.set(factionId, next);
};

export const buildFactionDecisionContext = (factionId: string): string | undefined => {
  const history = getChatHistoryForFaction(factionId).slice(-6);
  if (!history.length) return undefined;
  return history
    .map((entry) => `${entry.role === 'user' ? 'Player' : 'Faction'}: ${entry.content}`)
    .join('\n');
};

export const renderCommsPanel = (): void => {
  if (!commsLog) return;
  commsLog.innerHTML = '';
  const recent = app.commsFeed.slice(-8).reverse();
  for (const line of recent) {
    const li = document.createElement('li');
    li.className = 'comms-line';
    li.innerHTML = `<strong>${line.speaker}:</strong> ${line.text}`;
    commsLog.appendChild(li);
  }
};

export const ensureSelectedChatFaction = (): void => {
  const targets = getFactionChatTargets();
  if (!targets.length) {
    app.selectedChatFactionId = '';
    return;
  }
  if (!targets.some((target) => target.id === app.selectedChatFactionId)) {
    app.selectedChatFactionId = targets[0].id;
  }
};

export const updateFactionChatModalState = (): void => {
  if (!app.factionChatModalOverlay) return;
  ensureSelectedChatFaction();
  updateFactionChatModal(app.factionChatModalOverlay, {
    targets: getFactionChatTargets(),
    selectedTargetId: app.selectedChatFactionId,
    messages: app.selectedChatFactionId ? getChatHistoryForFaction(app.selectedChatFactionId) : [],
    isLoading: app.factionChatLoading,
  });
};

export const closeFactionChatModal = (): void => {
  if (!app.factionChatModalOverlay) return;
  hideFactionChatModal(app.factionChatModalOverlay);
  app.factionChatModalOverlay = null;
};

export const openFactionChatModal = (): void => {
  if (app.factionChatModalOverlay) return;
  ensureSelectedChatFaction();
  const targets = getFactionChatTargets();
  if (!targets.length) return;

  app.factionCommsUnreadCount = 0;
  hooks.render(app.state);

  app.factionChatModalOverlay = showFactionChatModal({
    targets,
    selectedTargetId: app.selectedChatFactionId,
    messages: getChatHistoryForFaction(app.selectedChatFactionId),
    isLoading: app.factionChatLoading,
    onSelectTarget: (targetId: string) => {
      app.selectedChatFactionId = targetId;
      updateFactionChatModalState();
    },
    onSendMessage: async (message: string) => {
      if (!app.selectedChatFactionId || app.isAdvancing || app.state.gameOver) return;
      const chatTargetId = app.selectedChatFactionId;
      const requestingTerms = /propos|offer|agreement|deal|treaty|can we|could we|let.s|request/i.test(message);
      const agreementKind: AgreementKind | null = /compute.*access|supply.*compute|share.*compute|compute.*deal/i.test(message) ? 'compute_access' : /joint.*eval|shared.*eval|audit.*agreement/i.test(message) ? 'joint_evaluation' : /deployment.*pause|pause.*deploy|moratorium/i.test(message) ? 'deployment_pause' : null;
      if (requestingTerms && agreementKind) {
        const player = app.state.factions[app.playerFactionId];
        const proposerId = agreementKind === 'compute_access' && player.type === 'lab' ? chatTargetId : app.playerFactionId;
        const targetId = proposerId === app.playerFactionId ? chatTargetId : app.playerFactionId;
        const offer = proposeAgreement(app.state, proposerId, targetId, agreementKind);
        appendFactionChatMessage(chatTargetId, { role: 'user', content: message, timestamp: Date.now() });
        appendFactionChatMessage(chatTargetId, { role: 'assistant', content: offer ? `Written terms are ready in Agreements for review. ${AGREEMENT_TERMS[agreementKind]}` : 'An agreement with those terms is already pending, active, or unavailable. Review the Agreements panel.', timestamp: Date.now() });
        if (offer && targetId !== app.playerFactionId) respondToAgreement(app.state, offer.id, targetId, shouldAcceptAgreement(app.state, offer));
        autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
        updateFactionChatModalState();
        hooks.render(app.state);
        return;
      }

      appendFactionChatMessage(chatTargetId, {
        role: 'user',
        content: message,
        timestamp: Date.now(),
      });
      app.factionChatLoading = true;
      updateFactionChatModalState();

      try {
        const reply = await getFactionChatReply(
          app.state,
          app.playerFactionId,
          chatTargetId,
          message,
          getChatHistoryForFaction(chatTargetId),
        );
        appendFactionChatMessage(chatTargetId, {
          role: 'assistant',
          content: reply,
          timestamp: Date.now(),
        });
        const targetName = app.state.factions[chatTargetId]?.name ?? chatTargetId;
        app.commsFeed = [
          ...app.commsFeed,
          {
            factionId: chatTargetId,
            speaker: targetName,
            text: reply,
          },
        ].slice(-40);
      } catch {
        appendFactionChatMessage(chatTargetId, {
          role: 'assistant',
          content: 'Comms link dropped. Repeat your request next quarter.',
          timestamp: Date.now(),
        });
      } finally {
        app.factionChatLoading = false;
        updateFactionChatModalState();
        renderCommsPanel();
      }
    },
    onClose: closeFactionChatModal,
  });
};
