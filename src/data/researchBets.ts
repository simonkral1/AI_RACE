/**
 * Research bets: the compact replacement for the 162-node tech tree (Plans/OVERHAUL_V2.md section 12).
 * Pure data. Rules over this data live in `src/core/researchBets.ts`; the engine plays on it through
 * `src/core/researchChoice.ts` and `src/data/techTree.ts` (the `TechNode` view). No data was changed by package R1a.
 * All numbers are starting values; package E5 tunes them.
 */
import type { BranchId, FactionType, TechEffect } from '../core/types.js';

/** The pool that pays for a node. Branch -> track: capabilities, ops, hardPower -> capability; safety, policy -> safety. */
export type ResearchTrack = 'capability' | 'safety';

export type BetKind = 'milestone' | 'fork' | 'bet' | 'project';

/**
 * Persistent modifiers granted by owned bets. Every field has a neutral value (`BASE_PERKS` in core).
 * Multiplier fields (named *Mult) combine by multiplication, everything else by addition (booleans by OR).
 * "Quarter" means one game turn. Fractions are 0..1 (0.2 = 20%).
 */
export interface BetPerks {
  // --- Research and economy ---
  /** x multiplier on quarterly research output. Neutral 1. */
  researchMult: number;
  /** x multiplier on research output that applies only while the faction holds any active agreement. Neutral 1. */
  researchMultWithAgreement: number;
  /** Extra weight of free compute in the research formula, as a fraction (0.15 = compute counts 15% more). Neutral 0. */
  computeResearchBonus: number;
  /** Capability points added at each later lab milestone completed after the bet was taken. Neutral 0. */
  capabilityPerLaterMilestone: number;
  /** Capital added per product, per quarter. Neutral 0. */
  productIncomePerProduct: number;
  /** x multiplier on product income. Neutral 1. */
  productIncomeMult: number;
  /** Capital upkeep paid every quarter. Neutral 0. */
  upkeepPerQuarter: number;
  /** x multiplier on the yield of compute builds. Neutral 1. */
  computeBuildYieldMult: number;
  /** x multiplier on compute upkeep. Neutral 1. */
  computeUpkeepMult: number;
  /** Influence gained every quarter. Neutral 0. */
  influencePerQuarter: number;
  /** Change in per-quarter upkeep of every agreement, in capital (-1 = one cheaper). Neutral 0. */
  agreementUpkeepDelta: number;
  /** Change in per-quarter upkeep of agreements with foreign factions only (stacks with agreementUpkeepDelta). Neutral 0. */
  foreignAgreementUpkeepDelta: number;

  // --- Risk, incidents and assurance ---
  /** Points added to the pre-AGI safety deficit. Neutral 0. */
  safetyDeficitDelta: number;
  /** x multiplier on incident chance. Neutral 1. */
  incidentChanceMult: number;
  /** x multiplier on incident damage. Neutral 1. */
  incidentDamageMult: number;
  /** Added to the assurance decay (a fraction, 0.10 = 10 points of decay) applied at each lab milestone. Neutral 0. */
  assuranceDecayDelta: number;
  /** Added to the launch-risk band half-width (0.03 = three percentage points). Neutral 0. */
  bandHalfWidthDelta: number;
  /** Added to the hidden launch-risk point estimate (0.06 = six percentage points). Neutral 0. */
  launchRiskDelta: number;
  /** Assurance points granted when the final (AGI) training run completes. Neutral 0. */
  finalRunAssurance: number;
  /** Fraction of catastrophe chance moved into contained failure instead (0.2 = 20%). Neutral 0. */
  containedShare: number;
  /** Change in the relaunch cooldown after a contained failure, in quarters (-2 = two quarters shorter). Neutral 0. */
  relaunchCooldownDelta: number;
  /** x multiplier on validation speed (assurance gained per quarter). Neutral 1. */
  validationSpeedMult: number;
  /** x multiplier on assurance gained from joint evaluations. Neutral 1. */
  jointEvalMult: number;
  /** Extra assurance given by share_safety on top of the base +8. Neutral 0. */
  shareSafetyBonus: number;
  /** True when the interface may say which half of the band (upper or lower) the true risk sits in. Neutral false. */
  revealsBandHalf: boolean;
  /** True when the lab is eligible for government licences. Neutral false. */
  licenceEligible: boolean;
  /** True when the lab may sell in foreign markets. Neutral false. */
  foreignMarketEligible: boolean;

