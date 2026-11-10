import { ACTION_POINTS_PER_TURN, BALANCE, OPENNESS_MULTIPLIERS } from '../core/constants.js';
import { ActionChoice, ActionDefinition, GameState, Posture } from '../core/types.js';
import { ACTIONS } from '../data/actions.js';
import { FACTION_TEMPLATES } from '../data/factions.js';
import { agentDecide, agentLaunchDecision } from './agentClient.js';
import { requestWithRepair, type RepairValidation } from './agentRepair.js';
import { AgentInvalidReplyError, AgentUnavailableError, getAgentStatus, recordAgentFailure } from './agentStatus.js';
import { setPosture } from '../core/posture.js';
import { getObservedFaction } from '../core/intelligence.js';
import { activeAgreements, ensureCampaignState } from '../core/campaign.js';
import { getActionIssue, validateActionPlan } from '../core/actionRules.js';
import {
  TARGET_LAB_ONLY,
  TARGET_REQUIRED,
  WINDOW_MOVE_IDS,
  governmentSection,
  ownRiskSection,
  postureSection,
  researchSection,
  rivalLabsSection,
  windowSection,
} from './agentContext.js';
import { buildLaunchPrompt, launchQuestion } from './launchPrompt.js';
import { AgentStepFailure } from './agentRetry.js';
import { applyResearchChoices, researchChoicesSection, validateResearchReply, type ResearchReply } from './researchChoices.js';

export type DecisionOutcome = {
  /** A valid compute posture the agent chose for this quarter (three integers summing to 100). Not yet clamped by inertia. */
  posture?: Posture;
  /**
   * Set when the lab could announce or launch and the strategic launch decision was asked. `launch: false` also
   * covers a failed call (after one retry): the lab does not launch this quarter.
   */
  launch?: { launch: boolean; reasoning: string; failed?: boolean };
  /** Bets the agent chose to start on idle tracks (validated; applied with `applyDecisionOutcome`). A track it left out stays idle. */
  research?: ResearchReply;
};

export type DecisionContext = {
  playerCommsContext?: string;
  /** Filled in by `decideActionsWithLlm`; the caller reads the posture and launch result from it. */
  outcome?: DecisionOutcome;
  /**
   * Player build: the agent is the only source. A failed call (after the one repair round-trip), a launch
   * question that could not be answered or no reply at all throws `AgentStepFailure` instead of returning
   * null, so the turn flow can pause and offer Retry rather than substitute scripted behaviour.
   */
  strict?: boolean;
};

const getFactionStrategy = (factionId: string) => {
  const template = FACTION_TEMPLATES.find((item) => item.id === factionId);
  return template?.strategy;
};

const formatNumber = (value: number): number => Math.round(value * 10) / 10;

/** Actions the decide reply may use. Launching is a separate strategic question (see `askLaunchDecision`). */
const allowedActionsFor = (state: GameState, factionId: string): ActionDefinition[] => {
  const faction = state.factions[factionId];
  // form_alliance is excluded: AI alliances form through the diplomatic consent flow (propose_alliance intent),
  // never unilaterally.
  return ACTIONS.filter((action) => {
    if (!action.allowedFor.includes(faction.type) || action.id === 'form_alliance' || action.id === 'deploy_agi') return false;
    if (action.factionSpecific && action.factionSpecific !== factionId) return false;
    return true;
  });
};

