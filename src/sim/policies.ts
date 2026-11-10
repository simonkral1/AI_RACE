/**
 * Scripted policies for the balance harness. Developer tooling only.
 *
 * A policy maps (state, factionId, rng) to a quarterly plan. All scripted
 * policies return legal action lists (checked with getActionIssue against the
 * next turn, the way the decision pipeline validates prepared moves).
 */
import { ACTIONS } from '../data/actions.js';
import { decideActionsHeuristic, runNeeds } from '../ai/decideActions.js';
import { choosePosture } from '../ai/posturePolicy.js';
import { chooseAiResearch } from '../ai/researchPolicy.js';
import { ACTION_POINTS_PER_TURN } from '../core/constants.js';
import { ensureCampaignState, homeGovernment } from '../core/campaign.js';
import { getActionIssue } from '../core/actionRules.js';
import { REGION_ACTIONS, REGION_ASSET_IDS } from '../core/regions.js';
import { observedCapability } from '../core/intelligence.js';
import { bandMidpoint, getGeneration, getLaunchRiskBand } from '../core/risk.js';
import type { ActionChoice, FactionState, GameState, Openness, Posture } from '../core/types.js';

export type { Posture };

export interface PolicyResult {
  actions: ActionChoice[];
  posture?: Posture;
}

export type Policy = (state: GameState, factionId: string, rng: () => number) => PolicyResult | Promise<PolicyResult>;

export const POLICY_NAMES = ['heuristic', 'passive', 'randomLegal', 'rush', 'safetyFirst', 'balanced'] as const;
export type PolicyName = (typeof POLICY_NAMES)[number];

const ACTION_MAP = new Map(ACTIONS.map((a) => [a.id, a]));
const COMMITMENT_LIMITED = new Set(['deploy_products', 'build_compute', 'hardware_partnership']);
const TARGETED = new Set(['espionage', 'subsidize', 'regulate', 'executive_order', 'strategic_initiative', 'form_alliance', 'export_controls']);

const act = (actionId: string, openness: Openness = 'open', targetFactionId?: string): ActionChoice => ({
  actionId,
  openness,
  ...(targetFactionId ? { targetFactionId } : {}),
});

const issueOf = (state: GameState, factionId: string, choice: ActionChoice): string | null =>
  getActionIssue(state, factionId, choice, state.turn + 1);

const campaignOf = (state: GameState, factionId: string) => ensureCampaignState(state).factions[factionId];

/** Every legal (action, openness, target) triple for a faction this quarter. */
export const enumerateLegalActions = (state: GameState, factionId: string): ActionChoice[] => {
  const faction = state.factions[factionId];
  if (!faction) return [];
  const targets = Object.keys(state.factions).filter((id) => id !== factionId);
  const out: ActionChoice[] = [];
  for (const def of ACTIONS) {
    if (!def.allowedFor.includes(faction.type)) continue;
    const candidates = TARGETED.has(def.id) ? targets : [undefined];
    if (REGION_ACTIONS.has(def.id)) {
      // Region moves are always public and name a region rather than a faction.
      for (const assetId of REGION_ASSET_IDS) {
        const choice: ActionChoice = { actionId: def.id, openness: 'open', targetRegionId: assetId };
        if (issueOf(state, factionId, choice) === null) out.push(choice);
      }
      continue;
    }
    for (const openness of ['open', 'secret'] as const) {
      for (const target of candidates) {
        const choice = act(def.id, openness, target);
        if (issueOf(state, factionId, choice) === null) out.push(choice);
      }
    }
  }
  return out;
};

/** Cheap shared-budget check mirroring the decision pipeline's reservation logic. */
class Plan {
  readonly actions: ActionChoice[] = [];
  private reserved: Record<string, number> = {};
  constructor(private state: GameState, private faction: FactionState) {}

  get full(): boolean {
    return this.actions.length >= ACTION_POINTS_PER_TURN || this.actions.some((a) => a.actionId === 'deploy_agi');
  }

  canAdd(choice: ActionChoice): boolean {
    if (this.full) return false;
    const def = ACTION_MAP.get(choice.actionId);
    if (!def || issueOf(this.state, this.faction.id, choice) !== null) return false;
    if ((COMMITMENT_LIMITED.has(def.id) || def.factionSpecific) && this.actions.some((a) => a.actionId === def.id)) return false;
    return Object.entries(def.baseResourceDelta).every(
      ([key, delta]) =>
        delta === undefined || delta >= 0 || this.faction.resources[key as keyof FactionState['resources']] + (this.reserved[key] ?? 0) >= -delta,
    );
  }

  add(choice: ActionChoice): boolean {
    if (!this.canAdd(choice)) return false;
    this.actions.push(choice);
    for (const [key, delta] of Object.entries(ACTION_MAP.get(choice.actionId)!.baseResourceDelta)) {
      if (delta !== undefined && delta < 0) this.reserved[key] = (this.reserved[key] ?? 0) + delta;
    }
    return true;
  }

