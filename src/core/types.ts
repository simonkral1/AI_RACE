export type FactionType = 'lab' | 'government';

export type ResourceKey =
  | 'compute'
  | 'cybersecurity'
  | 'capital'
  | 'influence'
  | 'trust';

export type StatKey = ResourceKey | 'safetyCulture' | 'opsec' | 'hardPower';

export type BranchId = 'capabilities' | 'safety' | 'ops' | 'hardPower' | 'policy';

export type Openness = 'open' | 'secret';

/** R2: the two research tracks. Branches map to a track via `branchTrack` in research.ts. */
export type ResearchTrack = 'capability' | 'safety';

/** R1: the three slots of a faction's standing allocation of compute. */
export type PostureKey = 'capability' | 'safety' | 'products';
export type Posture = Record<PostureKey, number>;

export interface Resources {
  compute: number;
  cybersecurity: number;
  capital: number;
  influence: number;
  trust: number;
}

export interface FactionState {
  id: string;
  name: string;
  type: FactionType;
  resources: Resources;
  safetyCulture: number;
  opsec: number;
  capabilityScore: number;
  safetyScore: number;
  exposure: number;
  unlockedTechs: Set<string>;
  /**
   * Legacy per-branch mirror of `researchPools` (capabilities, ops, hardPower = capability pool;
   * safety, policy = safety pool). Written by research.ts, read only for display and prompts.
   */
  research: Record<BranchId, number>;
  /** R2: one pool per research track. The source of truth for research points. */
  researchPools: Record<ResearchTrack, number>;
  /** R1: standing allocation of compute, integers summing to 100. */
  posture: Posture;
  /** R1: the posture used for the last resolved quarter; the 30-point inertia limit is measured from it. */
  postureBase: Posture;
  canDeployAgi: boolean;
  // New expanded resources
  /** Public opinion rating (0-100) */
  publicOpinion: number;
  /** Security level (1-5, like AI 2027) */
  securityLevel: number;
  /** National hard-power projection capacity (0-100) */
  hardPower: number;
  /** R2: one research goal per track. Every faction always has a default for each track. */
  researchTargets: Partial<Record<ResearchTrack, string>>;
  /** @deprecated Mirror of `researchTargets.capability`, kept for intel reports and older callers. Written by tech.ts only. */
  researchTarget?: string;
  /** Strategic emphasis, persisted across quarters. */
  researchFocus?: BranchId;
  researchDoctrine?: 'scaling' | 'agents' | 'reasoning';
  /** R1a: the project in progress on each research track (one per track). Set only by researchChoice.ts. */
  researchProjects?: Partial<Record<ResearchTrack, ResearchProject>>;
}

/** A research bet the faction has chosen and is paying for from the pool of its track. */
export interface ResearchProject {
  betId: string;
  /** Turn on which the project was chosen. */
  startTurn: number;
}

export interface TechNode {
  id: string;
  name: string;
  branch: BranchId;
  /** Optional faction filter for this technology */
  allowedFor?: FactionType[];
  cost: number;
  /** All of these must be owned. For bet lines this includes the previous level. */
  prereqs: string[];
  effects: TechEffect[];
  // --- Research-bet view (see src/data/researchBets.ts). Optional so older readers keep working. ---
  /** At least one of these must be owned (empty or missing = no such requirement). */
  anyOf?: string[];
  kind?: 'milestone' | 'fork' | 'bet' | 'project';
  track?: ResearchTrack;
  /** Fork group id and heading (kind 'fork'). Taking one option closes the others. */
  fork?: string;
  forkLabel?: string;
  line?: string;
  lineName?: string;
  level?: 1 | 2 | 3;
  irreversible?: boolean;
  summary?: string;
  tradeoff?: string | null;
}

export type TechEffect =
  | { kind: 'capability'; delta: number }
  | { kind: 'safety'; delta: number }
  | { kind: 'resource'; key: ResourceKey; delta: number }
  | { kind: 'stat'; key: 'safetyCulture' | 'opsec' | 'hardPower'; delta: number }
  | { kind: 'unlockAgi' };

