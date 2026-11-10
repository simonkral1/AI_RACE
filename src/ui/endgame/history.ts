/**
 * Per-quarter race history for the endgame chart. UI state only: the engine keeps no history, so the render
 * pass appends one compact point each time the turn number changes. A small copy goes to localStorage under
 * its own key so a resumed campaign keeps its chart (the engine's save format has no field for it).
 */
import type { GameState } from '../../core/types.js';
import { getGeneration, type LaunchOutcome } from '../../core/risk.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { labsWithOpenWindow } from '../../core/actionRules.js';

export interface LabPoint {
  /** Milestones unlocked, 0 to 4. */
  gen: number;
  /** Assurance, 0 to 100. */
  assurance: number;
  capability: number;
}

export interface HistoryPoint {
  turn: number;
  labs: Record<string, LabPoint>;
}

export interface LaunchMark {
  turn: number;
  labId: string;
  outcome: LaunchOutcome;
  /** The band the player could see beforehand, or null when they had no read. */
  band: { low: number; high: number } | null;
}

export interface WindowMark {
  turn: number;
  labId: string;
  /** The turn the launch was scheduled for when announced. */
  launchTurn: number;
}

export interface RaceHistory {
  points: HistoryPoint[];
  launches: LaunchMark[];
  windows: WindowMark[];
}

export const emptyHistory = (): RaceHistory => ({ points: [], launches: [], windows: [] });

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** The state of every lab at this moment. */
export const snapshotPoint = (state: GameState): HistoryPoint => {
  const labs: Record<string, LabPoint> = {};
  for (const faction of Object.values(state.factions)) {
    if (faction.type !== 'lab') continue;
    labs[faction.id] = { gen: getGeneration(faction), assurance: round1(faction.safetyScore), capability: round1(faction.capabilityScore) };
  }
  return { turn: state.turn, labs };
};

/** Append a point for this turn, replacing one already recorded for the same turn. Returns true when something changed. */
export const recordPoint = (history: RaceHistory, state: GameState): boolean => {
  const point = snapshotPoint(state);
  const last = history.points[history.points.length - 1];
  if (last && last.turn > point.turn) return false;
  if (last && last.turn === point.turn) {
    history.points[history.points.length - 1] = point;
    return false;
  }
  history.points.push(point);
  return true;
};

/** Note any newly announced window. Returns true when something was added. */
export const recordWindows = (history: RaceHistory, state: GameState): boolean => {
  let added = false;
  const campaign = ensureCampaignState(state);
  for (const labId of labsWithOpenWindow(state)) {
    const deployment = campaign.factions[labId].deployment;
    if (!deployment) continue;
    if (history.windows.some((w) => w.labId === labId && w.turn === deployment.announcedTurn)) continue;
    history.windows.push({ turn: deployment.announcedTurn, labId, launchTurn: deployment.launchTurn });
    added = true;
  }
  return added;
};

const STORAGE_KEY = 'agi_race_history_v1';

/** Identifies a campaign well enough to tell a resumed one from a stale chart of another. */
export const fingerprint = (state: GameState, playerId: string, seed: number): string => `${seed}|${playerId}|${state.log[0] ?? ''}`;

export const saveHistory = (history: RaceHistory, key: string): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ key, history }));
  } catch {
    // Storage can be full or blocked; the chart then covers this session only.
  }
};

export const loadHistory = (key: string, state: GameState): RaceHistory | null => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { key?: string; history?: RaceHistory };
    if (parsed.key !== key || !parsed.history || !Array.isArray(parsed.history.points)) return null;
    const last = parsed.history.points[parsed.history.points.length - 1];
    if (last && last.turn > state.turn) return null;
    return { points: parsed.history.points, launches: parsed.history.launches ?? [], windows: parsed.history.windows ?? [] };
  } catch {
    return null;
  }
};

export const clearStoredHistory = (): void => {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
};
