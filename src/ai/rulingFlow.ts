/**
 * Asking the gamemaster for a quarter's ruling (package GM2): one call, the validator's problems sent back once,
 * then the engine's clamp. Never a scripted substitute: if no usable reply arrives the call throws and the turn flow
 * pauses with Retry.
 */
import type { GameState } from '../core/types.js';
import { clampQuarterRuling, validateQuarterRuling, type Intent, type QuarterRuling, type Ruling } from '../core/adjudication/index.js';
import { gmRuleQuarter } from './gmClient.js';
import { requestWithRepair } from './agentRepair.js';
import { AgentInvalidReplyError, AgentUnavailableError, isAgentLlmDisabled } from './agentStatus.js';
import { AgentStepFailure } from './agentRetry.js';
import { buildRulingPrompt, isQuietQuarter } from './rulingPrompts.js';
import { quietQuartersUseOperational } from './rulingSettings.js';

export interface RulingResult {
  ruling: QuarterRuling;
  /** What the engine bounded after the repair round-trip, in words. Empty when the ruling was accepted as written. */
  clamped: string[];
  /** The ruling was sent back once before it was accepted or clamped. */
  repaired: boolean;
  tier: 'strategic' | 'operational';
}

const NOTHING = 'The gamemaster wrote no ruling for this faction, so only the quarter\'s ordinary business happened.';

/** Make sure every faction has a ruling, so the record and the Brief are complete. */
const withEveryFaction = (state: GameState, ruling: QuarterRuling, intents: Intent[]): QuarterRuling => {
  const have = new Set(ruling.rulings.map((r) => r.factionId));
  const missing: Ruling[] = Object.keys(state.factions).filter((id) => !have.has(id)).map((id) => ({
    factionId: id,
    intentSummary: (intents.find((i) => i.factionId === id)?.text ?? '').slice(0, 120),
    verdict: 'partly',
    narrative: NOTHING,
    effects: [],
    checks: [],
  }));
  return missing.length ? { ...ruling, rulings: [...ruling.rulings, ...missing] } : ruling;
};

/**
 * Ask for the ruling. Quiet quarters use the operational tier when the setting says so. The first reply is validated with
 * `validateQuarterRuling`; problems go back to the same session once; what is still out of bounds is clamped.
 * Returns null only under `?no_llm=1`. Throws `AgentStepFailure` when nothing usable came back.
 */
export const requestQuarterRuling = async (state: GameState, intents: Intent[]): Promise<RulingResult | null> => {
  if (isAgentLlmDisabled()) return null;
  const quiet = quietQuartersUseOperational() && isQuietQuarter(state);
  const prompt = buildRulingPrompt(state, intents);
  let last: unknown = null;
  let calls = 0;
  const accept = (ruling: QuarterRuling, clamped: string[]): RulingResult =>
    ({ ruling: withEveryFaction(state, ruling, intents), clamped, repaired: calls > 1, tier: quiet ? 'operational' : 'strategic' });
  try {
    const clean = await requestWithRepair<unknown, QuarterRuling>(
      async (repairPrompt) => {
        calls += 1;
        last = await gmRuleQuarter(repairPrompt ?? prompt, quiet);
        return last;
      },
      (raw) => {
        const problems = validateQuarterRuling(state, raw);
        // Each repair costs a second ruling call, so say why in the console when one happens.
        if (problems.length) console.info('[ruling] sent back for repair:', problems.join(' | '));
        return problems.length ? { ok: false, message: problems.join('\n') } : { ok: true, value: raw as QuarterRuling };
      },
    );
    if (clean) return accept(clean, []);
  } catch (error) {
    // The repair round-trip itself failed: the first reply is still all there is, so bound it and carry on.
    if (!(error instanceof AgentUnavailableError || error instanceof AgentInvalidReplyError) || !last) throw error;
  }
  if (!last || typeof last !== 'object' || !Array.isArray((last as QuarterRuling).rulings)) {
    throw new AgentStepFailure('The gamemaster did not deliver a usable ruling.');
  }
  try {
    const { ruling, clamped } = clampQuarterRuling(state, last as QuarterRuling);
    return accept(ruling, clamped);
  } catch {
    throw new AgentStepFailure('The gamemaster\'s ruling could not be read.');
  }
};

/** The words that go to the gamemaster for the player: the first message, then each later clarification or revision. */
export const composePlayerIntent = (messages: string[]): string => {
  const parts = messages.map((m) => m.trim()).filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? '';
  return [parts[0], ...parts.slice(1).map((m) => `The leader then added: ${m}`)].join('\n\n');
};
