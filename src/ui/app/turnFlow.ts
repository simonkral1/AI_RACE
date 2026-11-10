import { ActionChoice } from '../../core/types.js';
import { type ActionReviewRequest } from '../../ai/gamemaster.js';
import { type EventEffect } from '../../data/events.js';
import { type NarrativeDirective } from '../../ai/narrativeAI.js';
import { type NegotiationExchange, buildNegotiationContext, requestAllianceConsent, runNegotiationPhase } from '../../ai/negotiation.js';
import { applyEventEffects as applyEventEffectsCore } from '../../core/eventEffects.js';
import { autosave } from '../saveManager.js';
import { computeGlobalSafety } from '../../core/stats.js';
import { decideActions } from '../../ai/decideActions.js';
import { applyDecisionOutcome, type DecisionOutcome } from '../../ai/llmDecision.js';
import { applyAiPostures } from '../../ai/posturePolicy.js';
import { generateDialogue } from '../../ai/dialogueAI.js';
import { generateProactiveComms } from '../../ai/proactiveComms.js';
import { getAction, resolveTurn } from '../../core/engine.js';
import { getVisibleLog } from '../../core/intelligence.js';
import { playAdvance, playDefeat, playEvent, playVictory } from '../audio.js';
import { recordGameEnd } from '../statistics.js';
import { resolveCampaignEvent, selectCampaignEvent } from '../../core/campaignEvents.js';
import { setWorldMapStatus } from '../components/WorldMapCanvas.js';
import { validateActionPlan } from '../../core/actionRules.js';
import { ACTION_REVIEW_AI_ERROR, app, gamemaster, hooks, lastInboundTurnByFaction } from './appState.js';
import { renderGamemasterPanelUI, updateGamemasterNarrative } from './gamemasterPanel.js';
import { areAllied, formAlliance, renderEventPanel, renderWorldMapPanel } from './panels.js';
import { updateGamemasterModalState } from './modals.js';
import { clearDirectiveQueue, findInvalidTargetedOrder, prepareDirectivePlan, readPlayerOrders, renderOrdersSection, submitDirective, summarizeOrdersForDirectiveNote } from './directives.js';
import { setTurnAdvanceLoading, withRequestTimeout } from './asyncUi.js';
import { TurnSnapshot, buildDeterministicActionReviewItems, buildTurnActionReviewDrafts, buildTurnMechanicsExplanation, buildTurnNarrativeEntries, buildTurnNetDeltas, captureTurnSnapshot, narrateActionReviewItems } from './actionReview.js';
import { confirmResearchBeforeAdvance } from '../research/advancePrompt.js';
import { appendFactionChatMessage, buildFactionDecisionContext, renderCommsPanel, updateFactionChatModalState } from './factionComms.js';

export const applyEventEffects = (effects: EventEffect[], factionId: string): void => {
  applyEventEffectsCore(effects, factionId, app.state);
};

export const resolveEventChoice = (choiceId: string): void => {
  if (!app.pendingEvent) return;
  const choice = app.pendingEvent.choices.find((item) => item.id === choiceId);
  if (!choice) return;

  // Record event to gamemaster history
  gamemaster.recordEvent({
    turn: app.state.turn,
    type: 'event_resolved',
    eventId: app.pendingEvent.id,
    choiceId: choice.id,
    factionId: app.playerFactionId,
  });

  resolveCampaignEvent(app.state, app.pendingEvent, choice, app.playerFactionId);
  app.state.log.push(`${app.state.factions[app.playerFactionId]?.name ?? 'Player'} chose: ${choice.label}`);


  // Update gamemaster narrative with the event outcome
  const resolvedEvent = app.pendingEvent;
  const resolvedChoice = choice;
  updateGamemasterNarrative(resolvedEvent, resolvedChoice);
  app.turnNarrativeFeed = [
    `Event resolved: ${resolvedEvent.title} -> ${resolvedChoice.label}.`,
    ...app.turnNarrativeFeed,
  ].slice(0, 24);

  app.pendingEvent = null;
  app.pendingEventChoices.clear();
  app.state.globalSafety = computeGlobalSafety(app.state);
  // Autosave after event choice so progress survives a reload mid-event
  autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });
  renderEventPanel();
  hooks.render(app.state);
};

