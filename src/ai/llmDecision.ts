import { ACTION_POINTS_PER_TURN, OPENNESS_MULTIPLIERS, SAFETY_THRESHOLDS } from '../core/constants.js';
import { ActionChoice, ActionDefinition, GameState } from '../core/types.js';
import { ACTIONS } from '../data/actions.js';
import { FACTION_TEMPLATES } from '../data/factions.js';
import { agentDecide } from './agentClient.js';
import { requestWithRepair, type RepairValidation } from './agentRepair.js';
import { getObservedFaction } from '../core/intelligence.js';
import { activeAgreements, ensureCampaignState } from '../core/campaign.js';
import { getActionIssue, validateActionPlan } from '../core/actionRules.js';

const TARGET_REQUIRED = new Set([
  'espionage',
  'subsidize',
  'regulate',
  'form_alliance',
  'executive_order',
  'strategic_initiative',
]);
const TARGET_LAB_ONLY = new Set(['subsidize', 'regulate', 'executive_order', 'strategic_initiative']);

export type DecisionContext = {
  playerCommsContext?: string;
};

const getFactionStrategy = (factionId: string) => {
  const template = FACTION_TEMPLATES.find((item) => item.id === factionId);
  return template?.strategy;
};

const formatNumber = (value: number): number => Math.round(value * 10) / 10;

const buildPrompt = (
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
  const objective =
    faction.type === 'lab'
      ? 'Win by being first to deploy safe AGI, but avoid triggering global catastrophe.'
      : 'Maximize global safety and national influence while keeping labs aligned with safe deployment.';

  const payload = {
    objective,
    outputFormat:
      'Return JSON only as {"actions":[{"actionId":"...","openness":"open|secret","targetFactionId":"...?"}]} with no extra text.',
    constraints: {
      maxActions: ACTION_POINTS_PER_TURN,
      targetRequiredFor: Array.from(TARGET_REQUIRED),
      targetMustBeLabFor: Array.from(TARGET_LAB_ONLY),
      deployAgiRule: 'Only choose deploy_agi if canDeployAgi is true and safety thresholds are met.',
    },
    actionReference: allowedActions.map((action) => ({
      id: action.id,
      name: action.name,
      kind: action.kind,
      requiresTarget: TARGET_REQUIRED.has(action.id),
      baseResearch: action.baseResearch,
      baseResourceDelta: action.baseResourceDelta,
      scoreEffects: action.scoreEffects,
      securityLevelDelta: action.securityLevelDelta,
      exposure: action.exposure,
    })),
    opennessEffects: OPENNESS_MULTIPLIERS,
    safetyThresholds: SAFETY_THRESHOLDS,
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
      safetyScore: formatNumber(faction.safetyScore),
      exposure: formatNumber(faction.exposure),
      canDeployAgi: faction.canDeployAgi,
      hardPower: formatNumber(faction.hardPower),
      research: faction.research,
      unlockedTechs: Array.from(faction.unlockedTechs),
    },
    otherFactions: targets,
    guidance: [
      'Choose 1-2 actions that best advance the objective.',
      'If an action requires a target, choose a valid target from otherFactions.',
      'Subsidize, Regulate, Executive Order, and Strategic Initiative require a lab target.',
      'If unsure, prioritize safety when globalSafety is low.',
      'Secret actions increase exposure; high exposure can trigger detection penalties.',
    ],
    commitments: ensureCampaignState(state).factions[factionId],
    activeAgreements: activeAgreements(state, factionId),
    playerCommsContext: context?.playerCommsContext ?? null,
    roleBoundary:
      'You are the faction decision engine, not the Gamemaster. Produce action decisions only.',
  };

  return `You are a strategy game AI.\n\n${JSON.stringify(payload)}`;
};

const isDeployAgiAvailable = (state: GameState, factionId: string): boolean => {
  const faction = state.factions[factionId];
  return Boolean(
    faction?.type === 'lab'
      && faction.canDeployAgi
      && faction.safetyScore >= SAFETY_THRESHOLDS.faction
      && state.globalSafety >= SAFETY_THRESHOLDS.global,
  );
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

export const decideActionsWithLlm = async (
  state: GameState,
  factionId: string,
  context?: DecisionContext,
): Promise<ActionChoice[] | null> => {
  const faction = state.factions[factionId];
  if (!faction) return null;

  // form_alliance is excluded: AI alliances form through the diplomatic
  // consent flow (propose_alliance intent), never unilaterally.
  const allowed = ACTIONS.filter((action) => {
    if (!action.allowedFor.includes(faction.type) || action.id === 'form_alliance') return false;
    if (action.factionSpecific && action.factionSpecific !== factionId) return false;
    if (action.id === 'deploy_agi' && !isDeployAgiAvailable(state, factionId)) return false;
    return true;
  });
  const allowedSet = new Set(allowed.map((action) => action.id));
  const prompt = buildPrompt(state, factionId, allowed, context);

  // The faction's persistent Claude agent (operational tier) is the only source. An illegal reply gets
  // one repair round-trip in the same session. If it is still illegal we keep what normalisation can
  // salvage rather than discard the turn; if the agent is unavailable the caller falls back (null).
  let lastRaw: { actions?: unknown } | null = null;
  const repaired = await requestWithRepair(
    async (repairPrompt) => {
      lastRaw = await agentDecide(factionId, repairPrompt ?? prompt);
      return lastRaw;
    },
    (raw) => validateDecisionReply(raw, allowedSet, factionId, state),
    { tier: 'operational', endpoint: 'agents/decide' },
  );
  if (repaired) return repaired;
  if (lastRaw) {
    const salvaged = normalizeChoices(lastRaw, allowedSet, factionId, state);
    if (salvaged.length) return salvaged;
  }
  return null;
};
