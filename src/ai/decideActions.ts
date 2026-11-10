import { ACTIONS } from '../data/actions.js';
import { FACTION_TEMPLATES } from '../data/factions.js';
import { ACTION_POINTS_PER_TURN, SAFETY_THRESHOLDS } from '../core/constants.js';
import { chooseWindowMove, decideLaunch } from './launchPolicy.js';
import { activeLicense, ensureCampaignState, homeGovernment } from '../core/campaign.js';
import { getActionIssue } from '../core/actionRules.js';
import { chooseRegionMove } from '../core/regions.js';
import { observedCapability } from '../core/intelligence.js';
import { explainPosture } from './posturePolicy.js';
import { chooseAiResearch } from './researchPolicy.js';
import { ActionChoice, ActionDefinition, FactionState, GameState, Openness } from '../core/types.js';
import { BALANCE } from '../core/constants.js';
import { getNextRunPlan } from '../core/trainingRuns.js';
import { applyDecisionOutcome, decideActionsWithLlm, type DecisionContext } from './llmDecision.js';
import { AgentStepFailure } from './agentRetry.js';

const ACTION_MAP = new Map(ACTIONS.map((action) => [action.id, action]));

export interface DecisionDiagnostics {
  rejectedActions: number;
  rejectionReasons: Record<string, number>;
}

let decisionDiagnostics: DecisionDiagnostics = { rejectedActions: 0, rejectionReasons: {} };

export const resetDecisionDiagnostics = (): void => {
  decisionDiagnostics = { rejectedActions: 0, rejectionReasons: {} };
};

export const getDecisionDiagnostics = (): DecisionDiagnostics => ({ ...decisionDiagnostics });

const recordRejection = (reason: string): void => {
  decisionDiagnostics.rejectedActions += 1;
  decisionDiagnostics.rejectionReasons[reason] = (decisionDiagnostics.rejectionReasons[reason] ?? 0) + 1;
};

const getStrategy = (factionId: string) => {
  const template = FACTION_TEMPLATES.find((item) => item.id === factionId);
  if (!template) throw new Error(`Missing strategy for ${factionId}`);
  return template.strategy;
};

const getOpenness = (preference: number, rng: () => number): Openness =>
  rng() * 100 < preference ? 'open' : 'secret';

const labs = (state: GameState): FactionState[] =>
  Object.values(state.factions).filter((faction) => faction.type === 'lab');

const rivalLabs = (state: GameState, factionId: string): FactionState[] =>
  labs(state).filter((lab) => lab.id !== factionId);

const observedTopLab = (state: GameState, observerId: string, predicate?: (lab: FactionState) => boolean): FactionState | undefined =>
  rivalLabs(state, observerId)
    .filter((lab) => !predicate || predicate(lab))
    .sort((a, b) => observedCapability(state, observerId, b.id) - observedCapability(state, observerId, a.id))[0];

const localLabs = (state: GameState, governmentId: string): FactionState[] =>
  labs(state).filter((lab) => homeGovernment(lab.id) === governmentId);

const action = (actionId: string, openness: Openness = 'open', targetFactionId?: string): ActionChoice => ({
  actionId,
  openness,
  ...(targetFactionId ? { targetFactionId } : {}),
});

const campaignFor = (state: GameState, factionId: string) => ensureCampaignState(state).factions[factionId];

const safetyDebt = (state: GameState, faction: FactionState): number =>
  campaignFor(state, faction.id).safety.debt;

const hasSafetyPressure = (state: GameState, faction: FactionState): boolean => {
  if (faction.type !== 'lab') return false;
  const campaign = campaignFor(state, faction.id);
  return campaign.safety.stage !== 'stable'
    || safetyDebt(state, faction) >= 15
    || faction.capabilityScore - faction.safetyScore >= 12;
};

const canAfford = (faction: FactionState, definition: ActionDefinition, reserved: Record<string, number>): boolean =>
  Object.entries(definition.baseResourceDelta).every(([key, delta]) =>
    delta === undefined || delta >= 0 || faction.resources[key as keyof typeof faction.resources] + (reserved[key] ?? 0) >= -delta,
  );