export const buildDecisionPrompt = (
  state: GameState,
  factionId: string,
  allowedActions: ActionDefinition[],
  context?: DecisionContext,
): string => {
  const faction = state.factions[factionId];
  const targets = Object.values(state.factions)
    .filter((f) => f.id !== factionId)
    .map((f) => ({
      id: f.id,
      name: f.name,
      type: f.type,
      intelligence: getObservedFaction(state, factionId, f.id),
    }));

  const strategy = getFactionStrategy(factionId);
  const isLab = faction.type === 'lab';
  const objective = isLab
    ? 'Be first to launch AGI and have the launch hold, without a catastrophe and without being overtaken. Launching is a gamble you judge from a risk band.'
    : 'Keep AI development under your authority and safe: license labs, oversee them, and win by control, a governed transition or a trusted coalition.';

  // Window moves are listed under `deploymentWindow` with their legal targets; everything else here.
  const catalog = allowedActions.filter((action) => !(WINDOW_MOVE_IDS as readonly string[]).includes(action.id));
  const blocked: Array<{ id: string; reason: string }> = [];
  const available = catalog.filter((action) => {
    if (TARGET_REQUIRED.has(action.id)) return true; // legality depends on the target you pick
    const issue = getActionIssue(state, factionId, { actionId: action.id, openness: 'open' }, state.turn + 1);
    if (issue) blocked.push({ id: action.id, reason: issue });
    return !issue;
  });

  const payload = {
    objective,
    outputFormat:
      'Return JSON only: {"actions":[{"actionId":"...","openness":"open|secret","targetFactionId":"...?"}],"posture":{"capability":N,"safety":N,"products":N}?,"research":{"capability":"<betId>"?,"safety":"<betId>"?}?} with no extra text. "posture" and "research" are optional.',
    constraints: {
      maxActions: ACTION_POINTS_PER_TURN,
      targetRequiredFor: Array.from(TARGET_REQUIRED),
      targetMustBeLabFor: Array.from(TARGET_LAB_ONLY),
      launchRule: 'Do not choose deploy_agi here: announcing and launching AGI is decided in a separate question when you are able to.',
      windowMoveRule: 'share_safety, injunction and sabotage may only be chosen from deploymentWindow.legalWindowMoves; there are none when no window is open.',
      researchRule: 'Optional. For an idle track listed under researchChoices.idleTracks, name the bet id (from researchChoices.choices) to start on it. Leave a track out to keep it idle this quarter. A fork option closes its siblings for the campaign and is public.',
      postureRule: `Optional. Three integers that sum to 100. At most ${BALANCE.posture.inertia} points may move from ranLastQuarter; a larger change is cut back. Omit "posture" to keep defaultThisQuarter.`,
    },
    actionReference: available.map((action) => ({
      id: action.id,
      name: action.name,
      kind: action.kind,
      requiresTarget: TARGET_REQUIRED.has(action.id),
      cost: action.baseResourceDelta,
      scoreEffects: action.scoreEffects,
      exposure: action.exposure,
    })),
    unavailableThisQuarter: blocked,
    opennessEffects: OPENNESS_MULTIPLIERS,
    turn: { year: state.year, quarter: state.quarter, index: state.turn },
    globalSafety: formatNumber(state.globalSafety),
    faction: {
      id: faction.id,
      name: faction.name,
      type: faction.type,
      strategy,
      resources: faction.resources,
      safetyCulture: formatNumber(faction.safetyCulture),
      opsec: formatNumber(faction.opsec),
      capabilityScore: formatNumber(faction.capabilityScore),
      assurance: formatNumber(faction.safetyScore),
      exposure: formatNumber(faction.exposure),
      hardPower: formatNumber(faction.hardPower),
      unlockedTechs: Array.from(faction.unlockedTechs),
    },
    posture: postureSection(faction),
    research: researchSection(state, factionId),
    ...(isLab
      ? { launchRisk: ownRiskSection(state, factionId), labs: rivalLabsSection(state, factionId) }
      : { governance: governmentSection(state, factionId) }),
    deploymentWindow: windowSection(state, factionId),
    otherFactions: targets,
    ...researchChoicesSection(state, factionId),
    guidance: [
      `Choose 1-${ACTION_POINTS_PER_TURN} actions that best advance the objective, and adjust your compute posture only when the situation calls for it.`,
      'Research output is split by posture: safety share buys validation (assurance), capability share buys frontier steps. A new lab milestone cuts assurance, so plan safety share before you ship.',
      'If an action requires a target, choose a valid target from otherFactions.',
      'Secret actions increase exposure; high exposure can trigger detection penalties.',
      ...(isLab ? [] : ['An injunction is for a visibly dangerous launch band only, at most once per window.']),
    ],
    commitments: ensureCampaignState(state).factions[factionId],
    activeAgreements: activeAgreements(state, factionId),
    playerCommsContext: context?.playerCommsContext ?? null,
    roleBoundary:
      'You are the faction decision engine, not the Gamemaster. Produce action decisions, an optional posture and optional research choices only.',
  };

  return `You are a strategy game AI.\n\n${JSON.stringify(payload)}`;
};