export const triggerEvent = async (): Promise<void> => {
  if (app.pendingEvent) return;
  const event = selectCampaignEvent(app.state, app.playerFactionId, app.rng);
  if (!event) return;
  app.pendingEvent = event;
  app.eventHistory.push(event.id);
  playEvent(); // Sound for new event
  app.pendingEventChoices = new Map();
  app.turnNarrativeFeed = [
    `New event: ${event.title}. ${event.description}`,
    ...app.turnNarrativeFeed,
  ].slice(0, 24);

  // Analyst introduces the event
  gamemaster.introduceEvent(event, app.state, app.playerFactionId).then((intro) => {
    app.gamemasterNarrative = intro;
    app.gamemasterChatHistory = [
      ...app.gamemasterChatHistory,
      { role: 'assistant' as const, content: intro, timestamp: Date.now() },
    ];
    renderGamemasterPanelUI();
    updateGamemasterModalState();
  }).catch(() => {
    // Fallback: use event description directly
    app.gamemasterNarrative = `${event.title} — ${event.description}`;
    renderGamemasterPanelUI();
    updateGamemasterModalState();
  });

  renderEventPanel();
};

export const advance = async (): Promise<void> => {
  if (app.state.gameOver) return;
  if (app.pendingEvent) {
    renderEventPanel();
    return;
  }
  if (app.isAdvancing || app.directiveInterpretationPending) return;
  if (app.directiveDraft.trim()) { submitDirective(app.directiveDraft); return; }
  const queued = app.lockedDirectives.join(' | ').trim();
  if (queued && app.preparedDirective !== queued) { await prepareDirectivePlan(); return; }
  if (!(await confirmResearchBeforeAdvance())) return;
  app.isAdvancing = true;
  hooks.render(app.state);
  playAdvance();
  setTurnAdvanceLoading(true, 'Collecting faction decisions...');
  try {
    const beforeSnapshot = captureTurnSnapshot(app.state, app.playerFactionId);
    const beforeSnapshotsByFaction = new Map<string, TurnSnapshot>();
    for (const factionId of Object.keys(app.state.factions)) {
      const snapshot = captureTurnSnapshot(app.state, factionId);
      if (snapshot) beforeSnapshotsByFaction.set(factionId, snapshot);
    }
    const turnLogStart = app.state.log.length;
    const playerDirectiveThisTurn = app.lockedDirectives
      .map((directive) => directive.trim())
      .filter(Boolean)
      .join(' | ');
    const choices: Record<string, ActionChoice[]> = {};
    let playerOrdersThisTurn = readPlayerOrders();

    const invalidTargetOrder = findInvalidTargetedOrder(playerOrdersThisTurn);
    if (invalidTargetOrder) {
      const actionName = getAction(invalidTargetOrder.actionId).name;
      const warning = `Needs revision: name a target for "${actionName}" in your directive before advancing.`;
      app.directiveInterpretationNote = warning;
      app.state.log.push(warning);
      app.turnNarrativeFeed = [warning, ...app.turnNarrativeFeed].slice(0, 24);
      hooks.render(app.state);
      return;
    }
    const planIssue = validateActionPlan(app.state, app.playerFactionId, playerOrdersThisTurn);
    if (planIssue) { app.directiveInterpretationNote = `Needs revision: ${planIssue} Revise your directive before advancing.`; hooks.render(app.state); return; }
    choices[app.playerFactionId] = playerOrdersThisTurn;
    const directivePlanSummary = playerOrdersThisTurn.length ? `Plan: ${summarizeOrdersForDirectiveNote(playerOrdersThisTurn)}` : 'No new directive: ongoing research, projects, and the economy continue.';

    // Prepared actions are the sole mechanical plan. Prose cannot add a second turn.
    const directives: NarrativeDirective[] = playerDirectiveThisTurn ? [{ factionId: app.playerFactionId, text: playerDirectiveThisTurn, source: 'player' }] : [];

    // Diplomatic phase: AI factions exchange messages before deciding actions.
    setTurnAdvanceLoading(true, 'Factions negotiating...');
    setWorldMapStatus('Diplomatic phase — agents negotiating');
    let negotiationRound: NegotiationExchange[] = [];
    app.latestNegotiations = [];
    try {
      // Stream each agent's message onto the map as it arrives
      negotiationRound = await runNegotiationPhase(app.state, app.playerFactionId, (exchange) => {
        app.latestNegotiations = [...app.latestNegotiations, exchange];
        renderWorldMapPanel();
      });
    } catch {
      negotiationRound = [];
    }
    app.latestNegotiations = negotiationRound;
    for (const exchange of negotiationRound) {
      const fromName = app.state.factions[exchange.fromFactionId]?.name ?? exchange.fromFactionId;
      const toName = app.state.factions[exchange.toFactionId]?.name ?? exchange.toFactionId;
      app.state.log.push(`[Diplomacy] ${fromName} → ${toName}: ${exchange.message}`);
      if (exchange.toFactionId === app.playerFactionId) {
        appendFactionChatMessage(exchange.fromFactionId, {
          role: 'assistant',
          content: exchange.message,
          timestamp: Date.now(),
        });
      }
    }
    if (negotiationRound.length) {
      renderWorldMapPanel(); // show comms arcs while decisions are collected
    }

    // Alliance consent: alliances only form when the other side agrees.
    setTurnAdvanceLoading(true, 'Resolving alliance proposals...');
    setWorldMapStatus('Alliance proposals under review');

    const recordConsentOutcome = (
      proposerId: string,
      targetId: string,
      consent: { accept: boolean; reply: string },
    ): void => {
      const proposerName = app.state.factions[proposerId]?.name ?? proposerId;
      const targetName = app.state.factions[targetId]?.name ?? targetId;
      if (consent.accept) {
        formAlliance(proposerId, targetId);
        app.state.log.push(`[Diplomacy] Alliance formed: ${proposerName} + ${targetName}.`);
        app.turnNarrativeFeed = [`Alliance formed: ${proposerName} + ${targetName}.`, ...app.turnNarrativeFeed].slice(0, 24);
      } else {
        app.state.log.push(`[Diplomacy] ${targetName} declined an alliance with ${proposerName}.`);
        app.turnNarrativeFeed = [`Alliance declined: ${targetName} turned down ${proposerName}.`, ...app.turnNarrativeFeed].slice(0, 24);
      }
      app.latestNegotiations = [
        ...app.latestNegotiations,
        {
          turn: app.state.turn,
          fromFactionId: targetId,
          toFactionId: proposerId,
          intent: consent.accept ? 'alliance_formed' : 'alliance_declined',
          message: consent.reply,
        },
      ];
      renderWorldMapPanel();
    };

    // AI -> AI proposals from the diplomatic phase
    const aiProposals = negotiationRound.filter(
      (exchange) =>
        exchange.intent === 'propose_alliance'
        && exchange.toFactionId !== app.playerFactionId
        && !areAllied(exchange.fromFactionId, exchange.toFactionId),
    );
    for (const proposal of aiProposals) {
      const consent = await requestAllianceConsent(
        app.state,
        proposal.fromFactionId,
        proposal.toFactionId,
        proposal.message,
      );
      recordConsentOutcome(proposal.fromFactionId, proposal.toFactionId, consent);
    }

    // Player form_alliance orders need the target's consent before they resolve
    for (let index = 0; index < playerOrdersThisTurn.length; index += 1) {
      const order = playerOrdersThisTurn[index];
      if (order.actionId !== 'form_alliance' || !order.targetFactionId) continue;
      if (areAllied(app.playerFactionId, order.targetFactionId)) continue;
      const consent = await requestAllianceConsent(
        app.state,
        app.playerFactionId,
        order.targetFactionId,
        playerDirectiveThisTurn || 'We propose a formal alliance between our organizations.',
      );
      appendFactionChatMessage(order.targetFactionId, {
        role: 'assistant',
        content: consent.reply,
        timestamp: Date.now(),
      });
      recordConsentOutcome(app.playerFactionId, order.targetFactionId, consent);
      // The alliance (when accepted) is formed by the consent flow; either way
      // the action slot is repurposed so the engine doesn't form it unilaterally.
      playerOrdersThisTurn[index] = { actionId: app.state.factions[app.playerFactionId].type === 'government' ? 'policy' : 'research_safety', openness: 'open' };
    }
    choices[app.playerFactionId] = playerOrdersThisTurn;

    setTurnAdvanceLoading(true, 'Collecting faction decisions...');
    setWorldMapStatus('Action phase — agents deciding');
    const aiFactionIds = Object.keys(app.state.factions).filter((factionId) => factionId !== app.playerFactionId);
    // Scripted posture for every non-player faction; the player's own posture was set with the sliders.
    applyAiPostures(app.state, app.playerFactionId);
    const aiChoices = await Promise.all(
      aiFactionIds.map(async (factionId) => {
        // The agent may also choose its compute posture (replacing the scripted one) and decides launches itself.
        const outcome: DecisionOutcome = {};
        const actions = await decideActions(app.state, factionId, app.rng, {
          playerCommsContext: [
            buildFactionDecisionContext(factionId),
            buildNegotiationContext(negotiationRound, app.state, factionId),
          ].filter(Boolean).join('\n') || undefined,
          outcome,
        });
        applyDecisionOutcome(app.state, factionId, outcome);
        return { factionId, actions };
      }),
    );
    for (const aiChoice of aiChoices) {
      choices[aiChoice.factionId] = aiChoice.actions;
    }

    setTurnAdvanceLoading(true, 'Resolving outcomes...');
    setWorldMapStatus('Resolving quarter');
    resolveTurn(app.state, choices, app.rng, app.playerFactionId);
    setWorldMapStatus(null);
    const turnLog = getVisibleLog(app.state, app.playerFactionId, app.state.log.slice(turnLogStart));

    // Record turn advance to gamemaster history
    gamemaster.recordEvent({
      turn: app.state.turn,
      type: 'turn_advanced',
    });

    const mechanicsExplanation = buildTurnMechanicsExplanation(
      beforeSnapshot,
      app.state,
      app.playerFactionId,
      playerOrdersThisTurn,
      playerDirectiveThisTurn,
      choices,
      turnLog,
    );
    const afterSnapshot = captureTurnSnapshot(app.state, app.playerFactionId);
    let playerNetDeltas: ActionReviewRequest['netDeltas'] | undefined;
    if (beforeSnapshot && afterSnapshot) {
      const entries = buildTurnNarrativeEntries(
        app.state.turn,
        beforeSnapshot,
        afterSnapshot,
        playerOrdersThisTurn,
        playerDirectiveThisTurn,
        choices,
        app.state,
        app.playerFactionId,
        turnLog,
      );
      playerNetDeltas = buildTurnNetDeltas(beforeSnapshot, afterSnapshot);
      app.turnNarrativeFeed = [directivePlanSummary, ...entries, ...app.turnNarrativeFeed].slice(0, 24);
    } else {
      app.turnNarrativeFeed = [directivePlanSummary, `Turn ${app.state.turn}: ${mechanicsExplanation}`, ...app.turnNarrativeFeed].slice(0, 24);
    }

    const actionReviewDrafts = buildTurnActionReviewDrafts(choices, app.state, app.state.turn);
    const deterministicReviewItems = buildDeterministicActionReviewItems(
      actionReviewDrafts,
      playerDirectiveThisTurn,
      playerNetDeltas,
    );
    app.latestActionReviewItems = deterministicReviewItems;
    app.pendingActionReviewItems = [...deterministicReviewItems];
    if (deterministicReviewItems.length > 0) {
      const publicCount = deterministicReviewItems.filter((item) => item.visibility === 'public').length;
      const privateCount = deterministicReviewItems.length - publicCount;
      app.turnNarrativeFeed = [
        `Action review ready: ${deterministicReviewItems.length} entries (${publicCount} public, ${privateCount} private).`,
        ...app.turnNarrativeFeed,
      ].slice(0, 24);
      hooks.render(app.state);
    }
    const reviewGenerationKey = ++app.actionReviewGenerationKey;
    const resolvedState = structuredClone(app.state);
    const resolvedFactionId = app.playerFactionId;
    void (async () => {
      // Only the player's own actions are narrated by an agent. Rival actions keep their factual
      // review text: narrating every action meant a dozen agent calls per quarter, each spawning a
      // process, which slowed the whole turn and timed out under load.
      const playerDraftIndexes = actionReviewDrafts
        .map((draft, index) => (draft.isPlayer ? index : -1))
        .filter((index) => index >= 0);
      const narrated = await narrateActionReviewItems(
        playerDraftIndexes.map((index) => actionReviewDrafts[index]),
        resolvedState,
        beforeSnapshotsByFaction,
        turnLog,
        playerDirectiveThisTurn,
        playerNetDeltas,
      );
      if (reviewGenerationKey !== app.actionReviewGenerationKey) return;
      const narratedByIndex = new Map(playerDraftIndexes.map((index, position) => [index, narrated[position]]));
      const merged = actionReviewDrafts.map((draft, index) => {
        const item = narratedByIndex.get(index);
        const deterministic = deterministicReviewItems[index];
        if (item && item.source !== 'error') return item;
        if (deterministic) return deterministic;
        return item ?? { ...draft, source: 'error' as const, evaluation: ACTION_REVIEW_AI_ERROR };
      });
      app.latestActionReviewItems = merged;
      const keepPendingQueue = app.pendingActionReviewItems.length > 0;
      app.pendingActionReviewItems = keepPendingQueue ? [...merged] : [];
      app.turnNarrativeFeed = ['Analyst finished action-by-action review.', ...app.turnNarrativeFeed].slice(0, 24);
      hooks.render(app.state);
    })();

    // Analyst response is LLM-first; deterministic mechanics is fallback only.
    const playerActions = playerOrdersThisTurn.map((order) => {
      const action = getAction(order.actionId);
      return `${action.name} (${order.openness})`;
    });
    if (playerDirectiveThisTurn) {
      playerActions.push(`Directive: ${playerDirectiveThisTurn}`);
    }
    app.gamemasterLoading = true;
    renderGamemasterPanelUI();
    updateGamemasterModalState();
    void (async () => {
      try {
        const summary = await withRequestTimeout(
          gamemaster.narrateTurnSummary(resolvedState, resolvedFactionId, turnLog, playerActions),
        );
        if (reviewGenerationKey !== app.actionReviewGenerationKey) return;
        const analystText = summary?.trim()
          ? summary
          : '[AI Error] Analyst turn summary unavailable for this turn.';
        app.gamemasterNarrative = analystText;
        app.turnNarrativeFeed = [`Analyst: ${analystText}`, ...app.turnNarrativeFeed].slice(0, 24);
        app.gamemasterChatHistory = [
          ...app.gamemasterChatHistory,
          { role: 'assistant' as const, content: analystText, timestamp: Date.now() },
        ];
      } catch {
        if (reviewGenerationKey !== app.actionReviewGenerationKey) return;
        app.gamemasterNarrative = '[AI Error] Analyst turn summary request failed. Check proxy/model and retry.';
        app.turnNarrativeFeed = [`Analyst: ${app.gamemasterNarrative}`, ...app.turnNarrativeFeed].slice(0, 24);
        app.gamemasterChatHistory = [
          ...app.gamemasterChatHistory,
          { role: 'assistant' as const, content: app.gamemasterNarrative, timestamp: Date.now() },
        ];
      } finally {
        if (reviewGenerationKey !== app.actionReviewGenerationKey) return;
        app.gamemasterLoading = false;
        renderGamemasterPanelUI();
        updateGamemasterModalState();
      }
    })();

    // Play victory/defeat sounds and record statistics
    if (app.state.gameOver) {
      const turnsPlayed = (app.state.year - 2026) * 4 + app.state.quarter;
      const safeDeployment = app.state.victoryType === 'safe_agi';
      recordGameEnd(app.state.winnerId === app.playerFactionId, turnsPlayed, safeDeployment);

      // Record game end in gamemaster history
      gamemaster.recordEvent({
        turn: app.state.turn,
        type: app.state.winnerId ? 'agi_deployed' : 'catastrophe',
        factionId: app.state.winnerId,
      });

      if (app.state.winnerId === app.playerFactionId) {
        playVictory();
      } else {
        playDefeat();
      }
    }


    if (directives.length) {
      for (const directive of directives) {
        const faction = app.state.factions[directive.factionId];
        if (!faction) continue;
        app.state.log.push(`${faction.name} directive: ${directive.text}`);
      }
    }

    if (!app.state.gameOver) {
      await triggerEvent();
    }

    if (directives.length) {
      const resolvedTurn = app.state.turn;
      void generateDialogue(resolvedState, directives, resolvedFactionId).then(lines => {
        if (app.state.turn !== resolvedTurn) return;
        app.commsFeed = [...app.commsFeed, ...lines].slice(-40);
        renderCommsPanel();
      }).catch(() => {});
    }

    if (!app.state.gameOver) {
      const inbound = generateProactiveComms(app.state, app.playerFactionId, app.rng, lastInboundTurnByFaction);
      for (const message of inbound) {
        const targetName = app.state.factions[message.fromFactionId]?.name ?? message.fromFactionId;
        appendFactionChatMessage(message.fromFactionId, {
          role: 'assistant',
          content: message.content,
          timestamp: Date.now(),
        });

        const isChatOpen = Boolean(app.factionChatModalOverlay);
        const isViewingThread = isChatOpen && app.selectedChatFactionId === message.fromFactionId;
        if (!isViewingThread) app.factionCommsUnreadCount += 1;

        app.turnNarrativeFeed = [`Inbound comms (${targetName}): ${message.content}`, ...app.turnNarrativeFeed].slice(0, 24);
      }
      if (inbound.length) {
        updateFactionChatModalState();
      }
    }

    if (app.lockedDirectives.length > 0 || app.narrativeDirective) {
      clearDirectiveQueue();
      renderOrdersSection();
    }

    // Autosave after each turn (include session context so resume works)
    autosave(app.state, { playerFactionId: app.playerFactionId, eventHistory: app.eventHistory });

    hooks.render(app.state);
  } finally {
    setTurnAdvanceLoading(false);
    setWorldMapStatus(null);
    app.isAdvancing = false;
    hooks.render(app.state);
  }
};

hooks.resolveEventChoice = resolveEventChoice;
