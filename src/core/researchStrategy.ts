import { TECH_TREE } from '../data/techTree.js';
import { isTechAvailableForFaction } from './techAccess.js';
import { BranchId, FactionState, ResearchTrack, TechNode } from './types.js';

/**
 * The research system deliberately exposes a small, stable set of derived
 * perks.  Economy and safety code can consume these without knowing which
 * individual technologies implement a path.
 */
export interface ResearchPerks {
  researchMultiplier: number;
  computeEfficiency: number;
  automationIncome: number;
  inferenceUpkeep: number;
  evaluations: number;
  monitoring: number;
  containment: number;
}

export interface ResearchMilestone {
  label: string;
  /** Number of milestone technologies already completed. */
  index: number;
  /** Completion ratio in the inclusive range [0, 1]. */
  progress: number;
  nextTechId: string | null;
}

type Milestone = { id: string; label: string };

// These are real nodes in the active tree.  They are intentionally sparse:
// the strip describes the strategic race, while the full tree remains useful
// for optional specialisation.
const LAB_MILESTONES: Milestone[] = [
  { id: 'cap_foundation_model', label: 'Foundation model' },
  { id: 'cap_reliable_agent', label: 'Reliable agents' },
  { id: 'cap_ai_researcher', label: 'Automated AI research' },
  { id: 'cap_agi_breakthrough', label: 'Deployment-ready system' },
];

const GOVERNMENT_MILESTONES: Milestone[] = [
  { id: 'gov_model_eval_authority', label: 'Evaluation authority' },
  { id: 'gov_incident_reporting_mandate', label: 'Incident reporting' },
  { id: 'gov_treaty_verification_protocols', label: 'Treaty verification' },
  { id: 'gov_global_safety_backstop', label: 'Global safety backstop' },
];

const getNode = (id: string): TechNode | undefined => TECH_TREE.find((node) => node.id === id);

export const getResearchMilestone = (faction: FactionState): ResearchMilestone => {
  const milestones = faction.type === 'government' ? GOVERNMENT_MILESTONES : LAB_MILESTONES;
  const completed = milestones.filter(({ id }) => faction.unlockedTechs.has(id)).length;
  const next = milestones.find(({ id }) => !faction.unlockedTechs.has(id));
  const index = completed;
  const progress = milestones.length === 0 ? 1 : completed / milestones.length;
  const active = next ?? milestones[milestones.length - 1];

  return {
    label: active?.label ?? 'Research complete',
    index,
    progress,
    nextTechId: next?.id ?? null,
  };
};

/** Derived strategic effects from the technologies a faction actually owns. */
export const getResearchPerks = (faction: FactionState): ResearchPerks => {
  const unlocked = faction.unlockedTechs;
  const perks: ResearchPerks = {
    researchMultiplier: 1,
    computeEfficiency: 1,
    automationIncome: 0,
    inferenceUpkeep: 0,
    evaluations: 0,
    monitoring: 0,
    containment: 0,
  };

  // Scaling turns the compute stockpile into more useful research.  The
  // values are additive multipliers (0.05 = five percent), so they remain
  // legible to callers and do not alter the resource itself.
  const scalingPath: Array<[string, number]> = [
    ['cap_long_context', 0.05],
    ['cap_compute_optimal_training', 0.08],
    ['cap_world_models', 0.12],
    ['ops_h100_cluster', 0.04],
    ['ops_networking', 0.06],
    ['ops_next_gen_chips', 0.08],
    ['ops_mega_datacenter', 0.1],
  ];
  for (const [id, bonus] of scalingPath) {
    if (unlocked.has(id)) perks.computeEfficiency += bonus * Math.min(1, faction.resources.compute / 60);
  }

  // Agents provide recurring value and improve the rate at which a faction
  // can turn a research action into progress.
  const agentPath: Array<[string, number, number]> = [
    ['cap_tool_use', 0.05, 1],
    ['cap_unreliable_agent', 0.05, 1],
    ['cap_coding_automation', 0.08, 2],
    ['cap_reliable_agent', 0.1, 3],
    ['cap_agent_swarms', 0.12, 4],
    ['cap_ai_researcher', 0.2, 6],
    ['ops_agent_orchestration', 0.1, 3],
  ];
  for (const [id, researchBonus, income] of agentPath) {
    if (!unlocked.has(id)) continue;
    perks.researchMultiplier += researchBonus;
    perks.automationIncome += income * 0.4;
  }

  // Reasoning makes inference and research more efficient without creating
  // an additional resource type.
  const reasoningPath: Array<[string, number]> = [
    ['cap_chain_of_thought', 0.04],
    ['cap_inference_time_compute', 0.07],
    ['cap_extended_reasoning', 0.1],
    ['cap_self_critique', 0.08],
    ['cap_superhuman_coder', 0.12],
  ];
  for (const [id, bonus] of reasoningPath) {
    if (unlocked.has(id)) {
      perks.computeEfficiency += bonus;
      perks.researchMultiplier += bonus;
      perks.inferenceUpkeep += bonus * 8;
    }
  }

  // Safety paths are kept separate because the parent engine can apply their
  // levels to different failure modes (testing, observation, and shutdown).
  const evaluationIds = [
    'safe_evals_framework',
    'safe_basic_interp',
    'safe_sparse_autoencoders',
    'gov_model_eval_authority',
    'gov_frontier_audit_labs',
    'gov_cross_border_evals_exchange',
  ];
  const monitoringIds = [
    'safe_cot_monitoring',
    'safe_deception_detection',
    'safe_circuit_analysis',
    'gov_incident_reporting_mandate',
    'gov_model_incident_fusion_center',
    'gov_high_consequence_model_registry',
  ];
  const containmentIds = [
    'safe_sandboxing',
    'safe_staged_deployment',
    'safe_scalable_oversight',
    'safe_corrigibility',
    'safe_formal_verification',
    'gov_treaty_verification_protocols',
    'gov_autonomy_abort_protocols',
    'gov_treaty_sensor_mesh',
    'gov_verified_command_constraints',
    'gov_global_safety_backstop',
  ];
  perks.evaluations = evaluationIds.filter((id) => unlocked.has(id)).length;
  perks.monitoring = monitoringIds.filter((id) => unlocked.has(id)).length;
  perks.containment = containmentIds.filter((id) => unlocked.has(id)).length;

  return perks;
};

