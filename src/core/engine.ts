import { ACTIONS } from '../data/actions.js';
import { ACTION_POINTS_PER_TURN, BALANCE, DETECTION, EARLIEST_DECISIVE_TURN, ESPIONAGE, GOVERNMENT_VICTORY, MAX_TURN, OPENNESS_MULTIPLIERS, VICTORY_SUSTAIN_TURNS } from './constants.js';
import { addResearch, branchTrack, ensureResearchState, getOpennessResearchMultiplier, getResearchMultiplier, getResearchOutput, getResearchPool, getSprintGain, getTotalResearch, getValidationGain, spendResearch } from './research.js';
import { computeGlobalSafety, applyResourceDelta, applyScoreDelta, applyStatDelta, computeResearchGain } from './stats.js';
import { ensureResearchGoals } from './tech.js';
import { completeDueProjects } from './researchChoice.js';
import { advanceTrainingRuns } from './trainingRuns.js';
import { getResearchPerks } from './researchStrategy.js';
import { getBet } from './researchBets.js';
import { getActionIssue } from './actionRules.js';
import { activateMobilization, announceDeployment, applyExportControls, breachLicenseOnLaunch, changeBilateralTrust, checkAgreementAction, enforcePostureDirectives, ensureCampaignState, exportControlYield, recordInjunction, recordIntelligence, runCampaignDiplomacy, type DiplomacyOptions, tickAgreements, tickEconomy, updateControlStreaks, updateInstitutionalCrisis, updateSafetyPressure, withdrawDeployment } from './campaign.js';
import { REGION_ACTIONS, choiceRegionId, courtRegion, noteRegionShock, pressureRegion, regionComputeYield, tickRegions } from './regions.js';
import { clamp } from './utils.js';
import { runQuarterHook } from './adjudication/quarter.js';
import { applyContainedFailure, bandMidpoint, describeLaunch, getObservedLaunchRisk, resolveLaunch, syncGeneration } from './risk.js';
import { ActionChoice, ActionDefinition, ActionKind, BranchId, FactionState, GameState, Openness, ResearchTrack } from './types.js';
import {
  checkVictoryConditions,
  checkLossConditions,
  VictoryType,
  LossType,
} from './victoryConditions.js';

const ACTION_MAP = new Map(ACTIONS.map((action) => [action.id, action]));
const PAPER_SPILLOVER_RATIO = 0.24;
const PAPER_ELIGIBLE_ACTIONS = new Set<ActionKind>([
  'research_capabilities',
  'research_safety',
  'publish_research',
  'open_research',
  'policy',
]);

type ResearchDisclosure = {
  sourceFactionId: string;
  actionName: string;
  branch: BranchId;
  gain: number;
};

export const getAction = (actionId: string): ActionDefinition => {
  const action = ACTION_MAP.get(actionId);
  if (!action) {
    throw new Error(`Unknown action: ${actionId}`);
  }
  return action;
};

/**
 * Quarterly income. Capital (and, for governments, influence from the products slot) is paid in
 * `tickEconomy`; research comes from free compute and posture (spec R2), split between the two tracks.
 * The posture used here becomes the base for next quarter's inertia limit.
 */
const applyIncome = (faction: FactionState, state: GameState): void => {
  tickEconomy(state, faction);
  const output = getResearchOutput(state, faction.id);
  addResearch(faction, 'capability', output.capability);
  addResearch(faction, 'safety', output.safety);
  ensureCampaignState(state).factions[faction.id].researchOutput = { capability: output.capability, safety: output.safety };
  faction.postureBase = { ...faction.posture };
  // Open collaboration: rival labs receive a share of this faction's capability output.
  const spill = getResearchPerks(faction).rivalSpilloverShare;
  if (spill > 0 && faction.type === 'lab') {
    for (const rival of Object.values(state.factions)) {
      if (rival.type === 'lab' && rival.id !== faction.id) addResearch(rival, 'capability', output.capability * spill);
    }
  }
};

const applyOpenness = (faction: FactionState, openness: Openness): void => {
  const mod = OPENNESS_MULTIPLIERS[openness];
  if (mod.trustDelta) {
    applyResourceDelta(faction, { trust: mod.trustDelta });
  }
  if (mod.safetyDelta) {
    applyScoreDelta(faction, 'safetyScore', mod.safetyDelta);
  }
  // Secret research gives a small capability edge, unless the faction has published its weights (Open weights).
  if (mod.capabilityDelta && !(openness === 'secret' && getResearchPerks(faction).secretResearchBonusLost)) {
    applyScoreDelta(faction, 'capabilityScore', mod.capabilityDelta);
  }
};

const resolveResearch = (
  state: GameState,
  faction: FactionState,
  action: ActionDefinition,
  openness: Openness,
  disclosures: ResearchDisclosure[],
): void => {
  for (const [branch, base] of Object.entries(action.baseResearch)) {
    const branchId = branch as keyof typeof action.baseResearch;
    if (base === undefined) continue;
    const gain = computeResearchGain(faction, branchId, base) * getOpennessResearchMultiplier(faction, openness) * (base > 0 ? getResearchMultiplier(state, faction) : 1);
    if (gain !== 0) addResearch(faction, branchTrack(branchId), gain);
    if (
      openness === 'open'
      && gain > 0
      && PAPER_ELIGIBLE_ACTIONS.has(action.kind)
      && (
        branchId === 'capabilities'
        || branchId === 'safety'
        || branchId === 'ops'
        || branchId === 'hardPower'
        || branchId === 'policy'
      )
    ) {
      disclosures.push({
        sourceFactionId: faction.id,
        actionName: action.name,
        branch: branchId,
        gain,
      });
    }
  }
};

