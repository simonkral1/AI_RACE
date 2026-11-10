/**
 * Research choice (Plans/OVERHAUL_V2.md sections 12 and 13). The player, and every scripted or agent-driven
 * faction, picks a research bet; one project runs per track. A fork option locks in when it is chosen. A project
 * completes at the end of the quarter in which the track's pool covers its cost (milestones will become
 * training runs in a later package). Nothing here picks for a faction: choices come from the caller.
 */
import { ensureCampaignState, changeBilateralTrust, homeGovernment } from './campaign.js';
import { aggregatePerks, betsFor, canStart, getBet, isClosed } from './researchBets.js';
import type { ResearchBet } from './researchBets.js';
import { RESEARCH_TRACKS, addResearch, getResearchOutput, getResearchPool, spendResearch } from './research.js';
import { firstMilestoneId } from './researchStrategy.js';
import { applyResourceDelta, applyScoreDelta, applyStatDelta } from './stats.js';
import { getRunStatus, getTrainingRun, isRunMilestone } from './trainingRuns.js';
import type { RunStatus } from './trainingRuns.js';
import type { FactionState, GameState, ResearchProject, ResearchTrack, TechEffect } from './types.js';

export type ChooseResult = { ok: true } | { ok: false; reason: string };

export interface CurrentProject {
  betId: string;
  cost: number;
  /** Research points of this track's pool counted toward the cost (never more than the cost). */
  progress: number;
  /** Quarters until it completes at the current output: 1 means at the end of the coming quarter. null when output is zero. */
  etaQuarters: number | null;
  /**
   * Lab milestones only, once the pool covers the cost: the training run that is running, about to start, or
   * waiting for compute or capital (`run.text` says exactly what is missing). Null otherwise.
   */
  run: RunStatus | null;
}

const fail = (reason: string): ChooseResult => ({ ok: false, reason });

/** One-off effects of a node. Perks are not applied here: they live in `aggregatePerks`. */
export const applyTechEffects = (faction: FactionState, effects: TechEffect[]): void => {
  for (const effect of effects) {
    switch (effect.kind) {
      case 'capability':
        applyScoreDelta(faction, 'capabilityScore', effect.delta);
        break;
      case 'safety':
        applyScoreDelta(faction, 'safetyScore', effect.delta);
        break;
      case 'resource':
        applyResourceDelta(faction, { [effect.key]: effect.delta });
        break;
      case 'stat':
        applyStatDelta(faction, effect.key, effect.delta);
        break;
      case 'unlockAgi':
        faction.canDeployAgi = true;
        break;
      default:
        break;
    }
  }
};

const projectOf = (faction: FactionState, track: ResearchTrack): ResearchProject | undefined => faction.researchProjects?.[track];

/** Keep the legacy goal mirrors (`researchTargets`, `researchTarget`) in step with the projects. */
const mirrorTargets = (faction: FactionState): void => {
  faction.researchTargets ??= {};
  for (const track of RESEARCH_TRACKS) {
    const id = projectOf(faction, track)?.betId;
    if (id) faction.researchTargets[track] = id;
    else delete faction.researchTargets[track];
  }
  faction.researchTarget = faction.researchTargets.capability;
};

const writeProject = (faction: FactionState, track: ResearchTrack, project: ResearchProject | undefined): void => {
  faction.researchProjects ??= {};
  if (project) faction.researchProjects[track] = project;
  else delete faction.researchProjects[track];
  mirrorTargets(faction);
};

/**
 * Drop projects that can no longer run (owned, closed by a fork, unknown ids from old saves) and keep the
 * mirrors valid. Never starts anything. Safe to call every turn and on freshly loaded states.
 */
export const ensureResearchProjects = (faction: FactionState): void => {
  faction.researchProjects ??= {};
  for (const track of RESEARCH_TRACKS) {
    const project = projectOf(faction, track);
    if (!project) continue;
    const bet = getBet(project.betId);
    const stale = !bet || bet.track !== track || faction.unlockedTechs.has(bet.id) || isClosed(faction.unlockedTechs, bet.id) || !bet.allowedFor.includes(faction.type);
    if (stale) delete faction.researchProjects[track];
  }
  mirrorTargets(faction);
};

