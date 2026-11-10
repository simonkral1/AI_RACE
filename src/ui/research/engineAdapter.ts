/// <reference types="vite/client" />
/**
 * Research engine adapter: the single place where the research screens touch the game.
 *
 * Uses `src/core/researchChoice.ts` (package R1a, contract in Plans/OVERHAUL_V2.md section 13) when that file
 * exists, detected with `import.meta.glob` like the HUD adapter does for the forecast. Until then a fallback
 * keeps the screens usable on today's engine: projects are tracked here, advance with the quarterly research
 * income from `getResearchForecast`, and are added to `faction.unlockedTechs` when they finish.
 *
 * Interface used by the screens:
 *   engineMode()                         'engine' | 'fallback'
 *   readBoardInput(state, factionId)     -> BoardInput (owned ids, projects, pools, rivals' public forks)
 *   pendingChoices(state, factionId)     -> tracks with no project and something to start
 *   chooseBet(state, factionId, betId)   -> { ok: true } | { ok: false; reason }
 *   cancelBet(state, factionId, track)
 *   shouldPromptOnAdvance()              the quarterly "Choose research" prompt is on
 */

import type { FactionState, GameState } from '../../core/types.js';
import { betsFor, canStart, getBet } from '../../core/researchBets.js';
import { getResearchForecast } from '../../core/forecast.js';
import {
  TRACKS,
  buildBoardModel,
  type BoardInput,
  type ProjectInfo,
  type RivalChoices,
  type Track,
  type TrackStatus,
} from './viewModel.js';

export type ChooseResult = { ok: true } | { ok: false; reason: string };

/** The shape of `src/core/researchChoice.ts` per the contract. Every member is optional for detection. */
interface ChoiceModule {
  chooseResearch?: (state: GameState, factionId: string, betId: string) => ChooseResult;
  getCurrentProject?: (state: GameState, factionId: string, track: Track) => ProjectInfo | null;
  pendingResearchChoices?: (state: GameState, factionId: string) => Track[];
  cancelProject?: (state: GameState, factionId: string, track: Track) => void;
}

const modules = import.meta.glob('../../core/researchChoice.ts', { eager: true }) as Record<string, ChoiceModule>;
const engine: ChoiceModule | undefined = Object.values(modules)[0];
const hasEngine = Boolean(engine?.chooseResearch && engine.getCurrentProject && engine.pendingResearchChoices && engine.cancelProject);

export const engineMode = (): 'engine' | 'fallback' => (hasEngine ? 'engine' : 'fallback');

/** URL switch: `?research_prompt=1` forces the advance prompt on, `=0` off. Default: on with the real engine only. */
export const shouldPromptOnAdvance = (): boolean => {
  try {
    const flag = new URLSearchParams(window.location.search).get('research_prompt');
    if (flag === '1') return true;
    if (flag === '0') return false;
  } catch {
    /* not in a browser */
  }
  return hasEngine;
};

const FIRST_MILESTONE = { lab: 'cap_foundation_model', government: 'gov_model_eval_authority' } as const;

/* ------------------------------------------------------------------ fallback project tracking */

interface FallbackProject {
  betId: string;
  cost: number;
  progress: number;
  lastTurn: number;
}

const fallbackProjects = new WeakMap<FactionState, Partial<Record<Track, FallbackProject>>>();

const trackStatus = (state: GameState, factionId: string): Record<Track, TrackStatus> => {
  const forecast = getResearchForecast(state, factionId);
  return {
    capability: { pool: forecast.capability.pool, income: forecast.capability.incomePerQuarter },
    safety: { pool: forecast.safety.pool, income: forecast.safety.incomePerQuarter },
  };
};

/** Advance fallback projects to the current turn and complete the ones that are paid for. Idempotent. */
const syncFallback = (state: GameState, factionId: string): void => {
  const faction = state.factions[factionId];
  const mine = faction ? fallbackProjects.get(faction) : undefined;
  if (!faction || !mine) return;
  const status = trackStatus(state, factionId);
  for (const track of TRACKS) {
    const p = mine[track];
    if (!p) continue;
    if (state.turn > p.lastTurn) {
      p.progress += (state.turn - p.lastTurn) * status[track].income;
      p.lastTurn = state.turn;
    }
    if (p.progress >= p.cost) {
      faction.unlockedTechs.add(p.betId);
      delete mine[track];
    }
  }
};