  // --- Training runs ---
  /** Change in the free-compute threshold to start any training run. Neutral 0. */
  runThresholdDelta: number;
  /** x multiplier on the capital cost of any training run. Neutral 1. */
  runCapitalMult: number;
  /** Change in duration of any training run, in quarters. Neutral 0. */
  runDurationDelta: number;
  /** Change in the compute threshold of the final (AGI) run only. Neutral 0. */
  finalRunThresholdDelta: number;
  /** x multiplier on the capital cost of the final run only. Neutral 1. */
  finalRunCapitalMult: number;
  /** Change in duration of the final run only, in quarters. Neutral 0. */
  finalRunDurationDelta: number;
  /** True when a limited, income-paying release happens before launch. Neutral false. */
  stagedRelease: boolean;
  /** x multiplier on the risk band width while a staged release is live (0.5 halves it). Neutral 1. */
  stagedReleaseBandMult: number;
  /** Quarters earlier that the faction's deployment window becomes public. Neutral 0. */
  windowPublicEarlyQuarters: number;

  // --- Security and covert operations ---
  /** x multiplier on the success chance of espionage against this faction (below 1 defends). Neutral 1. */
  espionageDefenceMult: number;
  /** x multiplier on the success chance of sabotage against this faction (below 1 defends). Neutral 1. */
  sabotageDefenceMult: number;
  /** Added to the faction's own espionage success chance (0.2 = twenty percentage points). Neutral 0. */
  espionageSuccessBonus: number;
  /** Extra quarters of delay when the faction's sabotage succeeds. Neutral 0. */
  sabotageDelayBonus: number;
  /** Tension added with every lab when the faction's covert action is detected. Neutral 0. */
  detectedTensionDelta: number;

  // --- Openness and spillover ---
  /** Share (fraction) of the faction's capability output that rival labs also receive. Neutral 0. */
  rivalSpilloverShare: number;
  /** One-off capability research every rival lab receives when this bet completes. Neutral 0. */
  rivalCapabilityGrant: number;
  /** True when secret research no longer gives a bonus. Neutral false. */
  secretResearchBonusLost: boolean;
  /** True when contested regions drift toward the faction's bloc. Neutral false. */
  regionDriftTowardBloc: boolean;

  // --- Government ---
  /** x multiplier on the influence cost of an injunction. Neutral 1. */
  injunctionCostMult: number;
  /** Extra quarters an injunction delays a launch (base 2). Neutral 0. */
  injunctionDelayDelta: number;
  /** Extra quarters export controls last (base 3). Neutral 0. */
  exportControlDurationDelta: number;
  /** Added to the chance a lab accepts a licence offer (0.15 = fifteen percentage points). Neutral 0. */
  licenceAcceptanceBonus: number;
  /** Points added to the assurance floor in every licence you issue. Neutral 0. */
  licenceFloorDelta: number;
  /** Bilateral trust change with domestic labs. Neutral 0. */
  domesticLabTrustDelta: number;
  /** Bilateral trust change with every lab. Neutral 0. */
  allLabTrustDelta: number;
  /** True when the government sees inspection-grade intel on labs it licenses. Neutral false. */
  inspectionIntelOnLicensed: boolean;
  /** Subtracted from the band half-width of labs this government licenses (0.03 per level). Neutral 0. */
  licensedBandNarrowing: number;
  /** x multiplier on how much each agreement counts toward the alliance victory. Neutral 1. */
  allianceWeightMult: number;
  /** Cumulative compute granted by owned bets. Informational: already delivered once through `effects`, do not apply again. Neutral 0. */
  computeGrant: number;
  /** Cumulative hard power granted by owned bets. Informational: already delivered once through `effects`. Neutral 0. */
  hardPowerGrant: number;
  /** True when the government can host a lab's training-run compute. Neutral false. */
  hostsLabTrainingCompute: boolean;
}