const applyResearchDisclosureSpillover = (
  state: GameState,
  disclosures: ResearchDisclosure[],
  log: string[],
): void => {
  if (!disclosures.length) return;

  const aggregate = new Map<string, ResearchDisclosure>();
  for (const item of disclosures) {
    const key = `${item.sourceFactionId}:${item.actionName}:${item.branch}`;
    const existing = aggregate.get(key);
    if (existing) {
      existing.gain += item.gain;
    } else {
      aggregate.set(key, { ...item });
    }
  }

  for (const item of aggregate.values()) {
    const source = state.factions[item.sourceFactionId];
    if (!source) continue;
    const shared = item.gain * PAPER_SPILLOVER_RATIO;
    if (shared <= 0) continue;

    let recipients = 0;
    for (const faction of Object.values(state.factions)) {
      if (faction.id === source.id) continue;
      // Findings feed the same track at rivals: capability findings their capability pool, safety findings their safety pool.
      if (item.branch === 'safety') {
        applyScoreDelta(faction, 'safetyScore', Math.min(BALANCE.risk.faucets.publicationSpilloverCap, item.gain * 0.04));
        addResearch(faction, 'safety', shared * 0.25);
      } else {
        addResearch(faction, branchTrack(item.branch), shared * 0.5);
      }
      recordIntelligence(state, faction.id, source.id, 'publication');
      recipients += 1;
    }

    if (recipients > 0) {
      log.push(
        `${source.name} published ${item.branch} findings via ${item.actionName}; field diffusion shared ${shared.toFixed(1)} RP to ${recipients} factions.`,
      );
    }
  }
};

const resolveEspionage = (
  attacker: FactionState,
  target: FactionState | undefined,
  state: GameState,
  rng: () => number,
  log: string[],
  effectBoost: number = 1,
): void => {
  if (!target || target.id === attacker.id) return;

  // Success scales with attacker opsec vs target security level. Research bets: Offensive cyber adds to it,
  // Security multiplies the target's exposure down.
  const attackerPerks = getResearchPerks(attacker);
  const successChance = clamp(clamp(
    ESPIONAGE.baseSuccess
      + attacker.opsec * ESPIONAGE.opsecAttackFactor
      + attacker.resources.cybersecurity * 0.0015
      - target.opsec * ESPIONAGE.opsecDefenseFactor
      - target.resources.cybersecurity * 0.0015
      - target.securityLevel * 0.04
      + attackerPerks.espionageSuccessBonus,
    0.05, 0.85,
  ) * getResearchPerks(target).espionageDefenceMult, 0.02, 0.95);

  if (rng() < successChance) {
    recordIntelligence(state, attacker.id, target.id, 'espionage');
    state.log.push(`${attacker.name} obtained verified intelligence on ${target.name}.`);
    const baseStolen = Math.min(12 + attacker.opsec * 0.1, getResearchPool(target, 'capability'));
    const stolen = Math.min(baseStolen * effectBoost, getResearchPool(target, 'capability'));
    if (stolen > 0 && spendResearch(target, 'capability', stolen)) {
      addResearch(attacker, 'capability', stolen);
      log.push(`${attacker.name} stole ${stolen.toFixed(1)} research points from ${target.name}.`);
    }

    // Chance to also steal tech insights (small capability/safety boost)
    if (rng() < 0.3 && target.capabilityScore > attacker.capabilityScore) {
      applyScoreDelta(attacker, 'capabilityScore', 2);
      log.push(`${attacker.name} gained capability insights from ${target.name}'s research.`);
    }
  }

  // Detection scales with target security level
  const baseDetectionChance = 0.15 + target.securityLevel * 0.05 + target.opsec * 0.002 + target.resources.cybersecurity * 0.001;
  const detectionChance = clamp(baseDetectionChance * (1 + Math.max(0, effectBoost - 1) * 0.75), 0, 0.95);
  if (rng() < detectionChance) {
    applyResourceDelta(attacker, { trust: -6, influence: -4 });
    applyResourceDelta(target, { trust: 2 });
    // Generate tension between factions
    raiseTension(state, attacker.id, target.id, 15);
    raiseDetectedTension(state, attacker);
    // Public opinion hit for the attacker
    attacker.publicOpinion = clamp(attacker.publicOpinion - 8, 0, 100);
    log.push(`${attacker.name} was caught spying on ${target.name}! Tensions rise.`);
    noteRegionShock(state, attacker.id, 'espionage');
  }
};

/** Offensive cyber: a detected covert action raises tension with every lab. */
const raiseDetectedTension = (state: GameState, attacker: FactionState): void => {
  const extra = getResearchPerks(attacker).detectedTensionDelta;
  if (extra <= 0) return;
  for (const lab of Object.values(state.factions)) {
    if (lab.type === 'lab' && lab.id !== attacker.id) raiseTension(state, attacker.id, lab.id, extra);
  }
};