const reserveCosts = (definition: ActionDefinition, reserved: Record<string, number>): void => {
  for (const [key, delta] of Object.entries(definition.baseResourceDelta)) {
    if (delta !== undefined && delta < 0) reserved[key] = (reserved[key] ?? 0) + delta;
  }
};

const fallbackFor = (faction: FactionState): ActionChoice =>
  faction.type === 'government' ? action('policy') : action('research_capabilities');

/**
 * Validate the complete two-action plan against shared capital/resources and
 * per-turn campaign limits. Invalid LLM output and heuristic edge cases are
 * replaced with a legal research/policy action.
 */
const normalizeChoices = (state: GameState, faction: FactionState, choices: ActionChoice[]): ActionChoice[] => {
  const campaign = campaignFor(state, faction.id);
  const reserved: Record<string, number> = {};
  const accepted: ActionChoice[] = [];
  const acceptedIds = new Set<string>();

  for (const proposed of choices.slice(0, ACTION_POINTS_PER_TURN)) {
    const definition = ACTION_MAP.get(proposed.actionId);
    if (!definition || acceptedIds.has(proposed.actionId) && definition.factionSpecific) {
      recordRejection(!definition ? 'unknown_action' : 'duplicate_special');
      continue;
    }
    const candidate = { ...proposed };
    // Decisions are prepared for the upcoming resolution window; validate
    // cooldowns and agreement coverage one turn ahead.
    const issue = getActionIssue(state, faction.id, candidate, state.turn + 1);
    if (issue || !canAfford(faction, definition, reserved)) {
      recordRejection(issue ? 'action_issue' : 'shared_cost');
      continue;
    }
    if (candidate.actionId === 'deploy_products' && (campaign.products + accepted.filter((c) => c.actionId === 'deploy_products').length >= 3 || acceptedIds.has('deploy_products'))) {
      recordRejection('product_limit');
      continue;
    }
    if (candidate.actionId === 'build_compute' && campaign.projects.length + accepted.filter((c) => c.actionId === 'build_compute').length >= 2) {
      recordRejection('project_limit');
      continue;
    }
    if (candidate.actionId === 'hardware_partnership' && campaign.leases.length + accepted.filter((c) => c.actionId === 'hardware_partnership').length >= 2) {
      recordRejection('lease_limit');
      continue;
    }
    accepted.push(candidate);
    acceptedIds.add(candidate.actionId);
    reserveCosts(definition, reserved);
    if (candidate.actionId === 'deploy_agi') return accepted;
  }

  const fallbacks = [fallbackFor(faction), action(faction.type === 'government' ? 'counterintel' : 'research_safety')];
  for (const candidate of fallbacks) {
    if (accepted.length >= ACTION_POINTS_PER_TURN) break;
    const definition = ACTION_MAP.get(candidate.actionId);
    if (!definition || getActionIssue(state, faction.id, candidate) || !canAfford(faction, definition, reserved)) continue;
    accepted.push(candidate);
    reserveCosts(definition, reserved);
  }
  while (accepted.length < ACTION_POINTS_PER_TURN) accepted.push(fallbackFor(faction));
  return accepted;
};

/**
 * Primary lab move. Research now flows from posture every quarter (see posturePolicy.ts), so sprints are
 * occasional top-ups (5 capital for 35% of a track's quarterly output) rather than the main source of
 * research. Returns null when nothing urgent applies and no sprint is due.
 */
