/// <reference types="vite/client" />
/**
 * HUD adapter: the single place where the resource bar and race strip read the game.
 *
 * Everything the player is not entitled to know is already reduced to bands or "unknown" here, so the
 * components never see hidden values. Later engine packages (forecast API, posture, training runs) are
 * feature-detected: when they land, only `readEconomy` / `readTrainingRun` below change.
 *
 * Interface used by components:
 *   buildResourceModel(state, playerId, snapshot) -> ResourceModel
 *   buildRaceModel(state, playerId)               -> RaceModel
 *   advanceSnapshot(snapshot, turn, id, metrics)  -> HudSnapshot   (quarter-over-quarter baseline)
 */

import type { GameState } from '../../core/types.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { getGeneration, getLaunchRiskBand, getObservedLaunchRisk, bandMidpoint } from '../../core/risk.js';
import { getPublicGeneration } from '../../core/intelligence.js';
import { MAX_TURN } from '../../core/constants.js';
import { getFactionIdentity, FACTION_ORDER } from '../factionIdentity.js';
import {
  GOV_MILESTONE_LABELS,
  LAB_MILESTONE_LABELS,
  segmentProgress,
} from './progress.js';
import { knowledgeFromIntel, placePip, summarizeRace, trackPercent, trackPosition, type Knowledge, type RaceSummary, type Whisker } from './track.js';

/* ------------------------------------------------------------------ later-package seams */

export interface TrainingRun {
  techId: string;
  startTurn: number;
  endTurn: number;
  lockedCompute: number;
}

export interface Economy {
  capital: number;
  netIncome: number;
  runway: number | null;
  computeTotal: number;
  computeLocked: number;
  computeFree: number;
}

interface ForecastModule {
  getEconomyForecast?: (state: GameState, factionId: string) => Partial<Economy> | undefined;
}

// `forecast.ts` arrives with package E1. A glob resolves to nothing until the file exists.
const forecastModules = import.meta.glob('../../core/forecast.ts', { eager: true }) as Record<string, ForecastModule>;
const forecast: ForecastModule | undefined = Object.values(forecastModules)[0];

export function readTrainingRun(state: GameState, factionId: string): TrainingRun | null {
  const run = (ensureCampaignState(state).factions[factionId] as { trainingRun?: TrainingRun | null } | undefined)?.trainingRun;
  return run && typeof run.endTurn === 'number' ? run : null;
}

export function readEconomy(state: GameState, factionId: string): Economy {
  const faction = state.factions[factionId];
  const campaign = ensureCampaignState(state).factions[factionId];
  const run = readTrainingRun(state, factionId);
  const locked = run?.lockedCompute ?? 0;
  const base: Economy = {
    capital: faction.resources.capital,
    netIncome: campaign?.netIncome ?? 0,
    runway: campaign?.runway ?? null,
    computeTotal: faction.resources.compute,
    computeLocked: locked,
    computeFree: Math.max(0, faction.resources.compute - locked),
  };
  try {
    const f = forecast?.getEconomyForecast?.(state, factionId);
    if (f && typeof f.capital === 'number') {
      const computeTotal = f.computeTotal ?? base.computeTotal;
      const computeLocked = f.computeLocked ?? base.computeLocked;
      return {
        capital: f.capital,
        netIncome: f.netIncome ?? base.netIncome,
        runway: f.runway === undefined ? base.runway : f.runway,
        computeTotal,
        computeLocked,
        computeFree: f.computeFree ?? Math.max(0, computeTotal - computeLocked),
      };
    }
  } catch {
    /* fall back to the current engine */
  }
  return base;
}

/* ------------------------------------------------------------------ snapshot (quarter over quarter) */

export interface HudMetrics {
  capital: number;
  computeFree: number;
  trust: number;
  influence: number;
  /** Position on the milestone track as a percentage, 0-100. */
  capabilityPct: number;
  assurance: number;
  /** Midpoint of the visible launch-risk band in percent, or null with no intel. */
  riskMid: number | null;
}

export interface HudSnapshot {
  turn: number;
  factionId: string | null;
  current: HudMetrics | null;
  previous: HudMetrics | null;
}

export const emptySnapshot = (): HudSnapshot => ({ turn: -1, factionId: null, current: null, previous: null });

/** Keep last quarter's values: the baseline moves forward only when the turn number does. */
export function advanceSnapshot(snapshot: HudSnapshot, turn: number, factionId: string, metrics: HudMetrics): HudSnapshot {
  if (snapshot.factionId !== factionId || turn < snapshot.turn || !snapshot.current) {
    return { turn, factionId, current: metrics, previous: null };
  }
  if (turn === snapshot.turn) return { ...snapshot, current: metrics };
  return { turn, factionId, current: metrics, previous: snapshot.current };
}

/* ------------------------------------------------------------------ resource model */

export interface RiskReading {
  kind: 'own' | 'rival' | 'none';
  /** Label for the tile: "Launch risk" or "Top rival risk". */
  label: string;
  band: { low: number; high: number } | null;
  /** Who the band belongs to when it is a rival's. */
  ownerName: string | null;
}

export interface ResourceModel {
  factionId: string;
  name: string;
  kind: 'lab' | 'government';
  color: string;
  economy: Economy;
  trust: number;
  influence: number;
  capability: {
    generation: number;
    progress: number;
    complete: boolean;
    nextLabel: string;
    pct: number;
  };
  assurance: number;
  risk: RiskReading;
  trainingRun: TrainingRun | null;
  turn: number;
  displayTurn: number;
  maxTurn: number;
  yearQuarter: string;
  globalSafety: number;
  metrics: HudMetrics;
}