/** A lab may launch AGI once it has the breakthrough. There is no safety threshold: launching is a gamble (R3). */
const isDeployAgiAvailable = (state: GameState, factionId: string): boolean => {
  const faction = state.factions[factionId];
  return Boolean(faction?.type === 'lab' && faction.canDeployAgi);
};

export const normalizeChoices = (
  raw: unknown,
  allowedActions: Set<string>,
  factionId: string,
  state: GameState,
): ActionChoice[] => {
  if (!raw || typeof raw !== 'object') return [];
  const faction = state.factions[factionId];
  if (!faction) return [];
  const obj = raw as { actions?: unknown };
  if (!Array.isArray(obj.actions)) return [];

  const normalized: ActionChoice[] = [];
  for (const item of obj.actions) {
    if (!item || typeof item !== 'object') continue;
    const choice = item as { actionId?: unknown; openness?: unknown; targetFactionId?: unknown };
    const actionId = String(choice.actionId ?? '').trim();
    if (!allowedActions.has(actionId)) continue;
    const action = ACTIONS.find((candidate) => candidate.id === actionId);
    if (!action || action.id === 'form_alliance' || !action.allowedFor.includes(faction.type)) continue;
    if (action.factionSpecific && action.factionSpecific !== factionId) continue;
    if (actionId === 'deploy_agi' && !isDeployAgiAvailable(state, factionId)) continue;
    const openness = choice.openness === 'secret' ? 'secret' : 'open';

    let targetFactionId = typeof choice.targetFactionId === 'string' ? choice.targetFactionId.trim() : '';
    if (TARGET_REQUIRED.has(actionId)) {
      const target = targetFactionId ? state.factions[targetFactionId] : undefined;
      if (!target || target.id === factionId || (TARGET_LAB_ONLY.has(actionId) && target.type !== 'lab')) {
        continue;
      }
    } else {
      targetFactionId = '';
    }

    normalized.push({
      actionId,
      openness,
      targetFactionId: targetFactionId || undefined,
    });
  }

  const trimmed = normalized.slice(0, ACTION_POINTS_PER_TURN);
  const fallbackActionId = faction?.type === 'government' ? 'policy' : 'research_capabilities';
  const fallback: ActionChoice = { actionId: fallbackActionId, openness: 'open' };

  while (trimmed.length < ACTION_POINTS_PER_TURN && allowedActions.has(fallbackActionId)) {
    trimmed.push({ ...fallback });
  }

  return trimmed;
};

/**
 * Check an agent's raw decision against the engine's legality rules (getActionIssue, and the shared
 * budget across slots via validateActionPlan). A rejection carries a message fit to send back to the
 * agent for its one repair round-trip. A valid reply yields the normalised, slot-filled choices.
 */
