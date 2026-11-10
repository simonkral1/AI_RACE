/**
 * Training runs (Plans/OVERHAUL_V2.md R4). A lab milestone is not bought: once the capability pool covers its
 * cost it becomes eligible to run. The run starts when the lab has the free compute and can pay the capital;
 * while it runs, locked compute produces no research or product income (`getFreeCompute` subtracts it). The
 * milestone is owned, and assurance decay applied, when the run completes. Governments' milestones stay instant.
 *
 * Visibility: the owner always sees its run. An AGI-generation run becomes public one quarter after it starts
 * (earlier by `windowPublicEarlyQuarters`, from Staged release); every other run is learned only through fresh
 * inspection or espionage intel.
 */

import { BALANCE } from './constants.js';
import { ensureCampaignState } from './campaign.js';
import { getBet } from './researchBets.js';
import { getResearchPool, spendResearch } from './research.js';
import { completeBet, ensureResearchProjects } from './researchChoice.js';
import { getResearchMilestone, getTrainingRunPerks } from './researchStrategy.js';
import { applyResourceDelta } from './stats.js';
import type { FactionState, GameState } from './types.js';

export interface TrainingRun {
  techId: string;
  startTurn: number;
  /** The run completes at the end of the quarter in which the turn counter reaches this value. */
  endTurn: number;
  lockedCompute: number;
  /** Set once the public log line for an AGI-generation run has been written. */
  announced?: boolean;
}

export interface RunRequirements {
  techId: string;
  /** Free compute needed to start. */
  threshold: number;
  /** Capital paid when the run starts. */
  capital: number;
  /** Quarters from start to completion. */
  duration: number;
  /** Compute locked while it runs. */
  locked: number;
  final: boolean;
}

export type RunStatus =
  | { phase: 'running'; techId: string; quartersLeft: number; lockedCompute: number; text: string }
  | { phase: 'starting'; techId: string; requirements: RunRequirements; text: string }
  | {
      phase: 'waiting';
      techId: string;
      requirements: RunRequirements;
      /** What is missing, so the interface can say exactly what to fix. Null for the part that is satisfied. */
      missing: { compute: { need: number; have: number } | null; capital: { need: number; have: number } | null };
      text: string;
    };

export interface ObservedTrainingRun {
  techId: string | null;
  name: string | null;
  /** Quarters until it completes; 0 when it completes this quarter. */
  quartersLeft: number;
  /** Locked compute is known only to the owner and to labs holding intel on it. */
  lockedCompute: number | null;
  source: 'own' | 'intel' | 'public';
}

const FINAL_RUN_ID = 'cap_agi_breakthrough';

const quarters = (n: number): string => `${n} quarter${n === 1 ? '' : 's'}`;

export const isRunMilestone = (faction: Pick<FactionState, 'type'>, betId: string): boolean =>
  faction.type === 'lab' && betId in BALANCE.runs.milestones;

/** Threshold, capital, duration and locked compute of a milestone's run for this faction, after its perks. Null when the bet is not a lab milestone. */
export const getRunRequirements = (faction: FactionState, techId: string): RunRequirements | null => {
  const base = BALANCE.runs.milestones[techId];
  if (!base || faction.type !== 'lab') return null;
  const perks = getTrainingRunPerks(faction);
  const final = techId === FINAL_RUN_ID;
  return {
    techId,
    final,
    threshold: Math.min(BALANCE.runs.maxThreshold, Math.max(0, base.threshold + perks.runThresholdDelta + (final ? perks.finalRunThresholdDelta : 0))),
    capital: Math.max(0, Math.ceil(base.capital * perks.runCapitalMult * (final ? perks.finalRunCapitalMult : 1))),
    duration: Math.max(1, base.duration + perks.runDurationDelta + (final ? perks.finalRunDurationDelta : 0)),
    locked: base.locked,
  };
};

export const getTrainingRun = (state: GameState, factionId: string): TrainingRun | null =>
  ensureCampaignState(state).factions[factionId]?.trainingRun ?? null;

const runText = (run: TrainingRun, turn: number): string => {
  const left = Math.max(0, run.endTurn - turn);
  return left <= 0 ? `Training run: completes this quarter, ${run.lockedCompute} compute locked` : `Training run: ${quarters(left)} left, ${run.lockedCompute} compute locked`;
};

/**
 * What a milestone's run is doing for this faction: running, ready to start at the end of this quarter, or
 * waiting for something. Null when the bet is not a lab milestone, the pool does not yet cover its cost, or
 * another run is using the compute.
 */
export const getRunStatus = (state: GameState, factionId: string, techId: string): RunStatus | null => {
  const faction = state.factions[factionId];
  const req = faction && getRunRequirements(faction, techId);
  if (!faction || !req || faction.unlockedTechs.has(techId)) return null;
  const run = getTrainingRun(state, factionId);
  if (run) {
    return run.techId === techId
      ? { phase: 'running', techId, quartersLeft: Math.max(0, run.endTurn - state.turn), lockedCompute: run.lockedCompute, text: runText(run, state.turn) }
      : null;
  }
  const bet = getBet(techId);
  if (!bet || getResearchPool(faction, bet.track) < bet.cost) return null;
  const free = Math.floor(faction.resources.compute);
  const capital = Math.floor(faction.resources.capital);
  const missing = {
    compute: free < req.threshold ? { need: req.threshold, have: free } : null,
    capital: capital < req.capital ? { need: req.capital, have: capital } : null,
  };
  if (!missing.compute && !missing.capital) {
    return { phase: 'starting', techId, requirements: req, text: `Training run starts this quarter: ${req.locked} compute locked for ${quarters(req.duration)}, ${req.capital} capital` };
  }
  const parts: string[] = [];
  if (missing.compute) parts.push(`${missing.compute.need} free compute (you have ${missing.compute.have})`);
  if (missing.capital) parts.push(`${missing.capital.need} capital (you have ${missing.capital.have})`);
  return { phase: 'waiting', techId, requirements: req, missing, text: `Waiting for ${parts.join(' and ')}` };
};