export const getDefaultResearchFocus = (faction: FactionState): BranchId => {
  if (faction.researchFocus) return faction.researchFocus;
  if (faction.type === 'government') {
    // Governments express their identity through institutions and safety
    // controls; a low-safety government first builds evaluation capacity.
    return faction.safetyScore < 45 ? 'safety' : 'policy';
  }

  // A capability lead without matching safety needs controls before another
  // frontier jump.  The safetyCulture check catches the early DeepCent state.
  const safetyNeed = faction.capabilityScore - faction.safetyScore >= 12 || faction.safetyCulture < 50;
  if (safetyNeed) return 'safety';

  // Keep explicit doctrine meaningful while retaining a single shared branch.
  if (faction.researchDoctrine === 'scaling') return 'capabilities';
  if (faction.researchDoctrine === 'agents') return 'capabilities';
  if (faction.researchDoctrine === 'reasoning') return 'capabilities';
  return 'capabilities';
};

export const getDefaultResearchTarget = (faction: FactionState): string | null => {
  const focus = getDefaultResearchFocus(faction);
  if (faction.type === 'government') {
    if (focus === 'safety') return 'gov_global_safety_backstop';
    if (focus === 'policy') return 'gov_rules_based_ai_order';
    if (focus === 'ops') return 'gov_strategic_hard_power_complex';
    if (focus === 'hardPower') return 'gov_hp_hard_power_hegemony';
    return 'gov_national_command_cognition';
  }

  switch (focus) {
    case 'safety': return 'safe_automated_research';
    case 'ops': return 'ops_ai_security';
    case 'policy': return 'pol_mutual_inspection';
    case 'hardPower': return null;
    case 'capabilities': return 'cap_agi_breakthrough';
    default: return null;
  }
};

/**
 * Default research goal per track (spec R2). Every faction always has one for each track.
 * Labs: the AGI breakthrough on the capability track, automated safety research (which pulls in the
 * transfer techs and evaluations) on the safety track. Governments: a national command program and
 * the global safety backstop.
 */
export const getDefaultTrackTarget = (faction: FactionState, track: ResearchTrack): string | null => {
  if (faction.type === 'government') {
    return track === 'capability' ? 'gov_national_command_cognition' : 'gov_global_safety_backstop';
  }
  return track === 'capability' ? 'cap_agi_breakthrough' : 'safe_automated_research';
};

/**
 * Return a path priority used when a target has several missing prerequisites.
 * The dependency graph remains authoritative; this only decides which valid
 * prerequisite branch receives the next quarter's attention.
 */
export const getResearchDoctrinePriority = (faction: FactionState, id: string): number => {
  const doctrine = faction.researchDoctrine;
  if (!doctrine) return 0;
  if (doctrine === 'scaling') {
    return id.includes('long_context') || id.includes('compute_optimal') || id.includes('world_models') ? -3 : 0;
  }
  if (doctrine === 'agents' && (id.includes('agent') || id.includes('coding_automation') || id.includes('tool_use'))) {
    return -3;
  }
  if (doctrine === 'reasoning' && (id.includes('thought') || id.includes('inference') || id.includes('reasoning'))) {
    return -3;
  }
  return 0;
};

export const isStrategicTarget = (faction: FactionState, techId: string): boolean => {
  const node = getNode(techId);
  return Boolean(node && isTechAvailableForFaction(node, faction) && !faction.unlockedTechs.has(techId));
};
