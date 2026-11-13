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
import { takePreparedLaunch, takePreparedOffers, clearDirectiveQueue, findInvalidTargetedOrder, prepareDirectivePlan, readPlayerOrders, settleDirectivePlan, renderOrdersSection, submitDirective, summarizeOrdersForDirectiveNote } from './directives.js';
import { setTurnAdvanceLoading, withRequestTimeout } from './asyncUi.js';
import { TurnSnapshot, buildDeterministicActionReviewItems, buildTurnActionReviewDrafts, buildTurnMechanicsExplanation, buildTurnNarrativeEntries, buildTurnNetDeltas, captureTurnSnapshot, narrateActionReviewItems } from './actionReview.js';
import { confirmResearchBeforeAdvance } from '../research/advancePrompt.js';
import { appendFactionChatMessage, awaitPendingOfferReplies, buildFactionDecisionContext, renderCommsPanel, updateFactionChatModalState, withdrawUnansweredOffers } from './factionComms.js';
import { type AgreementOffer, runAgentOffers } from '../../ai/agentOffers.js';
import { requestAgreementConsent } from '../../ai/offerConsent.js';
import { AGREEMENT_LABELS } from '../../core/campaign.js';
import { agentsEnabled, runAgentStep, type StepResult } from '../../ai/agentRetry.js';
import { askAgentWait } from '../components/AgentWait.js';
import { requestAnalystText } from './gamemasterPanel.js';
import { collectFactionIntent, launchChoiceFor, NO_INTENT_TEXT, type FactionIntent } from '../../ai/intents.js';
import { composePlayerIntent, requestQuarterRuling } from '../../ai/rulingFlow.js';
import { AgentStepFailure } from '../../ai/agentRetry.js';
import { clearDueFollowUps, resolveQuarterByRuling, type Intent, type QuarterRecord } from '../../core/adjudication/index.js';
import { getActionIssue } from '../../core/actionRules.js';
import { VERDICT_LABELS } from '../rail/briefModel.js';
import { maybeRegionSpeaksFirst } from './regionComms.js';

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

  // The analyst introduces the event. Never blocks the choice: if it does not arrive, the Brief says so and offers Retry.
  const turnOfEvent = app.state.turn;
  void requestAnalystText(
    'intro',
    () => gamemaster.introduceEvent(event, app.state, app.playerFactionId),
    (intro) => {
      app.gamemasterNarrative = intro;
      app.gamemasterChatHistory = [
        ...app.gamemasterChatHistory,
        { role: 'assistant' as const, content: intro, timestamp: Date.now() },
      ];
    },
    { isStale: () => app.state.turn !== turnOfEvent, keepTextOnFailure: true },
  );

  renderEventPanel();
};


interface RulingQuarterParams {
  nameOf: (factionId: string) => string;
  guarded: <T>(factionId: string, attempt: () => Promise<T>) => Promise<StepResult<T>>;
  negotiationRound: NegotiationExchange[];
}

/**
 * A quarter resolved by ruling (agents on). Negotiation and alliance consent have happened. Here: every AI faction states an
 * intent (in parallel; a launch decision comes first for a lab that can launch), offers are answered by the targets' agents,
 * the gamemaster rules on all intents together (one call, repaired then clamped), and the engine resolves the quarter with
 * that ruling. A failed call pauses with Retry; nothing is substituted by a script.
 */
