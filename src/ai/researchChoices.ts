/**
 * Research choices made by faction agents. The decide prompt lists, for each idle track, the bets the faction
 * could start; the reply may carry `research: { capability?: betId, safety?: betId }`. Replies are validated
 * with `whyCannotStart` and applied through `chooseResearch`. A track the agent leaves out stays idle this
 * quarter. The scripted `researchPolicy` is not involved here (it serves the simulator and ?no_llm=1).
 */
import { getResearchForecast } from '../core/forecast.js';
import { getPublicResearch } from '../core/intelligence.js';
import { getBet } from '../core/researchBets.js';
import { RESEARCH_TRACKS } from '../core/research.js';
import { chooseResearch, getCurrentProject, getStartableBets, whyCannotStart } from '../core/researchChoice.js';
import type { FactionState, GameState, ResearchTrack } from '../core/types.js';
import type { RepairValidation } from './agentRepair.js';

export type ResearchReply = Partial<Record<ResearchTrack, string>>;

const eta = (cost: number, pool: number, income: number): number | null => {
  if (pool >= cost) return 1;
  return income > 0 ? Math.max(1, Math.ceil((cost - pool) / income)) : null;
};

/** One option as the agent sees it. */
const optionView = (bet: NonNullable<ReturnType<typeof getBet>>, pool: number, income: number) => ({
  id: bet.id,
  name: bet.name,
  kind: bet.kind,
  ...(bet.kind === 'fork' ? { fork: bet.forkLabel ?? bet.fork, closesTheOtherOptionsForTheCampaign: true, publicOnceChosen: true } : {}),
  ...(bet.line ? { line: bet.lineName ?? bet.line, level: bet.level } : {}),
  ...(bet.irreversible ? { irreversibleAndPublic: true } : {}),
  summary: bet.summary,
  tradeoff: bet.tradeoff,
  cost: bet.cost,
  etaQuarters: eta(bet.cost, pool, income),
});

/** Tracks with no project and at least one startable bet, in order. */
export const idleTracksWithChoices = (state: GameState, factionId: string): ResearchTrack[] => {
  const faction = state.factions[factionId];
  if (!faction) return [];
  return RESEARCH_TRACKS.filter((track) => getCurrentProject(state, factionId, track) === null && getStartableBets(faction, track).length > 0);
};

/**
 * The `research.choices` part of the decide prompt: for each idle track the startable bets with summary,
 * tradeoff, cost and ETA; the projects already running; and what rivals have publicly committed to.
 */
export const researchChoicesSection = (state: GameState, factionId: string): Record<string, unknown> => {
  const faction = state.factions[factionId];
  if (!faction) return {};
  const forecast = getResearchForecast(state, factionId);
  const choices: Partial<Record<ResearchTrack, unknown[]>> = {};
  const running: Partial<Record<ResearchTrack, { betId: string; name: string; cost: number; progress: number; etaQuarters: number | null }>> = {};
  for (const track of RESEARCH_TRACKS) {
    const project = getCurrentProject(state, factionId, track);
    if (project) {
      running[track] = { betId: project.betId, name: getBet(project.betId)?.name ?? project.betId, cost: project.cost, progress: Math.round(project.progress * 10) / 10, etaQuarters: project.etaQuarters };
      continue;
    }
    const options = getStartableBets(faction, track);
    if (options.length) choices[track] = options.map((bet) => optionView(bet, forecast[track].pool, forecast[track].incomePerQuarter));
  }
  const rivalsPublic = Object.values(state.factions)
    .filter((other) => other.id !== factionId)
    .map((other) => ({ factionId: other.id, name: other.name, commitments: getPublicResearch(state, other.id) }))
    .filter((entry) => entry.commitments.length > 0);
  const idle = idleTracksWithChoices(state, factionId);
  return {
    researchChoices: {
      rule: 'One project per track. You choose what an idle track works on by naming a bet id under "research" in your reply ({"research":{"capability":"<betId>","safety":"<betId>"}}). A track you leave out stays idle this quarter and its output accumulates. Choosing a fork option closes its sibling options for the rest of the campaign, and fork choices and irreversible bets are public: rivals see them.',
      idleTracks: idle,
      choices,
      runningProjects: running,
      rivalsPublicCommitments: rivalsPublic,
      yourPublicCommitments: getPublicResearch(state, factionId),
    },
  };
};

/**
 * Validate the optional `research` of a decide reply: an object whose keys are idle tracks and whose values
 * are bets that can start now on that track. A missing field is fine (the idle tracks stay idle).
 */
export const validateResearchReply = (raw: unknown, state: GameState, factionId: string): RepairValidation<ResearchReply | null> => {
  const research = raw && typeof raw === 'object' ? (raw as { research?: unknown }).research : undefined;
  if (research === undefined || research === null) return { ok: true, value: null };
  const faction: FactionState | undefined = state.factions[factionId];
  if (!faction) return { ok: false, message: 'Unknown faction.' };
  if (typeof research !== 'object' || Array.isArray(research)) {
    return { ok: false, message: 'Reply "research" must be {"capability":"<betId>","safety":"<betId>"}; leave a track out to keep it idle.' };
  }
  const problems: string[] = [];
  const value: ResearchReply = {};
  for (const [key, id] of Object.entries(research as Record<string, unknown>)) {
    if (id === undefined || id === null || id === '') continue;
    if (key !== 'capability' && key !== 'safety') {
      problems.push(`research.${key}: the tracks are "capability" and "safety".`);
      continue;
    }
    const betId = typeof id === 'string' ? id.trim() : '';
    const bet = betId ? getBet(betId) : undefined;
    if (!bet) {
      problems.push(`research.${key}: "${String(id)}" is not a research bet id; choose one listed under researchChoices.choices.${key}.`);
      continue;
    }
    if (bet.track !== key) {
      problems.push(`research.${key}: ${bet.name} is a ${bet.track} bet, not a ${key} one.`);
      continue;
    }
    const running = getCurrentProject(state, factionId, key);
    if (running) {
      problems.push(`research.${key}: your ${key} track is already working on ${getBet(running.betId)?.name ?? running.betId}; leave it out.`);
      continue;
    }
    const reason = whyCannotStart(faction, betId);
    if (reason) {
      problems.push(`research.${key}: ${bet.name} cannot start: ${reason}`);
      continue;
    }
    value[key] = betId;
  }
  if (problems.length) return { ok: false, message: problems.join('\n') };
  return { ok: true, value: Object.keys(value).length ? value : null };
};

/** Start the chosen projects. Returns the bet ids that actually started (a rejected one leaves its track idle). */
export const applyResearchChoices = (state: GameState, factionId: string, research: ResearchReply | undefined): string[] => {
  if (!research) return [];
  const started: string[] = [];
  for (const track of RESEARCH_TRACKS) {
    const betId = research[track];
    if (betId && chooseResearch(state, factionId, betId).ok) started.push(betId);
  }
  return started;
};