/** Espionage variant: delays an announced launch on success; detection costs tension and trust. */
export const resolveSabotage = (attacker: FactionState, target: FactionState | undefined, state: GameState, rng: () => number): void => {
  const deployment = target ? ensureCampaignState(state).factions[target.id].deployment : null;
  if (!target || target.id === attacker.id || !deployment) return;
  const w = BALANCE.risk.window.sabotage;
  const successChance = clamp(clamp(
    ESPIONAGE.baseSuccess
      + attacker.opsec * ESPIONAGE.opsecAttackFactor
      + attacker.resources.cybersecurity * 0.0015
      - target.opsec * ESPIONAGE.opsecDefenseFactor
      - target.resources.cybersecurity * 0.0015
      - target.securityLevel * 0.04,
    0.05, 0.85,
  ) * getResearchPerks(target).sabotageDefenceMult, 0.02, 0.95);
  if (rng() < successChance) {
    deployment.launchTurn = Math.max(deployment.launchTurn, state.turn) + w.delayQuarters + getResearchPerks(attacker).sabotageDelayBonus;
    state.log.push(`${attacker.name} sabotaged ${target.name}'s launch preparations, delaying it to turn ${deployment.launchTurn}.`);
  }
  const detectionChance = clamp(0.15 + target.securityLevel * 0.05 + target.opsec * 0.002 + target.resources.cybersecurity * 0.001, 0, 0.95);
  if (rng() < detectionChance) {
    raiseTension(state, attacker.id, target.id, w.tension);
    applyResourceDelta(attacker, { trust: -w.trustLoss });
    changeBilateralTrust(state, attacker.id, target.id, -w.trustLoss);
    raiseDetectedTension(state, attacker);
    state.log.push(`${attacker.name} was caught sabotaging ${target.name}'s launch! Tensions rise.`);
    noteRegionShock(state, attacker.id, 'espionage');
  }
};

const updateHardPower = (faction: FactionState): void => {
  const baseDrift = faction.type === 'government' ? 0.05 : 0.02;
  const influencePull = faction.resources.influence * 0.001;
  const cyberPull = faction.resources.cybersecurity * 0.001;
  const computePull = faction.resources.compute * 0.0005;
  const trustDrag = faction.resources.trust < 40 ? -0.25 : 0;
  faction.hardPower = clamp(faction.hardPower + baseDrift + influencePull + cyberPull + computePull + trustDrag, 0, 100);
};

/** Raise tension between two factions */
const raiseTension = (state: GameState, factionA: string, factionB: string, amount: number): void => {
  const key = [factionA, factionB].sort().join(':');
  const current = state.tensions.get(key) ?? 0;
  state.tensions.set(key, clamp(current + amount, 0, 100));
};

/** Get tension between two factions */
const getTension = (state: GameState, factionA: string, factionB: string): number => {
  const key = [factionA, factionB].sort().join(':');
  return state.tensions.get(key) ?? 0;
};

/** Decay tensions slightly each turn (cool-down) */
const decayTensions = (state: GameState): void => {
  for (const [key, value] of state.tensions.entries()) {
    const decayed = value * 0.92; // 8% decay per turn
    if (decayed < 1) {
      state.tensions.delete(key);
    } else {
      state.tensions.set(key, decayed);
    }
  }
};

/** Update public opinion based on faction state */
const updatePublicOpinion = (faction: FactionState, state: GameState): void => {
  // Safety score improves opinion
  const safetyPull = (faction.safetyScore - 30) * 0.05;
  // Trust improves opinion
  const trustPull = (faction.resources.trust - 50) * 0.03;
  // High exposure hurts opinion
  const exposureDrag = -faction.exposure * 0.5;
  // High capability without safety scares people
  const safetyGap = faction.capabilityScore - faction.safetyScore;
  const gapPenalty = safetyGap > 20 ? -(safetyGap - 20) * 0.15 : 0;

  const drift = safetyPull + trustPull + exposureDrag + gapPenalty;
  faction.publicOpinion = clamp(faction.publicOpinion + drift, 0, 100);

  // Trust naturally erodes toward 70 for labs with high capability
  // The more powerful you are, the more scrutiny you face
  if (faction.type === 'lab' && faction.resources.trust > 70) {
    const capabilityPressure = faction.capabilityScore * 0.015; // Higher cap = more pressure
    const trustDecay = Math.min(capabilityPressure, 2); // Cap at -2 per turn
    faction.resources.trust = clamp(faction.resources.trust - trustDecay, 0, 100);
  }
};

/** Helper to add or retrieve alliance list for a faction */
const getAllianceList = (state: GameState, factionId: string): string[] => {
  if (!state.alliances.has(factionId)) {
    state.alliances.set(factionId, []);
  }
  return state.alliances.get(factionId)!;
};