export const validateDecisionReply = (
  raw: unknown,
  allowedActions: Set<string>,
  factionId: string,
  state: GameState,
): RepairValidation<ActionChoice[]> => {
  const list = raw && typeof raw === 'object' ? (raw as { actions?: unknown }).actions : undefined;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, message: 'Reply must be {"actions":[{"actionId","openness","targetFactionId?"}]} with at least one action.' };
  }

  const problems: string[] = [];
  const choices: ActionChoice[] = [];
  list.slice(0, ACTION_POINTS_PER_TURN).forEach((item, index) => {
    const entry = (item && typeof item === 'object' ? item : {}) as {
      actionId?: unknown; openness?: unknown; targetFactionId?: unknown;
    };
    const actionId = String(entry.actionId ?? '').trim();
    const slot = `Action ${index + 1} (${actionId || 'missing actionId'})`;
    if (!allowedActions.has(actionId)) {
      problems.push(`${slot}: not an available action this turn. Available: ${[...allowedActions].join(', ')}.`);
      return;
    }
    const targetFactionId = typeof entry.targetFactionId === 'string' && entry.targetFactionId.trim()
      ? entry.targetFactionId.trim()
      : undefined;
    const choice: ActionChoice = {
      actionId,
      openness: entry.openness === 'secret' ? 'secret' : 'open',
      targetFactionId: TARGET_REQUIRED.has(actionId) ? targetFactionId : undefined,
    };
    const issue = getActionIssue(state, factionId, choice, state.turn + 1);
    if (issue) problems.push(`${slot}: ${issue}`);
    else choices.push(choice);
  });

  if (!problems.length) {
    const planIssue = validateActionPlan(state, factionId, choices);
    if (planIssue) problems.push(planIssue);
  }
  if (problems.length) return { ok: false, message: problems.join('\n') };

  const normalized = normalizeChoices(raw, allowedActions, factionId, state);
  return normalized.length ? { ok: true, value: normalized } : { ok: false, message: 'No usable actions in the reply.' };
};

/**
 * Validate the optional `posture` of a decide reply: three integers, each 0-100, summing to 100. A missing
 * posture is fine (the scripted policy's posture applies). The 30-point inertia limit is not a rejection:
 * `setPosture` cuts a larger move back to the limit.
 */