const runRulingQuarter = async ({ nameOf, guarded, negotiationRound }: RulingQuarterParams): Promise<QuarterRecord | null> => {
  setTurnAdvanceLoading(true, 'Factions are deciding what to do...');
  setWorldMapStatus('Intents: agents deciding');
  const playerId = app.playerFactionId;
  const aiFactionIds = Object.keys(app.state.factions).filter((factionId) => factionId !== playerId);
  const postureBefore = new Map(aiFactionIds.map((factionId) => [factionId, { ...app.state.factions[factionId].posture }]));
  applyAiPostures(app.state, playerId);
  const collected = await Promise.all(aiFactionIds.map(async (factionId) => {
    const playerCommsContext = [buildFactionDecisionContext(factionId), buildNegotiationContext(negotiationRound, app.state, factionId)].filter(Boolean).join('\n') || undefined;
    const result = await guarded(factionId, async () => {
      const intent = await collectFactionIntent(app.state, factionId, { playerCommsContext });
      if (!intent) throw new AgentStepFailure(`${nameOf(factionId)} gave no intent.`);
      return intent;
    });
    if (result.status === 'ok') {
      applyDecisionOutcome(app.state, factionId, result.value.outcome);
      return { factionId, intent: result.value as FactionIntent | null };
    }
    app.state.factions[factionId].posture = postureBefore.get(factionId)!;
    app.state.log.push(`${nameOf(factionId)} took no initiative this quarter: its agent did not reply and you chose to continue without them.`);
    return { factionId, intent: null as FactionIntent | null };
  }));

  // Agreement offers: the agents' own and any written in the player's orders; each target's agent answers.
  const offersByFaction: Record<string, AgreementOffer[]> = Object.fromEntries(collected.filter((c) => c.intent?.outcome.offers?.length).map((c) => [c.factionId, c.intent!.outcome.offers!]));
  const playerOffers = takePreparedOffers();
  if (playerOffers.length) offersByFaction[playerId] = playerOffers;
  if (Object.keys(offersByFaction).length) {
    setTurnAdvanceLoading(true, 'Agents answering agreement offers...');
    setWorldMapStatus('Agreement offers under review');
    const outcomes = await runAgentOffers(app.state, offersByFaction, playerId, async (agreement) => {
      const result = await guarded(agreement.targetId, () => requestAgreementConsent(app.state, agreement, []));
      if (result.status === 'ok') return result.value;
      app.state.log.push(`[Diplomacy] ${nameOf(agreement.targetId)} gave no answer to ${nameOf(agreement.proposerId)}'s offer: its agent did not reply and you chose to continue without them.`);
      return null;
    });
    for (const { agreement, status, reply } of outcomes) {
      const label = AGREEMENT_LABELS[agreement.kind];
      if (status === 'player') {
        appendFactionChatMessage(agreement.proposerId, { role: 'assistant', content: `We are offering you ${label}. Written terms are below. Accept to put them in force, or decline.`, timestamp: Date.now() });
        app.turnNarrativeFeed = [`${nameOf(agreement.proposerId)} offers you ${label}.`, ...app.turnNarrativeFeed].slice(0, 24);
      } else if (status !== 'unanswered') {
        app.state.log.push(`[Diplomacy] ${nameOf(agreement.targetId)} ${status === 'accepted' ? 'accepted' : 'declined'} ${nameOf(agreement.proposerId)}'s offer of ${label}: ${reply}`);
        app.turnNarrativeFeed = [`${label}: ${nameOf(agreement.targetId)} ${status} ${nameOf(agreement.proposerId)}'s offer.`, ...app.turnNarrativeFeed].slice(0, 24);
        app.latestNegotiations = [...app.latestNegotiations, { turn: app.state.turn, fromFactionId: agreement.targetId, toFactionId: agreement.proposerId, intent: status === 'accepted' ? 'alliance_formed' : 'alliance_declined', message: reply ?? '' }];
      }
    }
    renderWorldMapPanel();
  }

  // Every faction's intent, the player's verbatim.
  const playerText = composePlayerIntent(app.lockedDirectives) || NO_INTENT_TEXT;
  const intents: Intent[] = [
    { factionId: playerId, text: playerText, turn: app.state.turn },
    ...collected.map((c): Intent => ({ factionId: c.factionId, text: c.intent?.text ?? NO_INTENT_TEXT, turn: app.state.turn })),
  ];
  // Launch moves stay with each faction's own launch decision: the race itself is physics the gamemaster cannot rule on.
  const choices: Record<string, ActionChoice[]> = Object.fromEntries(collected.map((c) => [c.factionId, launchChoiceFor(c.intent)]));
  if (takePreparedLaunch() && !getActionIssue(app.state, playerId, { actionId: 'deploy_agi', openness: 'open' }, app.state.turn + 1)) choices[playerId] = [{ actionId: 'deploy_agi', openness: 'open' }];

  setTurnAdvanceLoading(true, 'The gamemaster is ruling on the quarter...');
  setWorldMapStatus('Gamemaster ruling');
  const ruled = await runAgentStep({
    attempt: async () => {
      const result = await requestQuarterRuling(app.state, intents);
      if (!result) throw new AgentStepFailure('The gamemaster gave no ruling.');
      return result;
    },
    onWait: ({ reason }) => {
      setWorldMapStatus('Waiting for the gamemaster');
      return askAgentWait('the gamemaster', reason);
    },
  });
  const empty = { rulings: [], worldEffects: [], situationChanges: [] };
  if (ruled.status !== 'ok') app.state.log.push('The gamemaster did not rule on this quarter and you chose to continue without it: only the ordinary business of the quarter happened.');

  setTurnAdvanceLoading(true, 'Resolving outcomes...');
  setWorldMapStatus('Resolving quarter');
  const record = resolveQuarterByRuling(app.state, ruled.status === 'ok' ? ruled.value.ruling : empty, app.rng, { playerFactionId: playerId, intents, choices, diplomacy: { agentsDecide: true } });
  if (record && ruled.status === 'ok') {
    // What the repair loop already bounded joins what the engine bounded as it applied the ruling.
    for (const note of ruled.value.clamped) {
      const owner = record.records.find((r) => note.startsWith(`Ruling for ${nameOf(r.factionId)}`));
      if (owner) owner.clamped.push(note.replace(/^Ruling for [^:]+: /, '')); else record.worldClamped.push(note);
    }
  }
  clearDueFollowUps(app.state);
  return record;
};

