/**
 * Read-only forecasts for the interface (spec R2). Pure and cheap: no state is changed except that the
 * faction's research goals and posture are filled in with defaults if missing.
 */

import { BALANCE } from './constants.js';
import { getEconomyBreakdown } from './campaign.js';
import { getFreeCompute } from './compute.js';
import { getRegionEffects, type RegionEffects } from './regions.js';
import { RESEARCH_TRACKS, getResearchOutput, getResearchPool, getProductIncome, techTrack } from './research.js';
import { getNextStep, getResearchPath, getResearchTarget } from './tech.js';
import { getRunStatus } from './trainingRuns.js';
import type { RunStatus } from './trainingRuns.js';
import type { GameState, ResearchTrack } from './types.js';

export interface TrackForecast {
  track: ResearchTrack;
  /** Research points in the pool now. */
  pool: number;
  /** Quarterly output at the current posture, before sprints. */
  incomePerQuarter: number;
  /** The track's research goal, or null when nothing is left to research on this track. */
  targetId: string | null;
  /** The next tech to buy on the way to the goal. */
  nextTechId: string | null;
  nextTechCost: number;
  /**
   * Quarters until the goal is complete at the current posture: income arrives each quarter and at most
   * one tech is bought per quarter. 0 when there is no goal, null when it cannot finish within the horizon.
   */
  etaQuarters: number | null;
  /**
   * Lab milestone goals only, once the pool covers the cost: the training run that is running, about to start,
   * or waiting. `run.text` says exactly what is missing ("Waiting for 55 free compute (you have 48)").
   */
  run: RunStatus | null;
}

export interface EconomyForecast {
  capital: number;
  /** Capital per quarter after upkeep and agreement costs, including the products share. */
  netIncome: number;
  /** Whole quarters of capital left at the current net income, or null when income is not negative. */
  runway: number | null;
  computeTotal: number;
  computeLocked: number;
  computeFree: number;
  /** Quarterly yield of the products share: capital for labs, influence for governments. */
  productIncome: number;
  /** What the contested regions do for this faction right now: compute yield, Gulf lease discount, market access (spec R8). */
  regionEffects: RegionEffects | null;
}

const emptyForecast = (track: ResearchTrack): TrackForecast => ({
  track, pool: 0, incomePerQuarter: 0, targetId: null, nextTechId: null, nextTechCost: 0, etaQuarters: 0, run: null,
});

export const getResearchForecast = (state: GameState, factionId: string): Record<ResearchTrack, TrackForecast> => {
  const faction = state.factions[factionId];
  if (!faction) return { capability: emptyForecast('capability'), safety: emptyForecast('safety') };
  const output = getResearchOutput(state, factionId);
  const result = {} as Record<ResearchTrack, TrackForecast>;
  for (const track of RESEARCH_TRACKS) {
    const income = output[track];
    const pool = getResearchPool(faction, track);
    const targetId = getResearchTarget(faction, track) ?? null;
    const next = getNextStep(faction, track);
    const run = targetId ? getRunStatus(state, factionId, targetId) : null;
    let eta: number | null = 0;
    // A run in progress has been paid from the pool already: the goal completes with the run.
    if (run?.phase === 'running') eta = Math.max(1, run.quartersLeft);
    else if (targetId) {
      const path = getResearchPath(faction, targetId);
      // Each step is paid from the pool of its own track; a few government goals cross tracks, so count this track's steps.
      eta = quartersToFinish(path.filter((node) => techTrack(node) === track).map((node) => node.cost), pool, income);
    }
    result[track] = {
      track, pool, incomePerQuarter: income, targetId, nextTechId: next?.id ?? null, nextTechCost: next?.cost ?? 0, etaQuarters: eta,
      run,
    };
  }
  return result;
};

/** Walk quarter by quarter: income arrives, then one tech is bought if the pool covers it. */
const quartersToFinish = (costs: number[], pool: number, income: number): number | null => {
  if (costs.length === 0) return 0;
  let balance = pool;
  let index = 0;
  for (let quarter = 1; quarter <= BALANCE.research.etaHorizon; quarter += 1) {
    balance += income;
    if (balance >= costs[index]) {
      balance -= costs[index];
      index += 1;
      if (index >= costs.length) return quarter;
    }
  }
  return null;
};

export const getEconomyForecast = (state: GameState, factionId: string): EconomyForecast => {
  const faction = state.factions[factionId];
  if (!faction) return { capital: 0, netIncome: 0, runway: null, computeTotal: 0, computeLocked: 0, computeFree: 0, productIncome: 0, regionEffects: null };
  // Next quarter's view: leases that end this turn have lapsed by then.
  const breakdown = getEconomyBreakdown(state, faction, state.turn + 1);
  const netIncome = Math.round(breakdown.net * 10) / 10;
  const capital = faction.resources.capital;
  const computeTotal = faction.resources.compute;
  const computeFree = getFreeCompute(state, factionId);
  return {
    capital,
    netIncome,
    runway: netIncome < 0 ? Math.floor(Math.max(0, capital - breakdown.agreementUpkeep) / -netIncome) : null,
    computeTotal,
    computeLocked: Math.max(0, computeTotal - computeFree),
    computeFree,
    productIncome: getProductIncome(state, factionId).amount,
    regionEffects: getRegionEffects(state, factionId),
  };
};