const chooseLabResearch = (state: GameState, faction: FactionState, strategy: ReturnType<typeof getStrategy>): ActionChoice | null => {
  const campaign = campaignFor(state, faction.id);
  const deficit = safetyDebt(state, faction);
  const safetyDue = hasSafetyPressure(state, faction);
  // Give each lab a stable research identity on first planning.  This only
  // fills the optional default; a player or engine-provided doctrine remains
  // authoritative and is never overwritten.
  if (!faction.researchDoctrine) {
    faction.researchDoctrine = faction.id === 'us_lab_a'
      ? 'reasoning'
      : faction.id === 'us_lab_b'
        ? 'agents'
        : 'scaling';
  }
  const { reasons } = explainPosture(state, faction.id);
  const needAssurance = reasons.assuranceDrop || reasons.bandAboveTolerance;

  // Launch policy (src/ai/launchPolicy.ts): announce or launch only while the persona's launch-risk
  // tolerance holds; otherwise keep doing safety work. announceDeployment schedules launch two turns later.
  if (faction.canDeployAgi) {
    if (decideLaunch(state, faction.id).launch && getActionIssue(state, faction.id, action('deploy_agi', 'open'), state.turn + 1) === null) {
      return action('deploy_agi', 'open');
    }
  }
  if (campaign.safety.stage === 'crisis' && faction.resources.capital >= 6) return action('contain_incident', 'open');
  if ((campaign.safety.stage === 'warning' || campaign.safety.stage === 'incident') && faction.resources.capital >= 4) return action('investigate_safety', 'open');
  if (deficit >= 25) return action('safety_pause', 'open');

  // Occasional sprints, staggered by faction so rivals do not all sprint in the same quarter.
  const stagger = FACTION_TEMPLATES.findIndex((item) => item.id === faction.id);
  // A lab with spare capital (beyond what its next run needs) turns it into research every quarter.
  const slot = (state.turn + stagger) % 3 === 0 || faction.resources.capital >= BALANCE.economy.aiSurplusCapital + runNeeds(state, faction).reserve;
  if (faction.resources.capital >= 15 + runNeeds(state, faction).reserve) {
    if (needAssurance && (state.turn + stagger) % 2 === 0) return action('research_safety', 'open');
    if (slot && safetyDue) return action('research_safety', getOpenness(strategy.opennessPreference, () => 0.25));
    if (slot) return action('research_capabilities', getOpenness(strategy.opennessPreference, () => 0.25));
  }
  return null;
};

/**
 * Training-run awareness for scripted labs (R4). Compute grows toward the next run's threshold (and no further than
 * a modest margin past it: owned compute is expensive), and capital for a run that is nearly funded is kept back
 * so builds, leases and sprints do not starve it.
 */
export const runNeeds = (state: GameState, faction: FactionState): { computeWanted: number; reserve: number } => {
  const plan = getNextRunPlan(state, faction.id);
  if (!plan) return { computeWanted: 60, reserve: 0 };
  const computeWanted = Math.max(60, plan.requirements.threshold + BALANCE.runs.aiComputeMargin);
  const reserve = !plan.running && plan.funded >= 0.6 ? plan.requirements.capital : 0;
  return { computeWanted, reserve };
};

const chooseLabSecondary = (state: GameState, faction: FactionState, strategy: ReturnType<typeof getStrategy>, rng: () => number): ActionChoice => {
  const campaign = campaignFor(state, faction.id);
  const lowRunway = campaign.netIncome < 0 && campaign.runway !== null && campaign.runway <= 3;
  const productReady = (campaign.cooldowns.deploy_products ?? -1) <= state.turn + 1;
  const { computeWanted, reserve } = runNeeds(state, faction);
  const spendable = faction.resources.capital - reserve;
  const needCompute = faction.resources.compute < computeWanted;
  const stateResourcesReady = (campaign.cooldowns.state_resources ?? -1) <= state.turn;
  // Revenue first when capital is short (products pay for runs), but compute is only added while the next run needs it.
  if (faction.resources.capital < 30 || lowRunway) {
    if (campaign.products < 3 && faction.resources.capital >= 8 && productReady) return action('deploy_products', 'open');
    if (faction.id === 'cn_lab' && needCompute && spendable >= 4 && stateResourcesReady) return action('state_resources', 'secret');
  }
  if (faction.id === 'us_lab_b' && campaign.products < 2 && faction.resources.capital >= 8 && productReady && state.turn >= 4) return action('deploy_products', 'open');
  if (needCompute && campaign.projects.length < 2 && spendable >= 12) return action('build_compute', 'open');
  if (needCompute && campaign.leases.length < 2 && spendable >= 4) return action('hardware_partnership', getOpenness(strategy.opennessPreference, rng));
  if (faction.id === 'cn_lab' && needCompute && spendable >= 4 && stateResourcesReady) return action('state_resources', 'secret');
  if (faction.opsec < 45 && spendable >= 5) return action('defensive_measures', 'open');
  if (faction.safetyScore < 75) return action('publish_research', 'open');
  if (faction.id === 'us_lab_a' && faction.resources.trust < 78 && (campaign.cooldowns.open_research ?? -1) <= state.turn) return action('open_research', 'open');
  if (faction.id === 'us_lab_b' && strategy.riskTolerance > 50 && faction.resources.compute > 70 && (campaign.cooldowns.move_fast ?? -1) <= state.turn && rng() < 0.25) return action('move_fast', 'secret');
  return action('policy', 'open');
};