  /** Accept the first candidate that is legal and affordable. */
  addFirst(...candidates: Array<ActionChoice | null | false | undefined>): boolean {
    for (const c of candidates) if (c && this.add(c)) return true;
    return false;
  }

  /** Pad to the action-point limit with the first legal fallback. */
  fill(...fallbacks: ActionChoice[]): ActionChoice[] {
    while (!this.full) if (!this.addFirst(...fallbacks)) break;
    return this.actions;
  }
}

const labs = (state: GameState): FactionState[] => Object.values(state.factions).filter((f) => f.type === 'lab');

/**
 * Band-based launch test (spec R3). Reads only the displayable launch-risk band, never the true risk.
 * A launch looks safe when the band's midpoint (or its high end) is under `tolerance` and the lab
 * has no open safety deficit.
 */
export const launchLooksSafe = (state: GameState, faction: FactionState, tolerance = 0.10, uses: 'midpoint' | 'high' = 'midpoint'): boolean => {
  const band = getLaunchRiskBand(state, faction.id);
  const value = uses === 'high' ? band.high : bandMidpoint(band);
  return value <= tolerance && campaignOf(state, faction.id).safety.debt < 25;
};

/** True once launch is near enough that assurance, not capability, is the bottleneck. */
const launchIsNear = (faction: FactionState): boolean => faction.canDeployAgi || getGeneration(faction) >= 2;

/** Balanced posture: 45/35/20, leaning on safety while the launch band is wide and on capability when behind. */
export const adaptivePosture = (state: GameState, faction: FactionState): Posture => {
  if (faction.type === 'government') {
    return state.globalSafety < 60 ? { capability: 15, safety: 60, products: 25 } : { capability: 25, safety: 45, products: 30 };
  }
  const band = getLaunchRiskBand(state, faction.id);
  const rivals = labs(state).filter((l) => l.id !== faction.id);
  const bestRival = rivals.reduce((best, l) => Math.max(best, observedCapability(state, faction.id, l.id)), 0);
  if (launchIsNear(faction) && bandMidpoint(band) > 0.10) return { capability: 30, safety: 55, products: 15 };
  if (bestRival - faction.capabilityScore >= 15) return { capability: 55, safety: 30, products: 15 };
  return { capability: 45, safety: 35, products: 20 };
};

const canDeployNow = (state: GameState, faction: FactionState): boolean =>
  faction.canDeployAgi && issueOf(state, faction.id, act('deploy_agi')) === null;

const safetyPressure = (state: GameState, faction: FactionState): ActionChoice | null => {
  const stage = campaignOf(state, faction.id).safety.stage;
  if (stage === 'crisis') return act('contain_incident');
  if (stage === 'warning' || stage === 'incident') return act('investigate_safety');
  return null;
};

/** The scripted AI: its own posture policy plus the heuristic planner. */
export const heuristic: Policy = (state, factionId, rng) => ({
  posture: choosePosture(state, factionId),
  actions: decideActionsHeuristic(state, factionId, rng),
});

/** No moves at all, no research choices: default posture, and nothing researched. */
export const passive: Policy = () => ({ actions: [] });

export const randomLegal: Policy = (state, factionId, rng) => {
  const faction = state.factions[factionId];
  if (!faction) return { actions: [] };
  chooseAiResearch(state, factionId, rng, 'random');
  const plan = new Plan(state, faction);
  const legal = enumerateLegalActions(state, factionId);
  for (let attempts = 0; attempts < 20 && !plan.full && legal.length > 0; attempts += 1) {
    // Uniform over legal (action, openness, target) triples.
    plan.add(legal[Math.floor(rng() * legal.length)]);
  }
  return { actions: plan.actions };
};

export const rush: Policy = (state, factionId, rng) => {
  const faction = state.factions[factionId];
  chooseAiResearch(state, factionId, rng, 'rush');
  const plan = new Plan(state, faction);
  const posture = { capability: 80, safety: 10, products: 10 };
  const campaign = campaignOf(state, factionId);
  if (faction.type === 'lab') {
    // Deploy the moment it is legal, whatever the risk.
    if (canDeployNow(state, faction)) plan.add(act('deploy_agi'));
    if (campaign.safety.stage === 'crisis') plan.add(act('contain_incident'));
    plan.addFirst(act('research_capabilities'));
    // Training runs (R4): grow compute toward the next run's threshold, and keep the capital a nearly funded run needs.
    const { computeWanted, reserve } = runNeeds(state, faction);
    const needCompute = faction.resources.compute < computeWanted;
    plan.addFirst(
      needCompute && faction.resources.capital - reserve >= 20 && act('build_compute'),
      faction.resources.capital < 20 && act('deploy_products'),
      needCompute && faction.resources.capital - reserve >= 4 && act('hardware_partnership'),
    );
    return { actions: plan.fill(act('research_capabilities'), act('policy')), posture };
  }
  const target = labs(state).find((l) => homeGovernment(l.id) === factionId);
  plan.addFirst(target && act('strategic_initiative', 'open', target.id), target && act('subsidize', 'open', target.id));
  plan.addFirst(faction.resources.capital < 25 && act('secure_funding'), act('policy'));
  return { actions: plan.fill(act('policy'), act('research_safety')), posture };
};