export interface ResearchBet {
  id: string;
  /** Short name a player recognises. */
  name: string;
  branch: BranchId;
  /** The pool that pays for it. */
  track: ResearchTrack;
  allowedFor: FactionType[];
  cost: number;
  kind: BetKind;
  /** Fork group id (kind 'fork' only). Taking one option closes the others. */
  fork?: string;
  /** Player-facing fork heading, for example "How you build". */
  forkLabel?: string;
  /** Bet line id (bets and two-level projects). Levels are bought in order. */
  line?: string;
  /** Player-facing line name, for example "Interpretability". */
  lineName?: string;
  level?: 1 | 2 | 3;
  /** Cannot be undone and is announced to rivals. */
  irreversible?: boolean;
  /** All of these must be owned. */
  prereqs: string[];
  /** At least one of these must be owned (empty = no such requirement). */
  anyOf: string[];
  /** One plain sentence: what you get. */
  summary: string;
  /** One plain sentence: what it costs you, or null when nothing. */
  tradeoff: string | null;
  /** One-off effects applied when the research completes. */
  effects: TechEffect[];
  /** Persistent modifiers while owned. */
  perks: Partial<BetPerks>;
}

const LAB: FactionType[] = ['lab'];
const GOV: FactionType[] = ['government'];

type Spec = Partial<ResearchBet> &
  Pick<ResearchBet, 'id' | 'name' | 'branch' | 'track' | 'cost' | 'kind' | 'summary'>;

function node(allowedFor: FactionType[], s: Spec): ResearchBet {
  return { allowedFor, prereqs: [], anyOf: [], tradeoff: null, effects: [], perks: {}, ...s };
}

const FORK_BUILD = 'cap_build';
const FORK_AUTOMATE = 'cap_automate';
const FORK_FINISH = 'cap_finish';
const FORK_GOVERN = 'gov_govern';

type NoBranchTrack = Omit<Spec, 'branch' | 'track'>;
const cap = (s: NoBranchTrack) => node(LAB, { branch: 'capabilities', track: 'capability', ...s });
const safe = (s: NoBranchTrack) => node(LAB, { branch: 'safety', track: 'safety', ...s });
const ops = (s: NoBranchTrack) => node(LAB, { branch: 'ops', track: 'capability', ...s });
const pol = (s: NoBranchTrack) => node(LAB, { branch: 'policy', track: 'safety', ...s });
const gov = (s: Omit<Spec, 'track' | 'branch'>) => node(GOV, { branch: 'policy', track: 'safety', ...s });

const buildOptions = ['cap_scale', 'cap_agents', 'cap_reasoning'];
const automateOptions = ['cap_closed_loop', 'cap_supervised_automation', 'cap_open_collaboration'];
const finishOptions = ['cap_crash_program', 'cap_verified_build', 'cap_staged_release'];

interface LevelSpec {
  summary: string;
  tradeoff?: string | null;
  effects?: TechEffect[];
  perks: Partial<BetPerks>;
}

/** Build a line of levels bought in order. */
function line(
  allowedFor: FactionType[],
  branch: BranchId,
  track: ResearchTrack,
  prefix: string,
  lineName: string,
  levels: LevelSpec[],
  costs: number[],
  kind: 'bet' | 'project',
): ResearchBet[] {
  const roman = ['I', 'II', 'III'];
  return levels.map((l, i) => ({
    id: `${prefix}_${i + 1}`,
    name: `${lineName} ${roman[i]}`,
    branch,
    track,
    allowedFor,
    cost: costs[i],
    kind,
    line: prefix,
    lineName,
    level: (i + 1) as 1 | 2 | 3,
    prereqs: [],
    anyOf: [],
    summary: l.summary,
    tradeoff: l.tradeoff ?? null,
    effects: l.effects ?? [],
    perks: l.perks,
  }));
}

const BET_COSTS = [40, 90, 160];