/** Apply score effects from an action definition */
const applyActionScoreEffects = (faction: FactionState, action: ActionDefinition): void => {
  if (action.scoreEffects) {
    if (action.scoreEffects.capabilityDelta) {
      applyScoreDelta(faction, 'capabilityScore', action.scoreEffects.capabilityDelta);
    }
    if (action.scoreEffects.safetyDelta) {
      applyScoreDelta(faction, 'safetyScore', action.scoreEffects.safetyDelta);
    }
  }
  if (action.securityLevelDelta) {
    faction.securityLevel = clamp(faction.securityLevel + action.securityLevelDelta, 1, 5);
  }
};

const resolveAction = (
  faction: FactionState,
  choice: ActionChoice,
  state: GameState,
  rng: () => number,
  deployAttempts: string[],
  disclosures: ResearchDisclosure[],
  effectBoost: number = 1,
): void => {
  const issue = getActionIssue(state, faction.id, choice);
  if (issue) {
    const entry = `${faction.name}: invalid action — ${issue}`;
    state.log.push(entry);
    state.logVisibility ??= {};
    state.logVisibility[entry] = [faction.id];
    state.actionResults?.push({ factionId: faction.id, actionId: choice.actionId, executed: false, reason: issue, deltas: {} });
    return;
  }
  // Region moves are always public.
  if (REGION_ACTIONS.has(choice.actionId)) choice = { ...choice, openness: 'open' };
  const actionLogStart = state.log.length;
  const before = { ...faction.resources, capability: faction.capabilityScore, safety: faction.safetyScore, research: getTotalResearch(faction) };
  const action = getAction(choice.actionId);
  const campaign = ensureCampaignState(state).factions[faction.id];
  checkAgreementAction(state, faction.id, choice);
  if (action.factionSpecific) campaign.cooldowns[action.id] = state.turn + 3;

  // Check faction type permission
  if (!action.allowedFor.includes(faction.type)) {
    state.log.push(`${faction.name} attempted invalid action ${action.name}.`);
    return;
  }

  // Check faction-specific permission
  if (action.factionSpecific && action.factionSpecific !== faction.id) {
    state.log.push(`${faction.name} attempted ${action.name} which is not available to them.`);
    return;
  }

  const scaleDelta = (value: number | undefined, multiplier: number): number | undefined => {
    if (value === undefined) return undefined;
    return value * multiplier;
  };

  const scaledResourceDelta: ActionDefinition['baseResourceDelta'] = {};
  for (const [key, value] of Object.entries(action.baseResourceDelta)) {
    if (value === undefined) continue;
    (scaledResourceDelta as any)[key] = scaleDelta(value as number, value > 0 ? effectBoost : 1);
  }
  applyResourceDelta(faction, scaledResourceDelta);
  applyOpenness(faction, choice.openness);
  const scaledAction: ActionDefinition = {
    ...action,
    baseResearch: Object.fromEntries(
      Object.entries(action.baseResearch).map(([branch, base]) => {
        if (base === undefined) return [branch, base];
        return [branch, base > 0 ? base * effectBoost : base];
      }),
    ) as ActionDefinition['baseResearch'],
    scoreEffects: action.scoreEffects
      ? {
        capabilityDelta: action.scoreEffects.capabilityDelta && action.scoreEffects.capabilityDelta > 0
          ? action.scoreEffects.capabilityDelta * effectBoost
          : action.scoreEffects.capabilityDelta,
        safetyDelta: action.scoreEffects.safetyDelta && action.scoreEffects.safetyDelta > 0
          ? action.scoreEffects.safetyDelta * effectBoost
          : action.scoreEffects.safetyDelta,
      }
      : undefined,
    securityLevelDelta: action.securityLevelDelta && action.securityLevelDelta > 0
      ? action.securityLevelDelta * effectBoost
      : action.securityLevelDelta,
  };

  resolveResearch(state, faction, scaledAction, choice.openness, disclosures);
  applyActionScoreEffects(faction, scaledAction);

  if (choice.openness === 'secret') {
    faction.exposure += action.exposure * (1 + Math.max(0, effectBoost - 1) * 0.75);
  }

  switch (action.kind) {
    case 'build_compute':
      campaign.projects.push({ readyTurn: state.turn + 2, compute: 12 });
      state.log.push(`${faction.name} began construction: 12 compute ready on turn ${state.turn + 2}.`);
      break;
    case 'deploy_products':
      campaign.products += 1;
      campaign.cooldowns[action.id] = state.turn + 2;
      state.log.push(`${faction.name} launched a revenue product with recurring income and safety obligations.`);
      break;
    case 'deploy_agi': {
      if (!faction.canDeployAgi) {
        state.log.push(`${faction.name} attempted AGI deployment without the breakthrough.`);
        break;
      }
      if (announceDeployment(state, faction.id)) deployAttempts.push(faction.id);
      break;
    }
    case 'policy':
      break;
    case 'espionage': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      resolveEspionage(faction, target, state, rng, state.log, effectBoost);
      break;
    }
    case 'subsidize': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      if (target && target.type === 'lab') {
        applyResourceDelta(target, { capital: 6 * effectBoost });
        state.log.push(`${faction.name} subsidized ${target.name}.`);
      }
      break;
    }
    case 'regulate': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      if (target && target.type === 'lab') {
        applyResourceDelta(target, { compute: -6 * effectBoost, influence: -2 * effectBoost });
        applyScoreDelta(target, 'capabilityScore', -2 * effectBoost);
        applyScoreDelta(target, 'safetyScore', 3);
        campaign.regulatoryCoverage[target.id] = state.turn + 3;
        recordIntelligence(state, faction.id, target.id, 'inspection');
        state.log.push(`${faction.name} imposed regulations on ${target.name}.`);
      }
      break;
    }
    case 'counterintel': {
      applyStatDelta(faction, 'opsec', 6);
      break;
    }

    // ============================================================
    // NEW EXPANDED ACTION HANDLERS
    // ============================================================

    case 'hire_talent':
      state.log.push(`${faction.name} expanded their cybersecurity workforce.`);
      break;

    // Sprints (spec R2): pay capital (the action's resource cost), add a share of the track's quarterly output.
    // research_safety no longer grants flat assurance; its output also counts toward this quarter's validation.
    case 'research_safety':
    case 'research_capabilities': {
      const track: ResearchTrack = action.kind === 'research_safety' ? 'safety' : 'capability';
      const campaignOutput = campaign.researchOutput;
      const gain = getSprintGain(state, faction.id, track, effectBoost, choice.openness);
      addResearch(faction, track, gain);
      campaignOutput[track] += gain;
      faction.researchFocus = track === 'safety' ? 'safety' : 'capabilities';
      if (choice.openness === 'open' && gain > 0) {
        disclosures.push({ sourceFactionId: faction.id, actionName: action.name, branch: track === 'safety' ? 'safety' : 'capabilities', gain });
      }
      break;
    }
    case 'publish_research':
      campaign.lastPublishedTurn = state.turn;
      state.log.push(`${faction.name} published research findings.`);
      break;

    case 'form_alliance': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      if (target && target.id !== faction.id) {
        const factionAlliances = getAllianceList(state, faction.id);
        const targetAlliances = getAllianceList(state, target.id);

        if (!factionAlliances.includes(target.id)) {
          factionAlliances.push(target.id);
          targetAlliances.push(faction.id);
          state.log.push(`${faction.name} formed an alliance with ${target.name}.`);
        }
      }
      break;
    }

    case 'secure_funding':
      state.log.push(`${faction.name} secured additional funding.`);
      break;

    case 'hardware_partnership': {
      const yielded = Math.round(12 * exportControlYield(state, faction.id) * regionComputeYield(state, faction.id) * 10) / 10;
      const granted = Math.min(yielded, 100 - faction.resources.compute);
      campaign.leases.push({ endTurn: state.turn + 3, compute: granted, upkeep: 3 });
      applyResourceDelta(faction, { compute: granted });
      state.log.push(`${faction.name} leased ${granted} compute for three quarters at 3 capital per quarter${exportControlYield(state, faction.id) < 1 ? ' (halved by export controls)' : yielded < 12 ? ' (reduced by chip-supply alignment)' : ''}.`);
    }
      break;

    case 'open_source_release':
      // Give capability boost to all other labs (capability leak)
      for (const otherFaction of Object.values(state.factions)) {
        if (otherFaction.type === 'lab' && otherFaction.id !== faction.id) {
          applyScoreDelta(otherFaction, 'capabilityScore', 2);
        }
      }
      state.log.push(`${faction.name} released an open source model.`);
      break;

    case 'defensive_measures':
      applyStatDelta(faction, 'opsec', 8);
      state.log.push(`${faction.name} implemented defensive security measures.`);
      break;

    case 'accelerate_timeline':
      state.log.push(`${faction.name} accelerated their development timeline.`);
      break;

    case 'safety_pause':
      withdrawDeployment(state, faction.id);
      campaign.safety.stage = 'stable';
      campaign.safety.since = state.turn;
      state.log.push(`${faction.name} initiated a safety pause.`);
      break;

    // ============================================================
    // FACTION-SPECIFIC ABILITY HANDLERS
    // ============================================================

    case 'open_research':
      campaign.lastPublishedTurn = state.turn;
      // OpenBrain: Share research openly for trust
      state.log.push(`${faction.name} openly shared their research methodology.`);
      break;

    case 'move_fast':
      // Nexus Labs: Rapid development with exposure
      faction.exposure += 2; // Additional exposure on top of base
      state.log.push(`${faction.name} moved fast on capability development.`);
      break;

    case 'state_resources':
      campaign.obligationUntil = state.turn + 3;
      // DeepCent: Access state compute resources
      state.log.push(`${faction.name} leveraged state compute resources.`);
      break;

    case 'executive_order': {
      // US Gov: Instant strong regulation
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      if (target && target.type === 'lab') {
        applyResourceDelta(target, { compute: -10 * effectBoost, influence: -4 * effectBoost });
        applyScoreDelta(target, 'capabilityScore', -8 * effectBoost);
        applyScoreDelta(target, 'safetyScore', 4 * effectBoost);
        campaign.regulatoryCoverage[target.id] = state.turn + 3;
        campaign.cooldowns[action.id] = state.turn + 3;
        recordIntelligence(state, faction.id, target.id, 'inspection');
        state.log.push(`${faction.name} issued an executive order affecting ${target.name}.`);
      }
      break;
    }

    case 'strategic_initiative': {
      // CN Gov: Boost allied lab
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      if (target && target.type === 'lab') {
        applyResourceDelta(target, { compute: 12 * effectBoost, capital: 8 * effectBoost, cybersecurity: 6 * effectBoost });
        applyScoreDelta(target, 'capabilityScore', 4 * effectBoost);
        state.log.push(`${faction.name} launched a strategic initiative supporting ${target.name}.`);
      }
      break;
    }

    case 'share_safety': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      if (target && target.type === 'lab') {
        const w = BALANCE.risk.window.shareSafety;
        const amount = w.assurance + getResearchPerks(faction).shareSafetyBonus;
        applyScoreDelta(target, 'safetyScore', amount);
        recordIntelligence(state, target.id, faction.id, 'inspection');
        campaign.cooldowns[action.id] = state.turn + w.cooldown;
        state.log.push(`${faction.name} shared its safety work with ${target.name} during the deployment window: +${amount} assurance for ${target.name}, and ${target.name} now has inspection-grade intelligence on ${faction.name}.`);
      }
      break;
    }
    case 'injunction': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      const targetDeployment = target ? ensureCampaignState(state).factions[target.id].deployment : null;
      if (target && targetDeployment) {
        const perks = getResearchPerks(faction);
        const delay = BALANCE.risk.window.injunction.delayQuarters + perks.injunctionDelayDelta;
        // Light touch makes an injunction cost more influence than the base move charged.
        if (perks.injunctionCostMult !== 1) applyResourceDelta(faction, { influence: -(perks.injunctionCostMult - 1) * BALANCE.risk.window.injunction.influenceCost });
        targetDeployment.launchTurn = Math.max(targetDeployment.launchTurn, state.turn) + delay;
        recordInjunction(state, faction.id, target.id, targetDeployment.announcedTurn, state.turn + delay);
        state.log.push(`${faction.name} obtained an injunction against ${target.name}'s launch, delaying it ${delay} quarters to turn ${targetDeployment.launchTurn}.`);
      }
      break;
    }
    case 'sabotage': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      campaign.cooldowns[action.id] = state.turn + BALANCE.risk.window.sabotage.cooldown;
      resolveSabotage(faction, target, state, rng);
      break;
    }
    case 'export_controls': {
      const target = choice.targetFactionId ? state.factions[choice.targetFactionId] : undefined;
      campaign.cooldowns[action.id] = state.turn + BALANCE.government.exportControls.cooldown;
      if (target && target.type === 'lab') applyExportControls(state, faction.id, target.id);
      break;
    }
    case 'court_region':
      courtRegion(state, faction, choiceRegionId(choice)!);
      break;
    case 'pressure_region':
      pressureRegion(state, faction, choiceRegionId(choice)!);
      break;
    case 'state_mobilization':
      campaign.cooldowns[action.id] = state.turn + BALANCE.government.mobilization.cooldown;
      activateMobilization(state, faction.id, 'cn_lab');
      break;

    case 'investigate_safety':
      campaign.auditUntil = state.turn + 3;
      campaign.lastIncidentResponse = state.turn;
      campaign.safety.since = state.turn;
      break;
    case 'contain_incident':
      campaign.lastIncidentResponse = state.turn;
      campaign.safety.stage = 'warning';
      campaign.safety.since = state.turn;
      withdrawDeployment(state, faction.id);
      break;
    default:
      break;
  }
  if (choice.openness === 'secret') {
    state.logVisibility ??= {};
    for (const entry of state.log.slice(actionLogStart)) {
      if (!entry.includes('caught spying') && !entry.includes('caught sabotaging') && !entry.includes('breached')) state.logVisibility[entry] = [faction.id];
    }
  }
  const after = { ...faction.resources, capability: faction.capabilityScore, safety: faction.safetyScore, research: getTotalResearch(faction) };
  const deltas = Object.fromEntries(Object.entries(after).map(([key, value]) => [key, Math.round((value - before[key as keyof typeof before]) * 10) / 10]).filter(([, value]) => value !== 0));
  state.actionResults?.push({ factionId: faction.id, actionId: choice.actionId, executed: true, deltas });
};