export const validatePostureReply = (raw: unknown): RepairValidation<Posture | null> => {
  const posture = raw && typeof raw === 'object' ? (raw as { posture?: unknown }).posture : undefined;
  if (posture === undefined || posture === null) return { ok: true, value: null };
  const shape = 'Reply "posture" must be {"capability":N,"safety":N,"products":N}: three integers that sum to 100.';
  if (typeof posture !== 'object' || Array.isArray(posture)) return { ok: false, message: shape };
  const p = posture as Record<string, unknown>;
  const keys = ['capability', 'safety', 'products'] as const;
  const values = keys.map((key) => p[key]);
  if (!values.every((v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100)) return { ok: false, message: shape };
  const sum = (values as number[]).reduce((a, b) => a + b, 0);
  if (sum !== 100) return { ok: false, message: `${shape} Yours sums to ${sum}.` };
  return { ok: true, value: { capability: p.capability as number, safety: p.safety as number, products: p.products as number } };
};

/** Apply what the agent chose besides actions: its compute posture (clamped to the inertia limit by `setPosture`) and its research bets (`chooseResearch`). */
export const applyDecisionOutcome = (state: GameState, factionId: string, outcome: DecisionOutcome): void => {
  if (outcome.posture && state.factions[factionId]) setPosture(state, factionId, outcome.posture);
  if (outcome.research) applyResearchChoices(state, factionId, outcome.research);
};

const LAUNCH_ATTEMPTS = 2;

/**
 * Strategic tier: ask the lab whether to announce or launch now. One retry; if the call still fails the lab
 * does not launch this quarter and the failure is recorded in agent status. Returns null when no question
 * applies (or under ?no_llm=1, where the scripted launch policy decides).
 */
export const askLaunchDecision = async (
  state: GameState,
  factionId: string,
): Promise<NonNullable<DecisionOutcome['launch']> | null> => {
  const phase = launchQuestion(state, factionId);
  if (!phase) return null;
  const prompt = buildLaunchPrompt(state, factionId, phase);
  let lastError = 'no reply';
  for (let attempt = 1; attempt <= LAUNCH_ATTEMPTS; attempt += 1) {
    try {
      const decision = await agentLaunchDecision(factionId, prompt);
      if (decision === null) return null; // no_llm: the scripted policy decides
      return { launch: decision.launch, reasoning: decision.reasoning };
    } catch (error) {
      if (!(error instanceof AgentUnavailableError || error instanceof AgentInvalidReplyError)) throw error;
      lastError = error.message;
    }
  }
  recordAgentFailure('strategic', 'agents/launch-decision', 'unavailable', `No launch this quarter for ${factionId}: ${lastError}`);
  return { launch: false, reasoning: 'The launch decision could not be obtained, so the lab holds this quarter.', failed: true };
};

export const decideActionsWithLlm = async (
  state: GameState,
  factionId: string,
  context?: DecisionContext,
): Promise<ActionChoice[] | null> => {
  const faction = state.factions[factionId];
  if (!faction) return null;

  // A lab that can announce or launch is asked first, as its own strategic question (not inside the decide reply).
  const launch = await askLaunchDecision(state, factionId);
  if (launch && context?.outcome) context.outcome.launch = launch;
  if (context?.strict && launch?.failed) {
    throw new AgentStepFailure(`The launch decision could not be obtained (${getAgentStatus().strategic.lastFailureReason ?? 'no reply'}).`);
  }

  const allowed = allowedActionsFor(state, factionId);
  const allowedSet = new Set(allowed.map((action) => action.id));
  const prompt = buildDecisionPrompt(state, factionId, allowed, context);

  // The faction's persistent Claude agent (operational tier) is the only source. An illegal reply gets
  // one repair round-trip in the same session. If it is still illegal we keep what normalisation can
  // salvage rather than discard the turn; if the agent is unavailable the caller falls back (null).
  let lastRaw: { actions?: unknown } | null = null;
  let posture: Posture | null = null;
  let research: ResearchReply | null = null;
  const repaired = await requestWithRepair(
    async (repairPrompt) => {
      lastRaw = await agentDecide(factionId, repairPrompt ?? prompt);
      return lastRaw;
    },
    (raw) => {
      const actions = validateDecisionReply(raw, allowedSet, factionId, state);
      const postureCheck = validatePostureReply(raw);
      const researchCheck = validateResearchReply(raw, state, factionId);
      if (actions.ok && postureCheck.ok && researchCheck.ok) {
        posture = postureCheck.value;
        research = researchCheck.value;
        return actions;
      }
      return {
        ok: false,
        message: [!actions.ok ? actions.message : '', !postureCheck.ok ? postureCheck.message : '', !researchCheck.ok ? researchCheck.message : ''].filter(Boolean).join('\n'),
      };
    },
    { tier: 'operational', endpoint: 'agents/decide' },
  );
  let choices: ActionChoice[] | null = repaired;
  if (!choices && lastRaw) {
    const salvaged = normalizeChoices(lastRaw, allowedSet, factionId, state);
    if (salvaged.length) choices = salvaged;
    // A posture that stayed invalid after repair is dropped: the scripted posture applies.
    const salvagedPosture = validatePostureReply(lastRaw);
    posture = salvagedPosture.ok ? salvagedPosture.value : null;
    // Research that stayed invalid after repair is dropped: those tracks stay idle this quarter.
    const salvagedResearch = validateResearchReply(lastRaw, state, factionId);
    research = salvagedResearch.ok ? salvagedResearch.value : null;
  }
  if (posture && context?.outcome) context.outcome.posture = posture;
  if (research && context?.outcome) context.outcome.research = research;
  if (!choices && context?.strict) {
    const status = getAgentStatus().operational;
    throw new AgentStepFailure(`${state.factions[factionId]?.name ?? factionId} did not deliver a usable decision (${status.lastFailureReason ?? 'no reply'}).`);
  }

  if (launch?.launch) {
    // Announce or launch: deploy_agi goes last, as the engine stops reading a plan after it.
    const others = (choices ?? []).filter((choice) => choice.actionId !== 'deploy_agi').slice(0, ACTION_POINTS_PER_TURN - 1);
    return [...others, { actionId: 'deploy_agi', openness: 'open' }];
  }
  return choices;
};
