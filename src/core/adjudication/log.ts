/** The ruling log (`state.rulings`): the last few quarters of intents, verdicts, odds, rolls and effects, plus follow-up notes. */
import { BALANCE } from '../constants.js';
import type { GameState } from '../types.js';
import type { FollowUp, QuarterRecord, RulingLog } from './types.js';

export const ensureRulingLog = (state: GameState): RulingLog => {
  state.rulings ??= { quarters: [], followUps: [] };
  state.rulings.quarters ??= [];
  state.rulings.followUps ??= [];
  return state.rulings;
};

export const recordQuarter = (state: GameState, record: QuarterRecord): void => {
  const log = ensureRulingLog(state);
  log.quarters.push(record);
  log.quarters = log.quarters.slice(-BALANCE.adjudication.logQuarters);
};

/** The last recorded quarter's ruling records, newest last. */
export const getRulingHistory = (state: GameState, limit: number = BALANCE.adjudication.logQuarters): QuarterRecord[] =>
  ensureRulingLog(state).quarters.slice(-limit);

/** Follow-up notes due on or before the given turn, optionally only those a faction may see (its own and world-level). */
export const dueFollowUps = (state: GameState, turn: number = state.turn + 1, factionId?: string): FollowUp[] =>
  ensureRulingLog(state).followUps.filter((f) => f.dueTurn <= turn && (!factionId || !f.factionId || f.factionId === factionId));

/** Drop follow-ups that came due before this turn (call once a quarter after the gamemaster has seen them). */
export const clearDueFollowUps = (state: GameState, turn: number = state.turn): void => {
  const log = ensureRulingLog(state);
  log.followUps = log.followUps.filter((f) => f.dueTurn > turn);
};

/** Compact form for the save: only the kept quarters, and no empty arrays or fields. */
export const serializeRulings = (log: RulingLog | undefined): RulingLog | undefined => {
  if (!log || (!log.quarters?.length && !log.followUps?.length)) return undefined;
  const strip = <T extends object>(value: T): T => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || (Array.isArray(v) && v.length === 0) || v === '') continue;
      out[k] = v;
    }
    return out as T;
  };
  return {
    quarters: (log.quarters ?? []).slice(-BALANCE.adjudication.logQuarters).map((q) => strip({
      ...q,
      records: q.records.map((r) => strip(r)),
    })),
    followUps: (log.followUps ?? []).map((f) => strip(f)),
  };
};

/** Saves written before rulings existed have none; fields dropped by `serializeRulings` come back as empty arrays. */
export const restoreRulings = (saved: RulingLog | undefined): RulingLog | undefined => {
  if (!saved) return undefined;
  return {
    quarters: (saved.quarters ?? []).map((q) => ({
      ...q,
      worldApplied: q.worldApplied ?? [],
      worldClamped: q.worldClamped ?? [],
      situationNotes: q.situationNotes ?? [],
      records: (q.records ?? []).map((r) => ({ ...r, checks: r.checks ?? [], applied: r.applied ?? [], clamped: r.clamped ?? [] })),
    })),
    followUps: saved.followUps ?? [],
  };
};
