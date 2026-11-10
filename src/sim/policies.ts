/**
 * Scripted policies for the balance harness. Developer tooling only.
 *
 * A policy maps (state, factionId, rng) to a quarterly plan. All scripted
 * policies return legal action lists (checked with getActionIssue against the
 * next turn, the way the decision pipeline validates prepared moves).
 */
import { ACTIONS } from '../data/actions.js';
import { decideActionsHeuristic } from '../ai/decideActions.js';
import { ACTION_POINTS_PER_TURN, SAFETY_THRESHOLDS } from '../core/constants.js';
import { ensureCampaignState, homeGovernment } from '../core/campaign.js';
import { getActionIssue } from '../core/actionRules.js';
import { getDefaultResearchTarget } from '../core/researchStrategy.js';
import { setResearchTarget } from '../core/tech.js';
import type { ActionChoice, FactionState, GameState, Openness } from '../core/types.js';

export interface Posture {
  capability: number;
  safety: number;
  products: number;
}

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

/** Give a faction its default research goal when none is set (the heuristic does this itself). */
const ensureResearchGoal = (faction: FactionState, preferred?: string): void => {
  try {
    if (faction.researchTarget) return;
    // Feature-detect the per-track goals the research-tracks package adds.
    const tracked = (faction as any).researchTargets;
    if (tracked && Object.keys(tracked).length > 0) return;
    if (preferred && faction.type === 'lab' && setResearchTarget(faction, preferred)) return;
    const target = getDefaultResearchTarget(faction);
    if (target) setResearchTarget(faction, target);
  } catch {
    /* the research API may change under other packages; goal-less is still a valid policy */
  }
};

const labs = (state: GameState): FactionState[] => Object.values(state.factions).filter((f) => f.type === 'lab');

/**
 * LAUNCH HOOK. Today a launch is considered safe when the faction and the world
 * clear the safety thresholds. The assurance / launch-risk package replaces this
 * with a band-based test (`getLaunchRisk`); policies only call this function, so
 * it is the single place to update.
 */
export const launchLooksSafe = (state: GameState, faction: FactionState): boolean =>
  faction.safetyScore >= SAFETY_THRESHOLDS.faction &&
  state.globalSafety >= SAFETY_THRESHOLDS.global &&
  campaignOf(state, faction.id).safety.debt < 25;

const canDeployNow = (state: GameState, faction: FactionState): boolean =>
  faction.canDeployAgi && issueOf(state, faction.id, act('deploy_agi')) === null;

const safetyPressure = (state: GameState, faction: FactionState): ActionChoice | null => {
  const stage = campaignOf(state, faction.id).safety.stage;
  if (stage === 'crisis') return act('contain_incident');
  if (stage === 'warning' || stage === 'incident') return act('investigate_safety');
  return null;
};

export const heuristic: Policy = (state, factionId, rng) => ({ actions: decideActionsHeuristic(state, factionId, rng) });

/** No moves at all; default posture and the faction's default research goal. */
export const passive: Policy = (state, factionId) => {
  const faction = state.factions[factionId];
  if (faction) ensureResearchGoal(faction);
  return { actions: [] };
};

export const randomLegal: Policy = (state, factionId, rng) => {
  const faction = state.factions[factionId];
  if (!faction) return { actions: [] };
  ensureResearchGoal(faction);
  const plan = new Plan(state, faction);
  const legal = enumerateLegalActions(state, factionId);
  for (let attempts = 0; attempts < 20 && !plan.full && legal.length > 0; attempts += 1) {
    // Uniform over legal (action, openness, target) triples.
    plan.add(legal[Math.floor(rng() * legal.length)]);
  }
  return { actions: plan.actions };
};

export const rush: Policy = (state, factionId) => {
  const faction = state.factions[factionId];
  ensureResearchGoal(faction, 'cap_agi_breakthrough');
  const plan = new Plan(state, faction);
  const posture = { capability: 80, safety: 10, products: 10 };
  const campaign = campaignOf(state, factionId);
  if (faction.type === 'lab') {
    // Deploy the moment it is legal, whatever the risk.
    if (canDeployNow(state, faction)) plan.add(act('deploy_agi'));
    if (campaign.safety.stage === 'crisis') plan.add(act('contain_incident'));
    plan.addFirst(act('research_capabilities'));
    plan.addFirst(
      faction.resources.capital >= 20 && faction.resources.compute < 70 && act('build_compute'),
      faction.resources.capital < 20 && act('deploy_products'),
      faction.resources.compute < 70 && act('hardware_partnership'),
    );
    return { actions: plan.fill(act('research_capabilities'), act('policy')), posture };
  }
  const target = labs(state).find((l) => homeGovernment(l.id) === factionId);
  plan.addFirst(target && act('strategic_initiative', 'open', target.id), target && act('subsidize', 'open', target.id));
  plan.addFirst(faction.resources.capital < 25 && act('secure_funding'), act('policy'));
  return { actions: plan.fill(act('policy'), act('research_safety')), posture };
};

export const safetyFirst: Policy = (state, factionId) => {
  const faction = state.factions[factionId];
  ensureResearchGoal(faction);
  const plan = new Plan(state, faction);
  const posture = { capability: 20, safety: 70, products: 10 };
  if (faction.type === 'lab') {
    if (canDeployNow(state, faction) && launchLooksSafe(state, faction)) plan.add(act('deploy_agi'));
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

export const balanced: Policy = (state, factionId) => {
  const faction = state.factions[factionId];
  ensureResearchGoal(faction);
  const plan = new Plan(state, faction);
  const posture = { capability: 45, safety: 35, products: 20 };
  const campaign = campaignOf(state, factionId);
  if (faction.type === 'lab') {
    if (canDeployNow(state, faction) && launchLooksSafe(state, faction)) plan.add(act('deploy_agi'));
    const pressure = safetyPressure(state, faction);
    if (pressure) plan.add(pressure);
    if (campaign.safety.debt >= 25) plan.addFirst(act('safety_pause'));
    // Keep safety within ~10 of capability; otherwise push the frontier.
    const needSafety =
      faction.safetyScore < faction.capabilityScore - 10 ||
      (faction.safetyScore < SAFETY_THRESHOLDS.faction - 10 && faction.capabilityScore > 60);
    plan.addFirst(needSafety ? act('research_safety') : act('research_capabilities'));
    // Economy: revenue when capital is low, compute when scarce, otherwise publish or lobby.
    plan.addFirst(
      faction.resources.capital < 30 && campaign.products < 3 && act('deploy_products'),
      faction.resources.compute < 55 && faction.resources.capital >= 20 && act('build_compute'),
      faction.resources.compute < 70 && faction.resources.capital >= 12 && act('hardware_partnership'),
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