/**
 * R6 moves in character. The US Executive restrains a foreign lab that is keeping pace with its own labs
 * (unless that lab holds its license); the PRC Executive mobilises DeepCent when it is not leading.
 */
const chooseGovernmentSpecial = (state: GameState, faction: FactionState, local: FactionState[], external: FactionState | undefined): ActionChoice | null => {
  const campaign = campaignFor(state, faction.id);
  if (state.turn < 3 || faction.resources.capital < 20) return null;
  if (faction.id === 'us_gov' && external && activeLicense(state, external.id)?.proposerId !== faction.id) {
    const best = Math.max(0, ...local.map((lab) => observedCapability(state, faction.id, lab.id)));
    const choice = action('export_controls', 'open', external.id);
    if (observedCapability(state, faction.id, external.id) >= best - 3 && (campaign.cooldowns.export_controls ?? -1) <= state.turn && getActionIssue(state, faction.id, choice, state.turn + 1) === null) return choice;
  }
  if (faction.id === 'cn_gov') {
    const deepcent = state.factions.cn_lab;
    const lead = Math.max(...labs(state).filter((lab) => lab.id !== 'cn_lab').map((lab) => lab.capabilityScore));
    const choice = action('state_mobilization', 'open');
    if (deepcent && deepcent.capabilityScore < lead && (campaign.cooldowns.state_mobilization ?? -1) <= state.turn && getActionIssue(state, faction.id, choice, state.turn + 1) === null) return choice;
  }
  return null;
};

const chooseGovernmentActions = (state: GameState, faction: FactionState, rng: () => number): ActionChoice[] => {
  const strategy = getStrategy(faction.id);
  const local = localLabs(state, faction.id);
  const campaign = campaignFor(state, faction.id);
  const uncovered = local.find((lab) => (campaign.regulatoryCoverage[lab.id] ?? -1) < state.turn);
  const external = observedTopLab(state, faction.id, (lab) => homeGovernment(lab.id) !== faction.id);
  const topLegal = [uncovered, external].find((target) => target && getActionIssue(state, faction.id, action('regulate', 'open', target.id), state.turn + 1) === null);
  const choices: ActionChoice[] = [];

  if (faction.resources.capital < 30) choices.push(action('policy', 'open'));
  else if (topLegal && (state.globalSafety < SAFETY_THRESHOLDS.global || !uncovered)) choices.push(action('regulate', 'open', topLegal.id));
  else if (faction.resources.capital >= 8 && local.length > 0) {
    const target = [...local].sort((a, b) => observedCapability(state, faction.id, a.id) - observedCapability(state, faction.id, b.id))[0];
    choices.push(action('subsidize', 'open', target.id));
  }
  else choices.push(action('policy', 'open'));

  const special = chooseGovernmentSpecial(state, faction, local, external);
  if (special) choices.push(special);
  else if (state.globalSafety < SAFETY_THRESHOLDS.global && faction.id === 'us_gov' && external && (campaign.cooldowns.executive_order ?? -1) <= state.turn) {
    const choice = action('executive_order', 'open', external.id);
    if (!getActionIssue(state, faction.id, choice, state.turn + 1)) choices.push(choice);
  } else if (faction.resources.capital < 35) choices.push(action('secure_funding', 'open'));
  else if (strategy.espionageFocus > 35 && external) choices.push(action('espionage', 'secret', external.id));
  else choices.push(action('research_safety', 'open'));

  if (faction.id === 'cn_gov' && local.length > 0 && faction.resources.capital >= 10 && rng() < 0.3) {
    choices[1] = action('strategic_initiative', 'open', local[0].id);
  }
  // R8: a bounded region move (pressure or courting) every few quarters, in the free slot or in place of a plain policy move.
  const regionMove = chooseRegionMove(state, faction.id, rng);
  if (regionMove) {
    const slot = !special && choices[1]?.actionId !== 'strategic_initiative' ? 1 : ['policy', 'subsidize'].includes(choices[0].actionId) ? 0 : -1;
    if (slot >= 0) choices[slot] = regionMove;
  }
  return choices;
};