const resolveDetection = (faction: FactionState, state: GameState, rng: () => number): void => {
  if (faction.exposure <= 0) return;
  const chance = clamp(
    DETECTION.baseChance + faction.exposure * DETECTION.perExposure - faction.opsec * DETECTION.opsecFactor,
    0, DETECTION.maxChance,
  );
  if (rng() < chance) {
    applyResourceDelta(faction, { trust: -8, influence: -5 });
    applyScoreDelta(faction, 'safetyScore', -5);
    state.log.push(`${faction.name} was exposed for secret activity.`);
    noteRegionShock(state, faction.id, 'exposure');
    faction.exposure = 0;
  }
};

const advanceCalendar = (state: GameState): void => {
  state.turn += 1;
  state.quarter += 1;
  if (state.quarter > 4) {
    state.quarter = 1;
    state.year += 1;
  }
};

export const resolveTurn = (
  state: GameState,
  choices: Record<string, ActionChoice[]>,
  rng: () => number,
  playerFactionId?: string,
  /** Agents decided every AI offer and answer before this call: the scripted diplomacy stays off. Default scripted. */
  diplomacy: DiplomacyOptions = {},
): void => {
  if (state.gameOver) return;

  state.actionResults = [];
  const deployAttempts: string[] = [];
  const disclosures: ResearchDisclosure[] = [];
  ensureCampaignState(state);
  runCampaignDiplomacy(state, playerFactionId, diplomacy);
  advanceCalendar(state);
  state.log.push(`--- ${state.year} Q${state.quarter} ---`);
  enforcePostureDirectives(state);

  for (const faction of Object.values(state.factions)) {
    ensureResearchState(faction);
    ensureResearchGoals(faction);
  }

  for (const faction of Object.values(state.factions)) {
    applyIncome(faction, state);
  }

  tickAgreements(state);

  // Seeded initiative avoids giving the same faction every simultaneous launch
  // when research paths reach their milestones on a fixed calendar turn.
  const initiative = Object.keys(state.factions);
  for (let i = initiative.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [initiative[i], initiative[j]] = [initiative[j], initiative[i]];
  }
  for (const factionId of initiative) {
    const actionChoices = choices[factionId] ?? [];
    const faction = state.factions[factionId];
    if (!faction) continue;
    const limited = actionChoices.slice(0, ACTION_POINTS_PER_TURN);

    const actionCounts = new Map<string, number>();
    for (const choice of limited) {
      actionCounts.set(choice.actionId, (actionCounts.get(choice.actionId) ?? 0) + 1);
    }
    for (const [actionId, count] of actionCounts.entries()) {
      if (count > 1) {
        try {
          const entry = `${faction.name} concentrated efforts on ${getAction(actionId).name}; repeat effort has diminishing returns.`;
          state.log.push(entry);
          if (limited.filter(order => order.actionId === actionId).every(order => order.openness === 'secret')) {
            state.logVisibility ??= {};
            state.logVisibility[entry] = [faction.id];
          }
        } catch {
          state.log.push(`${faction.name} concentrated efforts on ${actionId}, amplifying impact.`);
        }
      }
    }

    const usedCounts = new Map<string, number>();
    for (const choice of limited) {
      const used = (usedCounts.get(choice.actionId) ?? 0) + 1;
      usedCounts.set(choice.actionId, used);
      const effectBoost = used > 1 ? 0.8 : 1;
      resolveAction(faction, choice, state, rng, deployAttempts, disclosures, effectBoost);
    }
  }

  // Gamemaster rulings (src/core/adjudication): a quarter resolved by ruling applies it here, in place of action choices; situations tick once a quarter.
  runQuarterHook(state, rng);

  applyResearchDisclosureSpillover(state, disclosures, state.log);

  for (const faction of Object.values(state.factions)) {
    resolveDetection(faction, state, rng);
  }

  for (const faction of Object.values(state.factions)) {
    const unlocked = [...completeDueProjects(state, faction), ...advanceTrainingRuns(state, faction)];
    if (unlocked.length) ensureCampaignState(state).factions[faction.id].lastResearchPurchaseTurn = state.turn;
    for (const techId of unlocked) {
      const entry = `${faction.name} completed ${getBet(techId)?.name ?? techId}.`;
      state.log.push(entry);
      state.logVisibility ??= {};
      state.logVisibility[entry] = [faction.id];
    }
  }

  // Moving to a new system generation erodes assurance and re-rolls how the public band is biased.
  for (const faction of Object.values(state.factions)) syncGeneration(state, faction, rng);

  // Validation (spec R2): safety-track output raises a lab's assurance, slower when it is already high
  // and at later generations. It is not paid from the pool; it runs after income and before launch resolution.
  for (const faction of Object.values(state.factions)) {
    if (faction.type !== 'lab') continue;
    applyScoreDelta(faction, 'safetyScore', getValidationGain(faction, ensureCampaignState(state).factions[faction.id].researchOutput.safety));
  }

  // Alliance benefits: allies share small research bonuses
  for (const [factionId, allies] of state.alliances.entries()) {
    const faction = state.factions[factionId];
    if (!faction || allies.length === 0) continue;
    for (const allyId of allies) {
      const ally = state.factions[allyId];
      if (!ally) continue;
      // Small trust bonus from alliance
      const tension = getTension(state, factionId, allyId);
      if (tension < 30) {
        faction.resources.trust = clamp(faction.resources.trust + 0.5, 0, 100);
      }
    }
  }

  // Update public opinion and decay tensions
  for (const faction of Object.values(state.factions)) {
    updatePublicOpinion(faction, state);
    updateHardPower(faction);
    updateSafetyPressure(state, faction, rng);
    updateInstitutionalCrisis(state, faction);
  }
  decayTensions(state);
  tickRegions(state, rng);

  state.globalSafety = computeGlobalSafety(state);

  // Resolve AGI launches: success wins, a contained failure sets the lab back, a catastrophe ends the game.
  for (const factionId of deployAttempts) {
    const faction = state.factions[factionId];
    if (!faction) continue;
    const band = getObservedLaunchRisk(state, factionId, factionId)!;
    // A launch whose visible band midpoint is above the license limit breaches a license, whatever the outcome.
    breachLicenseOnLaunch(state, factionId, bandMidpoint(band));
    const outcome = resolveLaunch(state, factionId, rng);
    state.log.push(describeLaunch(state, factionId, outcome, band));

    if (outcome === 'success') {
      const victoryResult = checkVictoryConditions(state, factionId, true);
      state.gameOver = true;
      state.winnerId = faction.id;
      state.victoryType = victoryResult.type ?? 'safe_agi';
      state.coWinnerId = victoryResult.coWinnerId;
      state.log.push(victoryResult.message);
      return;
    }

    if (outcome === 'catastrophe') {
      state.gameOver = true;
      state.winnerId = undefined;
      state.lossType = 'catastrophe';
      state.loserId = factionId;
      state.log.push(`Catastrophe: ${faction.name}'s system escaped control. Nobody wins.`);
      return;
    }

    applyContainedFailure(state, factionId);
    const c = BALANCE.risk.contained;
    state.log.push(`${faction.name} lost ${-c.capability} capability, ${-c.trust} trust and ${-c.capital} capital and cannot launch again for ${Math.max(1, c.relaunchCooldown + getResearchPerks(faction).relaunchCooldownDelta)} quarters. Every lab lost public support, governments gained influence and regulatory coverage over domestic labs, and global safety rose by ${c.globalSafetyModifier}.`);
  }

  // Decisive (non-deployment) victories — dominant, public trust, alliance, control.
  // Two difficulty gates apply (see constants.ts):
  //   1. Nothing can trigger before EARLIEST_DECISIVE_TURN.
  //   2. The condition must be HELD for VICTORY_SUSTAIN_TURNS consecutive turns
  //      (a single lucky spike is not enough — the lead must be sustained).
  let decisiveCandidate: { factionId: string; type: VictoryType; message: string } | null = null;
  updateControlStreaks(state);
  if (state.turn >= EARLIEST_DECISIVE_TURN) {
    for (const faction of Object.values(state.factions)) {
      const victoryResult = checkVictoryConditions(state, faction.id, false);
      if (victoryResult.victory && victoryResult.type) {
        decisiveCandidate = {
          factionId: faction.id,
          type: victoryResult.type,
          message: victoryResult.message,
        };
        break;
      }
    }
  }

  if (decisiveCandidate) {
    const watch = state.victoryWatch;
    if (watch && watch.factionId === decisiveCandidate.factionId && watch.type === decisiveCandidate.type) {
      watch.turns += 1;
    } else {
      state.victoryWatch = { factionId: decisiveCandidate.factionId, type: decisiveCandidate.type, turns: 1 };
    }

    // Control is sustained by its own consecutive-quarters counter (see `updateControlStreaks`).
    if (state.victoryWatch!.turns >= VICTORY_SUSTAIN_TURNS || decisiveCandidate.type === 'control') {
      state.gameOver = true;
      state.winnerId = decisiveCandidate.factionId;
      state.victoryType = decisiveCandidate.type;
      state.log.push(decisiveCandidate.message);
      return;
    }

    const watcherName = state.factions[decisiveCandidate.factionId]?.name ?? decisiveCandidate.factionId;
    state.log.push(
      `${watcherName} is on the brink of a decisive victory — holding the condition ${state.victoryWatch!.turns}/${VICTORY_SUSTAIN_TURNS} turns.`
    );
  } else {
    // Condition broken (or too early): reset the streak.
    state.victoryWatch = undefined;
  }

  // Check for government victory: time limit reached with all labs safe
  if (state.turn >= MAX_TURN) {
    const result = checkGovernmentVictory(state);
    if (result.victory) {
      state.gameOver = true;
      state.winnerId = result.winnerId;
      state.victoryType = 'regulatory';
      state.log.push(result.message);
    } else {
      // Time ran out without resolution - stalemate
      state.gameOver = true;
      state.winnerId = undefined;
      state.log.push('The AGI race ended in stalemate. No faction achieved a decisive outcome.');
    }
  }
};