/** Why a faction cannot start this bet right now, or null when it can. Ignores whether the track is busy. */
export const whyCannotStart = (faction: FactionState, betId: string): string | null => {
  const bet = getBet(betId);
  if (!bet) return 'Unknown research bet.';
  if (!bet.allowedFor.includes(faction.type)) return 'This research is not available to your kind of faction.';
  if (faction.unlockedTechs.has(betId)) return 'Already researched.';
  if (isClosed(faction.unlockedTechs, betId)) {
    const taken = [...faction.unlockedTechs].map(getBet).find((o) => o && o.fork === bet.fork);
    return `Closed: you already chose ${taken?.name ?? 'another option'}.`;
  }
  if (bet.kind !== 'milestone' && bet.kind !== 'fork') {
    const first = firstMilestoneId(faction.type);
    if (!faction.unlockedTechs.has(first)) return `Needs ${getBet(first)?.name ?? first} first.`;
  }
  if (!canStart(faction.unlockedTechs, betId, faction.type)) {
    const missing = bet.prereqs.find((p) => !faction.unlockedTechs.has(p));
    if (missing) return `Needs ${getBet(missing)?.name ?? missing} first.`;
    if (bet.anyOf.length > 0 && !bet.anyOf.some((a) => faction.unlockedTechs.has(a))) return `Needs one of: ${bet.anyOf.map((a) => getBet(a)?.name ?? a).join(', ')}.`;
    if (bet.line && bet.level && bet.level > 1) return `Needs ${getBet(`${bet.line}_${bet.level - 1}`)?.name ?? 'the previous level'} first.`;
    return 'Prerequisites not met.';
  }
  return null;
};

/** Every bet the faction could start now (ignoring a busy track), in data order. */
export const getStartableBets = (faction: FactionState, track?: ResearchTrack): ResearchBet[] => {
  const out: ResearchBet[] = [];
  for (const bet of betsOf(faction)) {
    if (track && bet.track !== track) continue;
    if (whyCannotStart(faction, bet.id) === null) out.push(bet);
  }
  return out;
};

const betsOf = (faction: FactionState): ResearchBet[] => betsFor(faction.type);

/** Start a project on the bet's track. The shared implementation of `chooseResearch` for callers without a game state. */
export const startProject = (faction: FactionState, betId: string, turn: number): ChooseResult => {
  ensureResearchProjects(faction);
  const reason = whyCannotStart(faction, betId);
  if (reason) return fail(reason);
  const bet = getBet(betId)!;
  const running = projectOf(faction, bet.track);
  if (running) {
    return fail(running.betId === betId ? 'Already in progress.' : `Your ${bet.track} track is already working on ${getBet(running.betId)?.name ?? running.betId}.`);
  }
  writeProject(faction, bet.track, { betId, startTurn: turn });
  return { ok: true };
};

export const chooseResearch = (state: GameState, factionId: string, betId: string): ChooseResult => {
  const faction = state.factions[factionId];
  if (!faction) return fail('Unknown faction.');
  if (state.gameOver) return fail('The game is over.');
  return startProject(faction, betId, state.turn);
};

const projectEta = (state: GameState, factionId: string, track: ResearchTrack, cost: number, pool: number): number | null => {
  if (pool >= cost) return 1;
  const income = getResearchOutput(state, factionId)[track];
  return income > 0 ? Math.max(1, Math.ceil((cost - pool) / income)) : null;
};

export const getCurrentProject = (state: GameState, factionId: string, track: ResearchTrack): CurrentProject | null => {
  const faction = state.factions[factionId];
  const project = faction && projectOf(faction, track);
  const bet = project && getBet(project.betId);
  if (!faction || !bet || bet.track !== track || faction.unlockedTechs.has(bet.id) || isClosed(faction.unlockedTechs, bet.id)) return null;
  const pool = getResearchPool(faction, track);
  const run = isRunMilestone(faction, bet.id) ? getRunStatus(state, factionId, bet.id) : null;
  // A run in progress has already been paid from the pool: the project is fully funded and finishes with the run.
  if (run?.phase === 'running') return { betId: bet.id, cost: bet.cost, progress: bet.cost, etaQuarters: Math.max(1, run.quartersLeft), run };
  const eta = projectEta(state, factionId, track, bet.cost, pool);
  // A funded milestone that cannot start waits on compute or capital, not on research.
  const etaQuarters = run?.phase === 'waiting' ? null : run?.phase === 'starting' && eta !== null ? eta + run.requirements.duration : eta;
  return { betId: bet.id, cost: bet.cost, progress: Math.min(pool, bet.cost), etaQuarters, run };
};