const fallbackProject = (state: GameState, factionId: string, track: Track): ProjectInfo | null => {
  syncFallback(state, factionId);
  const faction = state.factions[factionId];
  const p = faction ? fallbackProjects.get(faction)?.[track] : undefined;
  if (!p) return null;
  const income = trackStatus(state, factionId)[track].income;
  const remaining = Math.max(0, p.cost - p.progress);
  return { betId: p.betId, cost: p.cost, progress: Math.min(p.cost, p.progress), etaQuarters: income > 0 ? Math.max(1, Math.ceil(remaining / income)) : null };
};

/* ------------------------------------------------------------------ reads */

export const getProject = (state: GameState, factionId: string, track: Track): ProjectInfo | null =>
  hasEngine ? engine!.getCurrentProject!(state, factionId, track) : fallbackProject(state, factionId, track);

/** Fork options (and irreversible projects) a faction has publicly taken, built or being built. */
const publicChoices = (state: GameState, factionId: string): Record<string, string> => {
  const faction = state.factions[factionId];
  if (!faction) return {};
  const chosen: Record<string, string> = {};
  const record = (id: string): void => {
    const bet = getBet(id);
    if (!bet) return;
    if (bet.kind === 'fork' && bet.fork) chosen[bet.fork] = bet.id;
    else if (bet.irreversible) chosen[bet.id] = bet.id;
  };
  faction.unlockedTechs.forEach(record);
  for (const track of TRACKS) {
    const p = getProject(state, factionId, track);
    if (p) record(p.betId);
  }
  return chosen;
};

/** What each other faction of the same kind has publicly chosen. Everything else stays unknown. */
export const readRivals = (state: GameState, factionId: string): RivalChoices[] => {
  const me = state.factions[factionId];
  if (!me) return [];
  return Object.values(state.factions)
    .filter((f) => f.id !== factionId && f.type === me.type)
    .map((f) => ({ factionId: f.id, chosen: publicChoices(state, f.id) }));
};

export const readBoardInput = (state: GameState, factionId: string): BoardInput => {
  syncFallback(state, factionId);
  const faction = state.factions[factionId];
  return {
    factionType: faction?.type ?? 'lab',
    owned: new Set(faction?.unlockedTechs ?? []),
    projects: { capability: getProject(state, factionId, 'capability'), safety: getProject(state, factionId, 'safety') },
    status: trackStatus(state, factionId),
    rivals: readRivals(state, factionId),
  };
};

export const pendingChoices = (state: GameState, factionId: string): Track[] => {
  if (hasEngine) return engine!.pendingResearchChoices!(state, factionId);
  const faction = state.factions[factionId];
  if (!faction) return [];
  const model = buildBoardModel(readBoardInput(state, factionId));
  return TRACKS.filter((t) => model.tracks[t].decisionNeeded);
};

/* ------------------------------------------------------------------ writes */

export const chooseBet = (state: GameState, factionId: string, betId: string): ChooseResult => {
  if (hasEngine) return engine!.chooseResearch!(state, factionId, betId);
  const faction = state.factions[factionId];
  const bet = getBet(betId);
  if (!faction || !bet) return { ok: false, reason: 'Unknown research.' };
  syncFallback(state, factionId);
  const input = readBoardInput(state, factionId);
  const gated = (bet.kind === 'bet' || bet.kind === 'project') && !input.owned.has(FIRST_MILESTONE[faction.type]);
  if (gated || !canStart(input.owned, betId, faction.type)) return { ok: false, reason: 'This is not available yet.' };
  if (betsFor(faction.type).some((o) => o.fork && o.fork === bet.fork && o.id !== bet.id && (input.owned.has(o.id) || input.projects[o.track]?.betId === o.id))) {
    return { ok: false, reason: 'Another option of this fork is already taken.' };
  }
  if (input.projects[bet.track]) return { ok: false, reason: 'This track already has a project.' };
  const mine = fallbackProjects.get(faction) ?? {};
  mine[bet.track] = { betId, cost: bet.cost, progress: 0, lastTurn: state.turn };
  fallbackProjects.set(faction, mine);
  return { ok: true };
};

export const cancelBet = (state: GameState, factionId: string, track: Track): void => {
  if (hasEngine) {
    engine!.cancelProject!(state, factionId, track);
    return;
  }
  const faction = state.factions[factionId];
  const mine = faction ? fallbackProjects.get(faction) : undefined;
  if (mine) delete mine[track];
};