export type ActionKind =
  | 'research_capabilities'
  | 'research_safety'
  | 'build_compute'
  | 'deploy_products'
  | 'deploy_agi'
  | 'policy'
  | 'espionage'
  | 'subsidize'
  | 'regulate'
  | 'counterintel'
  // New expanded actions
  | 'hire_talent'
  | 'publish_research'
  | 'form_alliance'
  | 'secure_funding'
  | 'hardware_partnership'
  | 'open_source_release'
  | 'defensive_measures'
  | 'accelerate_timeline'
  | 'safety_pause'
  // Faction-specific abilities
  | 'open_research'      // OpenBrain
  | 'move_fast'          // Nexus Labs
  | 'state_resources'    // DeepCent
  | 'executive_order'    // US Gov
  | 'strategic_initiative'
  | 'investigate_safety'
  | 'contain_incident'
  // Deployment-window moves (R5)
  | 'share_safety'
  | 'injunction'
  | 'sabotage'
  // Government moves (R6)
  | 'export_controls'
  | 'state_mobilization'
  // Contested-region moves (R8)
  | 'court_region'
  | 'pressure_region';

export interface ActionDefinition {
  id: string;
  name: string;
  kind: ActionKind;
  allowedFor: FactionType[];
  baseResearch: Partial<Record<BranchId, number>>;
  baseResourceDelta: Partial<Record<ResourceKey, number>>;
  exposure: number;
  /** If set, only this specific faction can use this action */
  factionSpecific?: string;
  /** Effects on capability and safety scores */
  scoreEffects?: {
    capabilityDelta?: number;
    safetyDelta?: number;
  };
  /** Security level change (1-5 scale) */
  securityLevelDelta?: number;
}

export interface ActionChoice {
  actionId: string;
  openness: Openness;
  targetFactionId?: string;
  /** Contested-region moves: the asset id of the region (`taiwan_fabs`, `gulf_compute`, ...). A region name is also accepted. */
  targetRegionId?: string;
}

export interface TurnContext {
  year: number;
  quarter: number;
  turn: number;
}

export interface GameState {
  turn: number;
  year: number;
  quarter: number;
  factions: Record<string, FactionState>;
  globalSafety: number;
  /** Persistent institutional contributions from events, separate from lab controls. */
  globalSafetyModifier?: number;
  campaign?: import('./campaign.js').CampaignState;
  eventState?: import('./campaignEvents.js').EventCampaignState;
  actionResults?: Array<{ factionId: string; actionId: string; executed: boolean; reason?: string; deltas: Record<string, number> }>;
  /** GM1: the last few quarters of gamemaster rulings, with intents, odds and rolls (src/core/adjudication). */
  rulings?: import('./adjudication/types.js').RulingLog;
  gameOver: boolean;
  winnerId?: string;
  /** A government that shares the win (governed transition, R6). */
  coWinnerId?: string;
  log: string[];
  /** Audiences for private log messages; omitted messages are public. */
  logVisibility?: Record<string, string[]>;
  // New faction relationship systems
  /** Alliances between factions: factionId -> array of allied faction IDs */
  alliances: Map<string, string[]>;
  /** Tension levels between factions: "factionA:factionB" -> tension level (0-100) */
  tensions: Map<string, number>;
  /** Active treaties/agreements (treaty IDs) */
  treaties: string[];
  // Victory/loss tracking
  /** Victory type if game ended with a victor */
  victoryType?: string;
  /** Loss type if game ended without a victor */
  lossType?: string;
  /** Faction that lost (if specific faction lost) */
  loserId?: string;
  /**
   * Tracks a faction currently meeting a decisive victory condition, and for how
   * many consecutive turns. A decisive victory is only declared once the condition
   * is sustained for VICTORY_SUSTAIN_TURNS. Transient (not persisted across reload).
   */
  victoryWatch?: { factionId: string; type: string; turns: number };
}

export interface StrategyProfile {
  riskTolerance: number;
  safetyFocus: number;
  opennessPreference: number;
  espionageFocus: number;
}