export const RESEARCH_BETS: ResearchBet[] = [
  // ------------------------------------------------------------------ Lab capability lane
  cap({
    id: 'cap_foundation_model', name: 'Foundation model', cost: 20, kind: 'milestone',
    summary: 'Your first general-purpose model: generation 1 and the first build decision.',
    effects: [{ kind: 'capability', delta: 10 }],
  }),
  cap({
    id: 'cap_scale', name: 'Scale', cost: 60, kind: 'fork', fork: FORK_BUILD, forkLabel: 'How you build',
    prereqs: ['cap_foundation_model'],
    summary: 'You gain 6 capability at each later milestone, and compute counts 15% more for research.',
    tradeoff: 'Training runs need 15 more compute and cost 30% more capital.',
    perks: { capabilityPerLaterMilestone: 6, computeResearchBonus: 0.15, runThresholdDelta: 15, runCapitalMult: 1.3 },
  }),
  cap({
    id: 'cap_agents', name: 'Agents', cost: 60, kind: 'fork', fork: FORK_BUILD, forkLabel: 'How you build',
    prereqs: ['cap_foundation_model'],
    summary: 'Research output rises 20%, and each product earns 1 more capital.',
    tradeoff: 'Your safety deficit grows by 8 and incidents become 20% more likely.',
    perks: { researchMult: 1.2, productIncomePerProduct: 1, safetyDeficitDelta: 8, incidentChanceMult: 1.2 },
  }),
  cap({
    id: 'cap_reasoning', name: 'Reasoning', cost: 60, kind: 'fork', fork: FORK_BUILD, forkLabel: 'How you build',
    prereqs: ['cap_foundation_model'],
    summary: 'Research output rises 12%, and training runs need 10 less compute.',
    tradeoff: 'You pay 2 capital upkeep per quarter and products earn 20% less.',
    perks: { researchMult: 1.12, runThresholdDelta: -10, upkeepPerQuarter: 2, productIncomeMult: 0.8 },
  }),
  cap({
    id: 'cap_reliable_agent', name: 'Reliable agent', cost: 120, kind: 'milestone',
    anyOf: buildOptions,
    summary: 'Agents that finish real work: generation 2 and the automation decision.',
    effects: [{ kind: 'capability', delta: 16 }],
  }),
  cap({
    id: 'cap_closed_loop', name: 'Closed loop', cost: 160, kind: 'fork', fork: FORK_AUTOMATE, forkLabel: 'How you automate',
    prereqs: ['cap_reliable_agent'],
    summary: 'Research output rises 40% as your models do more of the research themselves.',
    tradeoff: 'Assurance decays 10 points more at each new generation, and your risk band is 0.04 wider.',
    perks: { researchMult: 1.4, assuranceDecayDelta: 0.1, bandHalfWidthDelta: 0.04 },
  }),
  cap({
    id: 'cap_supervised_automation', name: 'Supervised automation', cost: 160, kind: 'fork', fork: FORK_AUTOMATE, forkLabel: 'How you automate',
    prereqs: ['cap_reliable_agent'],
    summary: 'Assurance decays 10 points less at each new generation, and your risk band is 0.03 narrower.',
    tradeoff: 'Research output rises only 15%.',
    perks: { researchMult: 1.15, assuranceDecayDelta: -0.1, bandHalfWidthDelta: -0.03 },
  }),
  cap({
    id: 'cap_open_collaboration', name: 'Open collaboration', cost: 160, kind: 'fork', fork: FORK_AUTOMATE, forkLabel: 'How you automate',
    prereqs: ['cap_reliable_agent'],
    summary: 'Research output rises 25% while you hold any active agreement, and you gain 8 trust.',
    tradeoff: 'Rival labs gain 30% of your capability output as spillover.',
    effects: [{ kind: 'resource', key: 'trust', delta: 8 }],
    perks: { researchMultWithAgreement: 1.25, rivalSpilloverShare: 0.3 },
  }),
  cap({
    id: 'cap_ai_researcher', name: 'AI researcher', cost: 260, kind: 'milestone',
    anyOf: automateOptions,
    summary: 'Models that do research: generation 3 and the final-stretch decision.',
    effects: [{ kind: 'capability', delta: 22 }],
  }),
  cap({
    id: 'cap_crash_program', name: 'Crash program', cost: 240, kind: 'fork', fork: FORK_FINISH, forkLabel: 'How you finish',
    prereqs: ['cap_ai_researcher'],
    summary: 'The final training run takes one quarter less and needs 10 less compute.',
    tradeoff: 'Launch risk rises by 0.06.',
    perks: { finalRunDurationDelta: -1, finalRunThresholdDelta: -10, launchRiskDelta: 0.06 },
  }),
  cap({
    id: 'cap_verified_build', name: 'Verified build', cost: 240, kind: 'fork', fork: FORK_FINISH, forkLabel: 'How you finish',
    prereqs: ['cap_ai_researcher'],
    summary: 'You gain 10 assurance when the final run completes, and your risk band is 0.04 narrower.',
    tradeoff: 'The final training run takes one quarter longer.',
    perks: { finalRunAssurance: 10, bandHalfWidthDelta: -0.04, finalRunDurationDelta: 1 },
  }),
  cap({
    id: 'cap_staged_release', name: 'Staged release', cost: 240, kind: 'fork', fork: FORK_FINISH, forkLabel: 'How you finish',
    prereqs: ['cap_ai_researcher'],
    summary: 'You run a limited release before launch: two quarters of product income and half the risk band.',
    tradeoff: 'Your launch window becomes public two quarters earlier.',
    perks: { stagedRelease: true, stagedReleaseBandMult: 0.5, windowPublicEarlyQuarters: 2 },
  }),
  cap({
    id: 'cap_agi_breakthrough', name: 'Deployment-ready system', cost: 500, kind: 'milestone',
    anyOf: finishOptions,
    summary: 'A system you could deploy: it opens the launch decision.',
    effects: [{ kind: 'capability', delta: 28 }, { kind: 'unlockAgi' }],
  }),

  // ------------------------------------------------------------------ Lab assurance bets (safety pool)
  ...line(LAB, 'safety', 'safety', 'safe_interp', 'Interpretability', [
    { summary: 'Your launch-risk band is 0.05 narrower.', perks: { bandHalfWidthDelta: -0.05 } },
    { summary: 'Your launch-risk band is another 0.05 narrower.', perks: { bandHalfWidthDelta: -0.05 } },
    {
      summary: 'Your band is another 0.05 narrower, and you can see whether the true risk is in its upper or lower half.',
      perks: { bandHalfWidthDelta: -0.05, revealsBandHalf: true },
    },
  ], BET_COSTS, 'bet'),
  ...line(LAB, 'safety', 'safety', 'safe_align', 'Alignment', [
    { summary: 'Assurance decays 7 points less at each new generation.', perks: { assuranceDecayDelta: -0.07 } },
    { summary: 'Assurance decays another 7 points less at each new generation.', perks: { assuranceDecayDelta: -0.07 } },
    {
      summary: 'Assurance decays another 7 points less at each new generation, and validation runs 25% faster.',
      perks: { assuranceDecayDelta: -0.07, validationSpeedMult: 1.25 },
    },
  ], BET_COSTS, 'bet'),
  ...line(LAB, 'safety', 'safety', 'safe_control', 'Control', [
    {
      summary: 'A fifth of your catastrophe chance becomes a contained failure instead, and incidents do 20% less damage.',
      perks: { containedShare: 0.2, incidentDamageMult: 0.8 },
    },
    {
      summary: 'Another fifth of catastrophe chance becomes contained failure, and incidents do 20% less damage again.',
      perks: { containedShare: 0.2, incidentDamageMult: 0.8 },
    },
    {
      summary: 'Another fifth of catastrophe chance becomes contained failure, and after one you can relaunch in two quarters instead of four.',
      perks: { containedShare: 0.2, incidentDamageMult: 0.8, relaunchCooldownDelta: -2 },
    },
  ], BET_COSTS, 'bet'),
  ...line(LAB, 'safety', 'safety', 'safe_evals', 'Evaluations', [
    {
      summary: 'Validation runs 15% faster, and you become eligible for government licences and foreign markets.',
      perks: { validationSpeedMult: 1.15, licenceEligible: true, foreignMarketEligible: true },
    },
    {
      summary: 'Validation runs another 15% faster, and joint evaluations give double assurance.',
      perks: { validationSpeedMult: 1.15, jointEvalMult: 2 },
    },
    {
      summary: 'Validation runs another 15% faster, and sharing safety work gives the other lab 14 assurance instead of 8.',
      perks: { validationSpeedMult: 1.15, shareSafetyBonus: 6 },
    },
  ], BET_COSTS, 'bet'),

  // ------------------------------------------------------------------ Lab strategic projects
  ...line(LAB, 'ops', 'capability', 'ops_security', 'Security', [
    {
      summary: 'Espionage and sabotage against you succeed far less often.',
      tradeoff: 'You pay 1 capital upkeep per quarter.',
      perks: { espionageDefenceMult: 0.6, sabotageDefenceMult: 0.6, upkeepPerQuarter: 1 },
    },
    {
      summary: 'Espionage and sabotage against you succeed even less often.',
      tradeoff: 'You pay 1 more capital upkeep per quarter.',
      perks: { espionageDefenceMult: 0.6, sabotageDefenceMult: 0.6, upkeepPerQuarter: 1 },
    },
  ], [50, 110], 'project'),
  ops({
    id: 'ops_efficient_inference', name: 'Efficient inference', cost: 70, kind: 'project',
    summary: 'Product income rises 40%.',
    perks: { productIncomeMult: 1.4 },
  }),
  ops({
    id: 'ops_datacenter_engineering', name: 'Datacenter engineering', cost: 80, kind: 'project',
    summary: 'Compute builds yield 50% more, and compute upkeep falls 15%.',
    perks: { computeBuildYieldMult: 1.5, computeUpkeepMult: 0.85 },
  }),
  ops({
    id: 'ops_offensive_cyber', name: 'Offensive cyber', cost: 90, kind: 'project',
    summary: 'Your espionage succeeds 20 points more often and your sabotage delays a launch two quarters.',
    tradeoff: 'When detected, tension rises 10 with every lab.',
    perks: { espionageSuccessBonus: 0.2, sabotageDelayBonus: 1, detectedTensionDelta: 10 },
  }),
  pol({
    id: 'pol_policy_shop', name: 'Policy shop', cost: 50, kind: 'project',
    summary: 'You gain 2 influence per quarter, and agreements cost 1 less per quarter.',
    perks: { influencePerQuarter: 2, agreementUpkeepDelta: -1 },
  }),
  pol({
    id: 'pol_open_weights', name: 'Open weights', cost: 60, kind: 'project', irreversible: true,
    summary: 'You gain 15 trust and 10 influence, and contested regions drift toward your bloc.',
    tradeoff: 'Every rival lab gains 40 capability research, and secret research gives no bonus afterwards.',
    effects: [{ kind: 'resource', key: 'trust', delta: 15 }, { kind: 'resource', key: 'influence', delta: 10 }],
    perks: { rivalCapabilityGrant: 40, secretResearchBonusLost: true, regionDriftTowardBloc: true },
  }),

  // ------------------------------------------------------------------ Government lane (safety pool except programs)
  gov({
    id: 'gov_model_eval_authority', name: 'Model evaluation authority', cost: 40, kind: 'milestone',
    summary: 'Your agencies can test frontier models, and you now choose how you govern.',
    effects: [{ kind: 'safety', delta: 4 }],
  }),
  gov({
    id: 'gov_light_touch', name: 'Light touch', cost: 60, kind: 'fork', fork: FORK_GOVERN, forkLabel: 'How you govern',
    prereqs: ['gov_model_eval_authority'],
    summary: 'Labs accept your licences more readily, and bilateral trust with domestic labs rises 10.',
    tradeoff: 'Injunctions cost double the influence.',
    perks: { licenceAcceptanceBonus: 0.15, domesticLabTrustDelta: 10, injunctionCostMult: 2 },
  }),
  gov({
    id: 'gov_hard_enforcement', name: 'Hard enforcement', cost: 60, kind: 'fork', fork: FORK_GOVERN, forkLabel: 'How you govern',
    prereqs: ['gov_model_eval_authority'],
    summary: 'Injunctions delay a launch three quarters, and export controls last five.',
    tradeoff: 'Bilateral trust falls 10 with every lab.',
    perks: { injunctionDelayDelta: 1, exportControlDurationDelta: 2, allLabTrustDelta: -10 },
  }),
  gov({
    id: 'gov_incident_reporting_mandate', name: 'Incident reporting mandate', cost: 90, kind: 'milestone',
    anyOf: ['gov_light_touch', 'gov_hard_enforcement'],
    summary: 'Labs must report serious incidents, so you see problems sooner.',
    effects: [{ kind: 'safety', delta: 5 }, { kind: 'resource', key: 'influence', delta: 3 }],
  }),
  gov({
    id: 'gov_treaty_verification_protocols', name: 'Treaty verification protocols', cost: 160, kind: 'milestone',
    prereqs: ['gov_incident_reporting_mandate'],
    summary: 'You can check that other states keep their commitments.',
    effects: [{ kind: 'safety', delta: 6 }, { kind: 'resource', key: 'trust', delta: 5 }],
  }),
  gov({
    id: 'gov_global_safety_backstop', name: 'Global safety backstop', cost: 260, kind: 'milestone',
    prereqs: ['gov_treaty_verification_protocols'],
    summary: 'A shared emergency brake on dangerous launches, backed by treaty.',
    effects: [{ kind: 'safety', delta: 8 }],
  }),
  ...line(GOV, 'policy', 'safety', 'gov_oversight', 'Oversight', [
    {
      summary: 'You see inspection-grade intel on labs you license, your licence floor rises 5, and their bands narrow 0.03.',
      perks: { inspectionIntelOnLicensed: true, licenceFloorDelta: 5, licensedBandNarrowing: 0.03 },
    },
    {
      summary: 'Your licence floor rises another 5, and licensed labs\' bands narrow another 0.03.',
      perks: { licenceFloorDelta: 5, licensedBandNarrowing: 0.03 },
    },
    {
      summary: 'Your licence floor rises another 5, and licensed labs\' bands narrow another 0.03.',
      perks: { licenceFloorDelta: 5, licensedBandNarrowing: 0.03 },
    },
  ], BET_COSTS, 'bet'),
  ...line(GOV, 'policy', 'safety', 'gov_diplomacy', 'Diplomacy', [
    {
      summary: 'You gain 2 influence per quarter, and agreements with foreign factions cost 1 less per quarter.',
      perks: { influencePerQuarter: 2, foreignAgreementUpkeepDelta: -1 },
    },
    { summary: 'You gain another 2 influence per quarter.', perks: { influencePerQuarter: 2 } },
    {
      summary: 'You gain another 2 influence per quarter, and each agreement counts double toward an alliance.',
      perks: { influencePerQuarter: 2, allianceWeightMult: 2 },
    },
  ], BET_COSTS, 'bet'),
  ...line(GOV, 'hardPower', 'capability', 'gov_program', 'National program', [
    {
      summary: 'You gain 6 compute and 5 hard power.',
      effects: [{ kind: 'resource', key: 'compute', delta: 6 }, { kind: 'stat', key: 'hardPower', delta: 5 }],
      perks: { computeGrant: 6, hardPowerGrant: 5 },
    },
    {
      summary: 'You gain another 6 compute and 5 hard power.',
      effects: [{ kind: 'resource', key: 'compute', delta: 6 }, { kind: 'stat', key: 'hardPower', delta: 5 }],
      perks: { computeGrant: 6, hardPowerGrant: 5 },
    },
    {
      summary: 'You gain another 6 compute and 5 hard power, and you can host a lab\'s training-run compute.',
      effects: [{ kind: 'resource', key: 'compute', delta: 6 }, { kind: 'stat', key: 'hardPower', delta: 5 }],
      perks: { computeGrant: 6, hardPowerGrant: 5, hostsLabTrainingCompute: true },
    },
  ], BET_COSTS, 'bet'),
];
