/**
 * Browser client for the Gamemaster Agent (server/agentServer.ts, /api/gm/*).
 *
 * All GM LLM work runs inside the Claude Agent SDK session on the server; the server
 * picks the model tier per endpoint (server/tiers.ts). The GM maintains a persistent session per gameId with a capped rolling
 * history, giving it game continuity without unbounded context growth.
 *
 * Response shape from every /api/gm/* endpoint:
 *   { content: string | null }
 *
 * A null content means the server-side call timed out or failed. The caller
 * (gamemaster.ts) falls back to its existing deterministic template responses.
 *
 * The module respects ?no_llm=1 — it returns null immediately without a
 * network call, so the gamemaster's deterministic fallbacks kick in exactly
 * as before.
 */

import {
  AgentInvalidReplyError,
  AgentUnavailableError,
  isAgentLlmDisabled,
  postAgent,
  recordAgentFailure,
} from './agentStatus.js';

export { AgentInvalidReplyError, AgentUnavailableError, getAgentStatus } from './agentStatus.js';

let currentGameId = 'default';

export const setGmGameId = (gameId: string): void => {
  currentGameId = gameId;
};

export const getGmGameId = (): string => currentGameId;

type GmBody = { content?: unknown; output?: unknown; error?: unknown };

/**
 * Text GM call. Returns the trimmed content, or null when the agent is unavailable, the reply
 * is empty, or no_llm is set (callers keep their deterministic fallbacks). Failures are recorded
 * for getAgentStatus().
 */
const postGm = async (endpoint: string, prompt: string, timeoutMs?: number): Promise<string | null> => {
  if (isAgentLlmDisabled()) return null;
  try {
    const payload = await postAgent<GmBody>(`gm/${endpoint}`, { gameId: currentGameId, prompt }, 'gm', timeoutMs);
    return typeof payload.content === 'string' && payload.content.trim() ? payload.content.trim() : null;
  } catch (error) {
    if (error instanceof AgentUnavailableError || error instanceof AgentInvalidReplyError) return null;
    throw error;
  }
};

/**
 * Ask the GM to explain a game mechanic.
 * Prompt: plain text description of the mechanic topic.
 * Returns: player-facing text, or null for fallback.
 */
export const gmExplain = (prompt: string): Promise<string | null> =>
  postGm('explain', prompt);

/**
 * Ask the GM for strategic advice.
 * Prompt: JSON game state snapshot + advice request.
 * Returns: player-facing advice text, or null for fallback.
 */
export const gmAdvice = (prompt: string): Promise<string | null> =>
  postGm('advice', prompt);

/**
 * Ask the GM to narrate a resolved event.
 * Prompt: event + choice details.
 * Returns: player-facing narrative, or null for fallback.
 */
export const gmNarrateEvent = (prompt: string): Promise<string | null> =>
  postGm('narrate-event', prompt);

/**
 * Ask the GM to respond to a player directive (narrative + effects JSON).
 * Prompt: game state + directive.
 * Returns: raw JSON string from the GM, or null for fallback.
 */
export const gmRespondDirective = (prompt: string): Promise<string | null> =>
  postGm('respond-directive', prompt);

/**
 * Ask the GM to interpret a natural-language directive as game actions (JSON).
 * Prompt: game state + directive + allowed actions catalog.
 * Returns: raw JSON string from the GM, or null for fallback.
 */
export const gmInterpretDirective = (prompt: string): Promise<string | null> =>
  postGm('interpret-directive', prompt);

/**
 * Ask the GM for a game summary.
 * Prompt: compact game state snapshot.
 * Returns: player-facing summary, or null for fallback.
 */
export const gmSummary = (prompt: string): Promise<string | null> =>
  postGm('summary', prompt);

/**
 * Ask the GM a free-form question.
 * Prompt: game state + player question.
 * Returns: player-facing answer, or null for fallback.
 */
export const gmAsk = (prompt: string): Promise<string | null> =>
  postGm('ask', prompt);

/**
 * Ask the GM for an opening narration when the game starts.
 * Prompt: faction name, type, and year.
 * Returns: player-facing briefing, or null for fallback.
 */
export const gmOpening = (prompt: string): Promise<string | null> =>
  postGm('opening', prompt);

/**
 * Ask the GM for an end-of-turn narrative.
 * Prompt: turn context, player actions, dice roll.
 * Returns: player-facing summary, or null for fallback.
 */
export const gmTurnSummary = (prompt: string): Promise<string | null> =>
  postGm('turn-summary', prompt);

