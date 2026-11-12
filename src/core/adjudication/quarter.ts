/**
 * A quarter resolved by ruling. `resolveQuarterByRuling` runs the ordinary quarter sequence (`resolveTurn`: income,
 * agreements, research and runs, safety pressure, regions, launches, victory checks) with no scripted or agent action
 * choices, and applies the gamemaster's ruling at the point where player and AI actions are applied today.
 * `runQuarterHook` is the one hook `resolveTurn` calls at that point; it also ticks situations once a quarter, ruled
 * or not.
 */
import { BALANCE } from '../constants.js';
import { resolveTurn } from '../engine.js';
import type { ActionChoice, GameState } from '../types.js';
import type { DiplomacyOptions } from '../campaign.js';
import { applyEffectList, applyQuarterRuling, writeLog, type EffectSink } from './apply.js';
import { ensureRulingLog } from './log.js';
import { audienceOf, closeSituation, getOpenSituations, pruneSituations } from './situations.js';
import type { Intent, QuarterRecord, QuarterRuling } from './types.js';
import { newBudget, newContext, validateQuarterRuling } from './validate.js';

interface Pending { ruling: QuarterRuling; intents: Intent[] }
let pending: Pending | null = null;

/**
 * Apply every open situation's per-quarter effects once, then close those whose end turn has come.
 * A situation opened this quarter waits until the next. Effects share one half-sized allowance for the quarter.
 */
export function tickSituations(state: GameState, record?: QuarterRecord): void {
  const open = getOpenSituations(state).filter((s) => s.openedTurn < state.turn);
  const budget = newBudget();
  const ctx = newContext(state, state.turn);
  for (const s of open) {
    const sink: EffectSink = { applied: [], clamped: [] };
    applyEffectList(state, s.perQuarter, budget, ctx, sink, BALANCE.adjudication.limits.situationScale);
    if (record && (sink.applied.length || sink.clamped.length)) {
      record.situationNotes.push(`${s.title}: ${sink.applied.map((a) => a.text).join('; ') || 'no change'}${sink.clamped.length ? ` (${sink.clamped.length} bounded)` : ''}`);
    }
    if (s.endsTurn !== undefined && state.turn >= s.endsTurn) {
      closeSituation(state, s.id, 'It has run its course.');
      writeLog(state, `Situation closed: ${s.title}. It has run its course.`, audienceOf(s));
      record?.situationNotes.push(`${s.title}: closed`);
    }
  }
  pruneSituations(state);
}

/** Called by `resolveTurn` after the action phase. Applies a pending ruling, if there is one, then ticks situations. */
export function runQuarterHook(state: GameState, rng: () => number): void {
  const p = pending;
  pending = null;
  let record: QuarterRecord | undefined;
  if (p) record = applyQuarterRuling(state, p.ruling, rng, { intents: p.intents });
  else {
    const last = state.rulings?.quarters.at(-1);
    if (last?.turn === state.turn) record = last;
  }
  if (state.campaign?.situations?.length) tickSituations(state, record);
}

export interface ResolveByRulingOptions {
  /** The faction a person plays; its offers wait for the person instead of being answered by the scripted rule. */
  playerFactionId?: string;
  /** What each faction said it would do this quarter, kept in the record. */
  intents?: Intent[];
  /** Throw on any validation problem instead of bounding the ruling and carrying on. */
  strict?: boolean;
  /**
   * Launch moves only (announce or launch through `deploy_agi`): the race itself is physics the gamemaster cannot rule on,
   * so a faction's own launch decision enters the quarter here rather than through its intent.
   */
  choices?: Record<string, ActionChoice[]>;
  /** Agents answered every offer before the quarter resolved: keep the scripted diplomacy off. */
  diplomacy?: DiplomacyOptions;
}

/**
 * Resolve one quarter by ruling. The ruling is bounded as it is applied (see `applyQuarterRuling`); pass `strict` to
 * refuse a ruling that has problems. Returns the quarter's ruling record, or null when the game was already over.
 * `resolveTurn` with action choices is unchanged and remains the path for the simulator.
 */
export function resolveQuarterByRuling(state: GameState, ruling: QuarterRuling, rng: () => number, options: ResolveByRulingOptions = {}): QuarterRecord | null {
  if (state.gameOver) return null;
  if (options.strict) {
    const problems = validateQuarterRuling(state, ruling);
    if (problems.length) throw new Error(`Ruling rejected:\n- ${problems.join('\n- ')}`);
  }
  pending = { ruling, intents: options.intents ?? [] };
  try {
    resolveTurn(state, options.choices ?? {}, rng, options.playerFactionId, options.diplomacy);
  } finally {
    pending = null;
  }
  const last = ensureRulingLog(state).quarters.at(-1);
  return last?.turn === state.turn ? last : null;
}