/** Deterministic, campaign-aware fallback planner. */
export const decideActionsHeuristic = (state: GameState, factionId: string, rng: () => number): ActionChoice[] => {
  const faction = state.factions[factionId];
  if (!faction) return [];
  // Research bets: a scripted faction picks a project for every idle track (src/ai/researchPolicy.ts).
  chooseAiResearch(state, factionId, rng);
  const strategy = getStrategy(factionId);
  const labPrimary = faction.type === 'lab' ? chooseLabResearch(state, faction, strategy) : null;
  const raw = faction.type === 'lab'
    ? [labPrimary ?? chooseLabSecondary(state, faction, strategy, rng), labPrimary ? chooseLabSecondary(state, faction, strategy, rng) : action('policy', 'open')]
    : chooseGovernmentActions(state, faction, rng);
  // R8: scripted labs court a region now and then when they have capital to spare.
  if (faction.type === 'lab' && raw[0]?.actionId !== 'deploy_agi') {
    const regionMove = chooseRegionMove(state, factionId, rng);
    if (regionMove) raw[1] = regionMove;
  }
  // Deployment-window moves (R5) take the secondary slot, or the first slot for governments.
  const windowMove = chooseWindowMove(state, factionId);
  if (windowMove) raw[faction.type === 'lab' ? 1 : 0] = windowMove;
  return normalizeChoices(state, faction, raw);
};

/**
 * Plan a faction's quarter through its agent.
 *
 * Strict (the player build): the agent is the only source. Nothing falls back to scripted behaviour: a failed
 * call throws `AgentStepFailure` (see llmDecision) for the turn flow to pause on, and research is whatever the
 * agent chose (the caller applies `outcome.research`); an idle track the agent leaves out stays idle this quarter.
 *
 * Not strict (`?no_llm=1`, the CLI, tests): the scripted planner covers a missing agent, and the persona
 * research policy fills every idle track the agent did not choose.
 */
export const decideActions = async (
  state: GameState,
  factionId: string,
  rng: () => number,
  context?: DecisionContext,
): Promise<ActionChoice[]> => {
  const faction = state.factions[factionId];
  if (!faction) return [];
  const strict = Boolean(context?.strict);
  const outcome = context?.outcome ?? {};
  const llmChoices = await decideActionsWithLlm(state, factionId, { ...context, outcome });
  if (!strict) {
    // The agent's own picks start first; the persona policy fills whatever is still idle.
    applyDecisionOutcome(state, factionId, { research: outcome.research });
    delete outcome.research;
    chooseAiResearch(state, factionId, rng);
  }
  if (llmChoices && llmChoices.length > 0) return normalizeChoices(state, faction, llmChoices);
  if (strict) throw new AgentStepFailure(`${faction.name} did not deliver a decision.`);
  const fallback = decideActionsHeuristic(state, factionId, rng);
  // The lab's own launch question was answered "hold" (or failed): the scripted planner must not launch for it.
  if (outcome.launch && !outcome.launch.launch) {
    return normalizeChoices(state, faction, fallback.map((choice) => (choice.actionId === 'deploy_agi' ? action('research_safety') : choice)));
  }
  return fallback;
};