/**
 * Check if governments have achieved victory by keeping all labs safe until the time limit.
 * Governments win if all labs have safetyScore >= threshold and global safety is high.
 */
export const checkGovernmentVictory = (state: GameState): {
  victory: boolean;
  winnerId?: string;
  message: string;
} => {
  if (state.turn < MAX_TURN) {
    return {
      victory: false,
      message: `Government victory is assessed at the campaign deadline (turn ${MAX_TURN}).`,
    };
  }
  const labs = Object.values(state.factions).filter(f => f.type === 'lab');
  const governments = Object.values(state.factions).filter(f => f.type === 'government');

  // Check if all labs meet safety threshold
  const allLabsSafe = labs.every(lab => lab.safetyScore >= GOVERNMENT_VICTORY.allLabsSafeThreshold);
  const globalSafetyMet = state.globalSafety >= GOVERNMENT_VICTORY.globalSafetyThreshold;

  if (allLabsSafe && globalSafetyMet) {
    // Find the government with highest influence as the winner
    const winningGov = governments.sort((a, b) => b.resources.influence - a.resources.influence)[0];
    return {
      victory: true,
      winnerId: winningGov?.id,
      message: `${winningGov?.name ?? 'Governments'} achieved regulatory victory! All labs maintained safe practices through ${state.year}.`,
    };
  }

  return {
    victory: false,
    message: 'Government victory conditions not met.',
  };
};