/** Tracks with no project and at least one bet that could be started. */
export const pendingResearchChoices = (state: GameState, factionId: string): ResearchTrack[] => {
  const faction = state.factions[factionId];
  if (!faction) return [];
  return RESEARCH_TRACKS.filter((track) => getCurrentProject(state, factionId, track) === null && getStartableBets(faction, track).length > 0);
};

/** Drop the track's project. Allowed for milestones, bets and projects; not for a fork option, which is locked once chosen. */
export const cancelProject = (state: GameState, factionId: string, track: ResearchTrack): ChooseResult => {
  const faction = state.factions[factionId];
  if (!faction) return fail('Unknown faction.');
  const project = projectOf(faction, track);
  const bet = project && getBet(project.betId);
  if (!project || !bet) return fail('No project is running on this track.');
  if (bet.kind === 'fork') return fail('A fork choice is locked once it is made.');
  if (getTrainingRun(state, factionId)?.techId === bet.id) return fail('The training run is under way and cannot be cancelled.');
  writeProject(faction, track, undefined);
  return { ok: true };
};

const labsOtherThan = (state: GameState, id: string): FactionState[] =>
  Object.values(state.factions).filter((f) => f.type === 'lab' && f.id !== id);

/**
 * A bet has just been acquired: add it, apply its one-off effects and the one-off parts of its perks, and
 * record public choices. `state` may be omitted by callers that only have a faction; the parts that touch
 * other factions or the campaign are then skipped.
 */
export const completeBet = (state: GameState | undefined, faction: FactionState, bet: ResearchBet): void => {
  faction.unlockedTechs.add(bet.id);
  applyTechEffects(faction, bet.effects);
  const perks = aggregatePerks(faction.unlockedTechs);

  // Milestones: later-milestone capability from Scale; the final milestone ends the final run.
  if (bet.kind === 'milestone' && faction.type === 'lab') {
    if (perks.capabilityPerLaterMilestone) applyScoreDelta(faction, 'capabilityScore', perks.capabilityPerLaterMilestone);
    if (bet.id === 'cap_agi_breakthrough') {
      // This is called when the final training run completes (src/core/trainingRuns.ts).
      if (perks.finalRunAssurance) applyScoreDelta(faction, 'safetyScore', perks.finalRunAssurance);
      if (state && perks.stagedRelease) ensureCampaignState(state).factions[faction.id].stagedReleaseSince = state.turn;
    }
  }
  if (!state) return;

  const own = bet.perks;
  if (own.rivalCapabilityGrant) {
    for (const rival of labsOtherThan(state, faction.id)) addResearch(rival, 'capability', own.rivalCapabilityGrant);
  }
  if (own.domesticLabTrustDelta) {
    for (const lab of Object.values(state.factions)) {
      if (lab.type === 'lab' && homeGovernment(lab.id) === faction.id) changeBilateralTrust(state, faction.id, lab.id, own.domesticLabTrustDelta);
    }
  }
  if (own.allLabTrustDelta) {
    for (const lab of Object.values(state.factions)) if (lab.type === 'lab') changeBilateralTrust(state, faction.id, lab.id, own.allLabTrustDelta);
  }
  if (bet.kind === 'fork' || bet.irreversible) {
    ensureCampaignState(state).factions[faction.id].publicResearch.push({ betId: bet.id, turn: state.turn });
    state.log.push(`${faction.name} committed to ${bet.name}${bet.forkLabel ? ` (${bet.forkLabel.toLowerCase()})` : ''}.`);
  }
};

/**
 * Finish every project whose cost the pool now covers. At most one per track per quarter. Returns the ids
 * completed, capability track first. Called by the engine after income each quarter.
 */
export const completeDueProjects = (state: GameState | undefined, faction: FactionState): string[] => {
  ensureResearchProjects(faction);
  const done: string[] = [];
  for (const track of RESEARCH_TRACKS) {
    const project = projectOf(faction, track);
    const bet = project && getBet(project.betId);
    if (!bet) continue;
    // A lab milestone completes through a training run (src/core/trainingRuns.ts) when a game state exists.
    if (state && isRunMilestone(faction, bet.id)) continue;
    if (getResearchPool(faction, track) < bet.cost) continue;
    if (!spendResearch(faction, track, bet.cost)) continue;
    writeProject(faction, track, undefined);
    completeBet(state, faction, bet);
    done.push(bet.id);
  }
  return done;
};