export function buildResourceModel(state: GameState, playerId: string): ResourceModel {
  const faction = state.factions[playerId];
  const identity = getFactionIdentity(playerId);
  const kind = faction.type === 'government' ? 'government' : 'lab';
  const { generation, progress } = segmentProgress(kind, faction.unlockedTechs);
  const labels = kind === 'government' ? GOV_MILESTONE_LABELS : LAB_MILESTONE_LABELS;
  const economy = readEconomy(state, playerId);
  const pct = trackPercent(trackPosition(generation, progress));
  const risk = readRisk(state, playerId);
  const mid = risk.band ? Math.round(bandMidpoint(risk.band) * 100) : null;
  return {
    factionId: playerId,
    name: identity.name || faction.name,
    kind,
    color: identity.color,
    economy,
    trust: faction.resources.trust,
    influence: faction.resources.influence,
    capability: {
      generation,
      progress,
      complete: generation >= 4,
      nextLabel: labels[Math.min(generation, 3)],
      pct,
    },
    assurance: faction.safetyScore,
    risk,
    trainingRun: readTrainingRun(state, playerId),
    turn: state.turn,
    displayTurn: Math.min(state.turn + 1, MAX_TURN),
    maxTurn: MAX_TURN,
    yearQuarter: `${state.year} Q${state.quarter}`,
    globalSafety: state.globalSafety,
    metrics: {
      capital: economy.capital,
      computeFree: economy.computeFree,
      trust: faction.resources.trust,
      influence: faction.resources.influence,
      capabilityPct: pct,
      assurance: faction.safetyScore,
      riskMid: mid,
    },
  };
}

/** Labs see their own band. Governments see the most dangerous band they can currently observe. */
function readRisk(state: GameState, playerId: string): RiskReading {
  const player = state.factions[playerId];
  if (player.type === 'lab') {
    const { low, high } = getLaunchRiskBand(state, playerId);
    return { kind: 'own', label: 'Launch risk', band: { low, high }, ownerName: null };
  }
  let best: { band: { low: number; high: number }; id: string } | null = null;
  for (const lab of Object.values(state.factions)) {
    if (lab.type !== 'lab') continue;
    const observed = getObservedLaunchRisk(state, playerId, lab.id);
    if (!observed) continue;
    if (!best || bandMidpoint(observed) > bandMidpoint(best.band)) best = { band: { low: observed.low, high: observed.high }, id: lab.id };
  }
  if (!best) return { kind: 'none', label: 'Top rival risk', band: null, ownerName: null };
  return { kind: 'rival', label: 'Top rival risk', band: best.band, ownerName: getFactionIdentity(best.id).name };
}

/* ------------------------------------------------------------------ race model */

export interface RacePip {
  id: string;
  name: string;
  kind: 'lab' | 'government';
  color: string;
  isPlayer: boolean;
  generation: number;
  progress: number;
  knowledge: Knowledge;
  pos: number;
  whisker: Whisker | null;
  nextLabel: string;
  /** A rival's launch-risk band, when the player has intel. For the player: their own band. */
  risk: { low: number; high: number } | null;
  /** Announced deployment window (public). */
  launchInQuarters: number | null;
  /** Training run in progress: shown for the player and for rivals on which the player has exact intel. */
  training: { endsInQuarters: number } | null;
}

export interface RaceModel {
  labs: RacePip[];
  governments: RacePip[];
  summary: RaceSummary;
}

export function buildRaceModel(state: GameState, playerId: string): RaceModel {
  const campaign = ensureCampaignState(state);
  const ids = [...FACTION_ORDER.filter((id) => state.factions[id]), ...Object.keys(state.factions).filter((id) => !FACTION_ORDER.includes(id))];
  const pips: RacePip[] = ids.map((id) => {
    const faction = state.factions[id];
    const kind = faction.type === 'government' ? 'government' : 'lab';
    const isPlayer = id === playerId;
    const knowledge = knowledgeFromIntel(isPlayer, campaign.intel[playerId]?.[id], state.turn);
    const publicGeneration = getPublicGeneration(state, id);
    const exact = segmentProgress(kind, faction.unlockedTechs);
    // Only the public generation is used unless the observer is entitled to the progress inside it.
    const generation = kind === 'lab' ? getGeneration(faction) : publicGeneration;
    const placement = placePip(generation, exact.progress, knowledge);
    const labels = kind === 'government' ? GOV_MILESTONE_LABELS : LAB_MILESTONE_LABELS;
    const observed = kind === 'lab' ? (isPlayer ? getLaunchRiskBand(state, id) : getObservedLaunchRisk(state, playerId, id)) : null;
    const deployment = campaign.factions[id]?.deployment;
    const run = knowledge === 'exact' ? readTrainingRun(state, id) : null;
    return {
      id,
      name: getFactionIdentity(id).name || faction.name,
      kind,
      color: getFactionIdentity(id).color,
      isPlayer,
      generation,
      progress: knowledge === 'exact' ? exact.progress : 0,
      knowledge,
      pos: placement.pos,
      whisker: placement.whisker,
      nextLabel: labels[Math.min(generation, 3)],
      risk: observed ? { low: observed.low, high: observed.high } : null,
      launchInQuarters: deployment && deployment.status === 'preparing' ? Math.max(0, deployment.launchTurn - state.turn) : null,
      training: run ? { endsInQuarters: Math.max(0, run.endTurn - state.turn) } : null,
    };
  });
  const labs = pips.filter((pip) => pip.kind === 'lab');
  const governments = pips.filter((pip) => pip.kind === 'government');
  return { labs, governments, summary: summarizeRace(labs, playerId) };
}