/** True while Advance waits for the chief of staff, so a second press does nothing. */
let settlingOrders = false;

export const advance = async (): Promise<void> => {
  if (app.state.gameOver) return;
  if (app.pendingEvent) {
    renderEventPanel();
    return;
  }
  if (app.isAdvancing || settlingOrders) return;
  if (agentsEnabled()) {
    // One press advances. Text still in the composer joins the orders, and the quarter waits only for the chief of
    // staff's reply (posture, offers or a launch asked for in words ride on it). The orders reach the gamemaster verbatim.
    settlingOrders = true;
    try {
      if (app.directiveDraft.trim()) submitDirective(app.directiveDraft);
      if (app.lockedDirectives.length) setTurnAdvanceLoading(true, 'Sending your orders...');
      await settleDirectivePlan();
    } finally {
      settlingOrders = false;
      setTurnAdvanceLoading(false);
    }
  } else {
    if (app.directiveInterpretationPending) return;
    if (app.directiveDraft.trim()) { submitDirective(app.directiveDraft); return; }
    const queued = app.lockedDirectives.join(' | ').trim();
    if (queued && app.preparedDirective !== queued) { await prepareDirectivePlan(); return; }
  }
  if (!(await confirmResearchBeforeAdvance())) return;
  app.isAdvancing = true;
  hooks.render(app.state);
  playAdvance();
  setTurnAdvanceLoading(true, 'Collecting faction decisions...');
  // Player build: agents are the only source of every faction's behaviour. A failed call is retried once, then the
  // quarter pauses ("Waiting for X's reply") until the player retries or continues without that faction.
  const strict = agentsEnabled();
  const nameOf = (factionId: string): string => app.state.factions[factionId]?.name ?? factionId;
  const guarded = <T>(factionId: string, attempt: () => Promise<T>): Promise<StepResult<T>> =>
    runAgentStep({
      attempt,
      onWait: ({ reason }) => {
        setWorldMapStatus(`Waiting for ${nameOf(factionId)}`);
        return askAgentWait(nameOf(factionId), reason);
      },
    });
  try {
    if (strict) {
      // Replies to the player's offers still in flight come first; an offer no agent answered is withdrawn.
      await awaitPendingOfferReplies();
      withdrawUnansweredOffers();
    }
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
    const onExchange = (exchange: NegotiationExchange): void => {
      // Stream each agent's message onto the map as it arrives
      app.latestNegotiations = [...app.latestNegotiations, exchange];
      renderWorldMapPanel();
    };
    if (strict) {
      negotiationRound = await runNegotiationPhase(app.state, app.playerFactionId, onExchange, {
        strict: true,
        runFaction: async (factionId, attempt) => {
          const result = await guarded(factionId, attempt);
          if (result.status === 'ok') return result.value;
          app.state.log.push(`${nameOf(factionId)} sent no diplomatic message this quarter: its agent did not reply and you chose to continue without them.`);
          return null;
        },
      });
    } else {
      try {
        negotiationRound = await runNegotiationPhase(app.state, app.playerFactionId, onExchange);
      } catch {
        negotiationRound = [];
      }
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

    // The target's agent answers each proposal. Strict: a failed answer pauses; "continue without them" means no alliance forms.
    const consentFor = async (proposerId: string, targetId: string, message: string): Promise<{ accept: boolean; reply: string } | null> => {
      if (!strict) return requestAllianceConsent(app.state, proposerId, targetId, message);
      const result = await guarded(targetId, () => requestAllianceConsent(app.state, proposerId, targetId, message, true));
      if (result.status === 'ok') return result.value;
      app.state.log.push(`[Diplomacy] ${nameOf(targetId)} gave no answer to ${nameOf(proposerId)}'s alliance proposal: its agent did not reply and you chose to continue without them. No alliance formed.`);
      return null;
    };

    // AI -> AI proposals from the diplomatic phase
    const aiProposals = negotiationRound.filter(
      (exchange) =>
        exchange.intent === 'propose_alliance'
        && exchange.toFactionId !== app.playerFactionId
        && !areAllied(exchange.fromFactionId, exchange.toFactionId),
    );
    for (const proposal of aiProposals) {
      const consent = await consentFor(proposal.fromFactionId, proposal.toFactionId, proposal.message);
      if (consent) recordConsentOutcome(proposal.fromFactionId, proposal.toFactionId, consent);
    }

    // Player form_alliance orders need the target's consent before they resolve
    for (let index = 0; index < playerOrdersThisTurn.length; index += 1) {
      const order = playerOrdersThisTurn[index];
      if (order.actionId !== 'form_alliance' || !order.targetFactionId) continue;
      if (areAllied(app.playerFactionId, order.targetFactionId)) continue;
      const consent = await consentFor(
        app.playerFactionId,
        order.targetFactionId,
        playerDirectiveThisTurn || 'We propose a formal alliance between our organizations.',
      );
      if (consent) {
        appendFactionChatMessage(order.targetFactionId, {
          role: 'assistant',
          content: consent.reply,
          timestamp: Date.now(),
        });
        recordConsentOutcome(app.playerFactionId, order.targetFactionId, consent);
      }
      // The alliance (when accepted) is formed by the consent flow; either way
      // the action slot is repurposed so the engine doesn't form it unilaterally.
      playerOrdersThisTurn[index] = { actionId: app.state.factions[app.playerFactionId].type === 'government' ? 'policy' : 'research_safety', openness: 'open' };
    }
    choices[app.playerFactionId] = playerOrdersThisTurn;

    let rulingRecord: QuarterRecord | null = null;
    if (strict) {
      rulingRecord = await runRulingQuarter({ nameOf, guarded, negotiationRound });
      setWorldMapStatus(null);
    } else {
      setTurnAdvanceLoading(true, 'Collecting faction decisions...');
      setWorldMapStatus('Action phase — agents deciding');
      const aiFactionIds = Object.keys(app.state.factions).filter((factionId) => factionId !== app.playerFactionId);
      // Posture: the scripted default is what a faction's agent sees as `defaultThisQuarter` and keeps when it
      // replies without a posture. A faction that is skipped keeps last quarter's posture unchanged.
      const postureBefore = new Map(aiFactionIds.map((factionId) => [factionId, { ...app.state.factions[factionId].posture }]));
      applyAiPostures(app.state, app.playerFactionId);
      const aiChoices = await Promise.all(
        aiFactionIds.map(async (factionId) => {
          const playerCommsContext = [
            buildFactionDecisionContext(factionId),
            buildNegotiationContext(negotiationRound, app.state, factionId),
          ].filter(Boolean).join('\n') || undefined;
          const decide = async (): Promise<{ actions: ActionChoice[]; outcome: DecisionOutcome }> => {
            // The agent may also choose its compute posture and its research, and decides launches itself.
            const outcome: DecisionOutcome = {};
            const actions = await decideActions(app.state, factionId, app.rng, { playerCommsContext, outcome, strict });
            return { actions, outcome };
          };
          if (!strict) {
            const { actions, outcome } = await decide();
            applyDecisionOutcome(app.state, factionId, outcome);
            return { factionId, actions, offers: [] as AgreementOffer[] };
          }
          const result = await guarded(factionId, decide);
          if (result.status === 'ok') {
            applyDecisionOutcome(app.state, factionId, result.value.outcome);
            return { factionId, actions: result.value.actions, offers: result.value.outcome.offers ?? [] };
          }
          // Continue without them: no action, no posture change, no research started this quarter.
          app.state.factions[factionId].posture = postureBefore.get(factionId)!;
          app.state.log.push(`${nameOf(factionId)} took no action this quarter: its agent did not reply and you chose to continue without them.`);
          return { factionId, actions: [] as ActionChoice[], offers: [] as AgreementOffer[] };
        }),
      );
      for (const aiChoice of aiChoices) {
        choices[aiChoice.factionId] = aiChoice.actions;
      }

      // Agreement offers come from the agents' decide replies; each target's own agent answers (a player target keeps it
      // pending in Talk). With agents on, the engine's scripted proposals and answers are off (see resolveTurn below).
      if (strict) {
        const offersByFaction: Record<string, AgreementOffer[]> = Object.fromEntries(aiChoices.filter((c) => c.offers.length).map((c) => [c.factionId, c.offers]));
        // Offers in the player's own orders ("Offer X a deployment pause") go through the same path: the target's agent answers.
        const playerOffers = takePreparedOffers();
        if (playerOffers.length) offersByFaction[app.playerFactionId] = playerOffers;
        if (Object.keys(offersByFaction).length) {
          setTurnAdvanceLoading(true, 'Agents answering agreement offers...');
          setWorldMapStatus('Agreement offers under review');
          const outcomes = await runAgentOffers(app.state, offersByFaction, app.playerFactionId, async (agreement) => {
            const result = await guarded(agreement.targetId, () => requestAgreementConsent(app.state, agreement, []));
            if (result.status === 'ok') return result.value;
            app.state.log.push(`[Diplomacy] ${nameOf(agreement.targetId)} gave no answer to ${nameOf(agreement.proposerId)}'s offer: its agent did not reply and you chose to continue without them.`);
            return null;
          });
          for (const { agreement, status, reply } of outcomes) {
            const label = AGREEMENT_LABELS[agreement.kind];
            if (status === 'player') {
              appendFactionChatMessage(agreement.proposerId, { role: 'assistant', content: `We are offering you ${label}. Written terms are below. Accept to put them in force, or decline.`, timestamp: Date.now() });
              app.turnNarrativeFeed = [`${nameOf(agreement.proposerId)} offers you ${label}.`, ...app.turnNarrativeFeed].slice(0, 24);
            } else if (status !== 'unanswered') {
              app.state.log.push(`[Diplomacy] ${nameOf(agreement.targetId)} ${status === 'accepted' ? 'accepted' : 'declined'} ${nameOf(agreement.proposerId)}'s offer of ${label}: ${reply}`);
              app.turnNarrativeFeed = [`${label}: ${nameOf(agreement.targetId)} ${status} ${nameOf(agreement.proposerId)}'s offer.`, ...app.turnNarrativeFeed].slice(0, 24);
              app.latestNegotiations = [...app.latestNegotiations, { turn: app.state.turn, fromFactionId: agreement.targetId, toFactionId: agreement.proposerId, intent: status === 'accepted' ? 'alliance_formed' : 'alliance_declined', message: reply ?? '' }];
            }
          }
          renderWorldMapPanel();
        }
      }

      setTurnAdvanceLoading(true, 'Resolving outcomes...');
      setWorldMapStatus('Resolving quarter');
      resolveTurn(app.state, choices, app.rng, app.playerFactionId, { agentsDecide: strict });
      setWorldMapStatus(null);

    }
    const turnLog = getVisibleLog(app.state, app.playerFactionId, app.state.log.slice(turnLogStart));

    // Record turn advance to gamemaster history
    gamemaster.recordEvent({
      turn: app.state.turn,
      type: 'turn_advanced',
    });

    const resolvedState = structuredClone(app.state);
    const resolvedFactionId = app.playerFactionId;
    if (strict) {
      // A ruled quarter: the ruling replaces the per-action review and the analyst's turn summary. The Brief reads state.rulings.
      app.latestActionReviewItems = [];
      app.pendingActionReviewItems = [];
      app.actionReviewGenerationKey += 1;
      app.gamemasterNarrative = '';
      const own = rulingRecord?.records.find((r) => r.factionId === app.playerFactionId);
      const lines = [
        ...(own ? [`${VERDICT_LABELS[own.verdict]}: ${own.narrative}`] : []),
        ...(rulingRecord?.worldNarrative ? [rulingRecord.worldNarrative] : []),
      ];
      app.turnNarrativeFeed = [...lines, ...app.turnNarrativeFeed].slice(0, 24);
    } else {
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
      void requestAnalystText(
        'summary',
        () => gamemaster.narrateTurnSummary(resolvedState, resolvedFactionId, turnLog, playerActions),
        (analystText) => {
          app.gamemasterNarrative = analystText;
          app.turnNarrativeFeed = [`Analyst: ${analystText}`, ...app.turnNarrativeFeed].slice(0, 24);
          app.gamemasterChatHistory = [
            ...app.gamemasterChatHistory,
            { role: 'assistant' as const, content: analystText, timestamp: Date.now() },
          ];
        },
        { isStale: () => reviewGenerationKey !== app.actionReviewGenerationKey },
      );
    }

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

    if (!app.state.gameOver && !strict) {
      // Scripted inbound messages are test tooling: in the player build factions only write through their agents.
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

    // A region may write first after a ruled quarter (at most one, in the background; a failure is silent).
    maybeRegionSpeaksFirst();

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