export const safetyFirst: Policy = (state, factionId, rng) => {
  const faction = state.factions[factionId];
  chooseAiResearch(state, factionId, rng, 'safety');
  const plan = new Plan(state, faction);
  const posture = { capability: 35, safety: 50, products: 15 };
  if (faction.type === 'lab') {
    if (canDeployNow(state, faction) && launchLooksSafe(state, faction, 0.08)) plan.add(act('deploy_agi'));
    const pressure = safetyPressure(state, faction);
    if (pressure) plan.add(pressure);
    // Stay safety-heavy, but keep capability within reach so the lab can still get to AGI.
    const behind = faction.capabilityScore + 5 < faction.safetyScore;
    plan.addFirst(behind ? act('research_capabilities') : act('research_safety'));
    plan.addFirst(
      faction.opsec < 50 && act('defensive_measures'),
      faction.resources.capital < 25 && act('deploy_products'),
      act('publish_research'),
    );
    return { actions: plan.fill(act('research_safety'), act('policy')), posture };
  }
  const targets = [
    ...labs(state).filter((l) => homeGovernment(l.id) === factionId),
    ...labs(state).filter((l) => homeGovernment(l.id) !== factionId),
  ];
  plan.addFirst(...targets.map((t) => act('regulate', 'open', t.id)));
  plan.addFirst(act('research_safety'));
  return { actions: plan.fill(act('policy'), act('research_safety')), posture };
};

export const balanced: Policy = (state, factionId, rng) => {
  const faction = state.factions[factionId];
  chooseAiResearch(state, factionId, rng, 'balanced');
  const plan = new Plan(state, faction);
  const posture = adaptivePosture(state, faction);
  const campaign = campaignOf(state, factionId);
  if (faction.type === 'lab') {
    if (canDeployNow(state, faction) && launchLooksSafe(state, faction, 0.12)) plan.add(act('deploy_agi'));
    const pressure = safetyPressure(state, faction);
    if (pressure) plan.add(pressure);
    if (campaign.safety.debt >= 25) plan.addFirst(act('safety_pause'));
    // Keep safety within ~10 of capability; otherwise push the frontier.
    const needSafety =
      faction.safetyScore < faction.capabilityScore - 10 ||
      (launchIsNear(faction) && !launchLooksSafe(state, faction, 0.12));
    plan.addFirst(needSafety ? act('research_safety') : act('research_capabilities'));
    // Economy: revenue when capital is low, compute when scarce, otherwise publish or lobby.
    // Training runs (R4): compute is built toward the next run's threshold, and its capital is kept back.
    const { computeWanted, reserve } = runNeeds(state, faction);
    const needCompute = faction.resources.compute < computeWanted;
    const spendable = faction.resources.capital - reserve;
    plan.addFirst(
      faction.resources.capital < 30 && campaign.products < 3 && act('deploy_products'),
      needCompute && spendable >= 20 && act('build_compute'),
      needCompute && spendable >= 12 && act('hardware_partnership'),
      faction.opsec < 45 && act('defensive_measures'),
      faction.safetyScore < 80 && act('publish_research'),
      faction.resources.trust < 60 && act('policy'),
    );
    return { actions: plan.fill(needSafety ? act('research_capabilities') : act('research_safety'), act('policy')), posture };
  }
  // Governments: keep every lab under current regulatory coverage (domestic first), build influence,
  // and stay solvent. Subsidies are skipped because they feed the race.
  const local = labs(state).filter((l) => homeGovernment(l.id) === factionId);
  const external = labs(state).filter((l) => homeGovernment(l.id) !== factionId);
  const uncovered = [...local, ...external].filter((l) => (campaign.regulatoryCoverage[l.id] ?? -1) < state.turn + 2);
  if (faction.resources.capital < 20) plan.addFirst(act('secure_funding'), act('policy'));
  plan.addFirst(...uncovered.map((l) => act('regulate', 'open', l.id)));
  plan.addFirst(faction.resources.influence < 90 && act('policy'), act('research_safety'));
  return { actions: plan.fill(act('policy'), act('research_safety'), act('counterintel')), posture };
};

export const POLICIES: Record<PolicyName, Policy> = { heuristic, passive, randomLegal, rush, safetyFirst, balanced };