/**
 * Ask the GM to introduce an event before the player chooses.
 * Prompt: event title, description, faction, year/quarter.
 * Returns: player-facing intro brief, or null for fallback.
 */
export const gmIntroduceEvent = (prompt: string): Promise<string | null> =>
  postGm('introduce-event', prompt);

/**
 * Ask the GM for a single-action review brief.
 * Prompt: action context, actor, net deltas, turn log.
 * Returns: player-facing review, or null for fallback.
 */
export const gmActionReview = (prompt: string): Promise<string | null> =>
  postGm('action-review', prompt);

export type GmEffect = { target: string; stat: string; delta: number };
export type GmAdjudication = { ruling: string; effects: GmEffect[] };

/**
 * Strategic tier: rule on an open-ended player move.
 * Throws AgentUnavailableError / AgentInvalidReplyError; returns null only under ?no_llm=1.
 */
export const gmAdjudicate = async (prompt: string): Promise<GmAdjudication | null> => {
  if (isAgentLlmDisabled()) return null;
  const payload = await postAgent<GmBody>('gm/adjudicate', { gameId: currentGameId, prompt }, 'gm');
  const out = payload.output as { ruling?: unknown; effects?: unknown } | null | undefined;
  const effects = Array.isArray(out?.effects) ? out.effects : null;
  const valid = typeof out?.ruling === 'string' && out.ruling.trim() && effects
    && effects.every((e) => e && typeof e.target === 'string' && typeof e.stat === 'string' && typeof e.delta === 'number' && Number.isFinite(e.delta));
  if (!valid) {
    recordAgentFailure('strategic', 'gm/adjudicate', 'invalid', 'expected { ruling, effects[] }');
    throw new AgentInvalidReplyError('gm/adjudicate', 'strategic', 'expected { ruling, effects[] }');
  }
  return {
    ruling: (out!.ruling as string).trim(),
    effects: (effects as GmEffect[]).map((e) => ({ target: e.target, stat: e.stat, delta: e.delta })),
  };
};

/**
 * Strategic tier: end-of-campaign retrospective prose.
 * Throws like gmAdjudicate; returns null only under ?no_llm=1.
 */
export const gmRetrospective = async (prompt: string): Promise<string | null> => {
  if (isAgentLlmDisabled()) return null;
  const payload = await postAgent<GmBody>('gm/retrospective', { gameId: currentGameId, prompt }, 'gm');
  const content = typeof payload.content === 'string' ? payload.content.trim() : '';
  if (!content) {
    recordAgentFailure('strategic', 'gm/retrospective', 'invalid', 'empty retrospective');
    throw new AgentInvalidReplyError('gm/retrospective', 'strategic', 'empty retrospective');
  }
  return content;
};

/**
 * Strategic tier (operational on a quiet quarter when `quiet` is set): the gamemaster's ruling on a quarter (package GM2).
 * Returns the raw `output` for the caller to validate with `validateQuarterRuling`. Throws AgentUnavailableError /
 * AgentInvalidReplyError; returns null only under ?no_llm=1.
 */
export const gmRuleQuarter = async (prompt: string, quiet = false): Promise<unknown | null> => {
  if (isAgentLlmDisabled()) return null;
  const endpoint = quiet ? 'gm/rule-quarter-quiet' : 'gm/rule-quarter';
  const payload = await postAgent<GmBody>(endpoint, { gameId: currentGameId, prompt }, 'gm');
  if (!payload.output || typeof payload.output !== 'object') {
    const tier = quiet ? 'operational' : 'strategic';
    recordAgentFailure(tier, endpoint, 'invalid', 'expected a quarter ruling');
    throw new AgentInvalidReplyError(endpoint, tier, 'expected a quarter ruling');
  }
  return payload.output;
};

/**
 * Operational tier: the chief of staff's reply to the player's orders. Raw `output`; throws like gmRuleQuarter.
 * Returns null only under ?no_llm=1.
 */
export const gmChiefOfStaff = async (prompt: string): Promise<unknown | null> => {
  if (isAgentLlmDisabled()) return null;
  const payload = await postAgent<GmBody>('gm/chief-of-staff', { gameId: currentGameId, prompt }, 'gm');
  if (!payload.output || typeof payload.output !== 'object') {
    recordAgentFailure('operational', 'gm/chief-of-staff', 'invalid', 'expected a plan and an expectation');
    throw new AgentInvalidReplyError('gm/chief-of-staff', 'operational', 'expected a plan and an expectation');
  }
  return payload.output;
};