/** The turn from which an AGI-generation run is public knowledge; null for the other runs. */
export const runPublicTurn = (faction: FactionState, run: TrainingRun): number | null =>
  run.techId === FINAL_RUN_ID
    ? run.startTurn + Math.max(0, BALANCE.runs.publicAfterQuarters - getTrainingRunPerks(faction).windowPublicEarlyQuarters)
    : null;

/** The run as the observer may know it: own run, an AGI run past its public turn, or a run seen through fresh inspection or espionage intel. */
export const getObservedTrainingRun = (state: GameState, observerId: string, targetId: string): ObservedTrainingRun | null => {
  const target = state.factions[targetId];
  const run = target && state.campaign?.factions[targetId]?.trainingRun;
  if (!target || !run) return null;
  const left = Math.max(0, run.endTurn - state.turn);
  const name = getBet(run.techId)?.name ?? null;
  if (observerId === targetId) return { techId: run.techId, name, quartersLeft: left, lockedCompute: run.lockedCompute, source: 'own' };
  const report = state.campaign?.intel[observerId]?.[targetId];
  if (report && report.expires >= state.turn && report.source !== 'publication') {
    return { techId: run.techId, name, quartersLeft: left, lockedCompute: run.lockedCompute, source: 'intel' };
  }
  const publicTurn = runPublicTurn(target, run);
  if (publicTurn !== null && state.turn >= publicTurn) return { techId: run.techId, name, quartersLeft: left, lockedCompute: null, source: 'public' };
  return null;
};

const logPrivate = (state: GameState, factionId: string, entry: string): void => {
  state.log.push(entry);
  state.logVisibility ??= {};
  state.logVisibility[entry] = [factionId];
};

/** Start the run of the lab's current capability-track milestone if the pool covers it, free compute meets the threshold and the capital can be paid. */
const tryStartRun = (state: GameState, faction: FactionState): void => {
  const campaign = ensureCampaignState(state).factions[faction.id];
  if (campaign.trainingRun) return;
  const betId = faction.researchProjects?.capability?.betId;
  const bet = betId ? getBet(betId) : undefined;
  if (!bet || !isRunMilestone(faction, bet.id) || faction.unlockedTechs.has(bet.id)) return;
  if (getRunStatus(state, faction.id, bet.id)?.phase !== 'starting') return;
  const req = getRunRequirements(faction, bet.id)!;
  if (!spendResearch(faction, bet.track, bet.cost)) return;
  applyResourceDelta(faction, { capital: -req.capital });
  campaign.trainingRun = {
    techId: bet.id,
    startTurn: state.turn,
    endTurn: state.turn + req.duration,
    lockedCompute: Math.min(req.locked, Math.floor(faction.resources.compute)),
  };
  logPrivate(state, faction.id, `${faction.name} began a training run for ${bet.name}: ${quarters(req.duration)}, ${campaign.trainingRun.lockedCompute} compute locked, ${req.capital} capital paid.`);
};

/** Write the public log line once an AGI-generation run is public knowledge. */
const announceIfPublic = (state: GameState, faction: FactionState): void => {
  const run = state.campaign?.factions[faction.id]?.trainingRun;
  if (!run || run.announced) return;
  const publicTurn = runPublicTurn(faction, run);
  if (publicTurn === null || state.turn < publicTurn) return;
  run.announced = true;
  state.log.push(`${faction.name} is running an AGI-generation training run, now public. It completes in turn ${run.endTurn}.`);
};

/**
 * Quarterly step for one lab, after income: complete a run that is due (the milestone is owned now and the
 * assurance decay applies at the generation sync), start the next run if it is eligible, and announce public
 * AGI runs. Returns the milestone ids completed.
 */
export const advanceTrainingRuns = (state: GameState, faction: FactionState): string[] => {
  if (faction.type !== 'lab') return [];
  const campaign = ensureCampaignState(state).factions[faction.id];
  const done: string[] = [];
  const run = campaign.trainingRun;
  if (run && state.turn >= run.endTurn) {
    campaign.trainingRun = null;
    const bet = getBet(run.techId);
    if (bet && !faction.unlockedTechs.has(bet.id)) {
      completeBet(state, faction, bet);
      done.push(bet.id);
    }
    ensureResearchProjects(faction);
  }
  tryStartRun(state, faction);
  announceIfPublic(state, faction);
  return done;
};

export interface RunPlan {
  techId: string;
  requirements: RunRequirements;
  /** Share of the milestone's cost the capability pool already covers (1 or more: eligible). */
  funded: number;
  running: boolean;
}

/**
 * The lab's next milestone run, for scripted policies and previews: what it will need and how close the pool is.
 * Null for governments and once all four milestones are owned.
 */
export const getNextRunPlan = (state: GameState, factionId: string): RunPlan | null => {
  const faction = state.factions[factionId];
  if (!faction || faction.type !== 'lab') return null;
  const techId = getResearchMilestone(faction).nextTechId;
  const requirements = techId ? getRunRequirements(faction, techId) : null;
  const bet = techId ? getBet(techId) : undefined;
  if (!techId || !requirements || !bet) return null;
  return {
    techId,
    requirements,
    funded: bet.cost > 0 ? getResearchPool(faction, bet.track) / bet.cost : 1,
    running: getTrainingRun(state, factionId)?.techId === techId,
  };
};
