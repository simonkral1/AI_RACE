/**
 * Browser client for the Faction Agent Server (server/agentServer.ts, /api/agents/*).
 *
 * Each AI faction is a persistent Claude agent. The server picks the model tier per endpoint
 * (see server/tiers.ts); the browser just names the endpoint. The agent server adds the faction
 * persona and the per-faction session memory.
 *
 * Failure handling:
 *  - The established functions (agentNegotiate, agentDecide, agentRespond, agentComms, agentProbe)
 *    keep returning null when the agent is unavailable or no_llm is set, so existing callers' fallbacks
 *    are unchanged. The failure is still recorded and visible through getAgentStatus().
 *  - The strategic functions (agentLaunchDecision, agentCrisisResponse) are typed and strict: they throw
 *    AgentUnavailableError / AgentInvalidReplyError and return null only under no_llm.
 */
import { AgentInvalidReplyError, AgentUnavailableError, isAgentLlmDisabled, postAgent, recordAgentFailure } from './agentStatus.js';
import { setGmGameId } from './gmClient.js';

export { AgentInvalidReplyError, AgentUnavailableError, getAgentStatus } from './agentStatus.js';
export type { AgentTier, AgentTierStatus } from './agentStatus.js';

let currentGameId = `game-${Math.random().toString(36).slice(2, 10)}`;

export const getAgentGameId = (): string => currentGameId;

export const newAgentGame = (): string => {
  const previous = currentGameId;
  currentGameId = `game-${Math.random().toString(36).slice(2, 10)}`;
  setGmGameId(currentGameId); // the analyst session belongs to the same game
  // Stop the previous game's warm processes, then start this game's analyst and reflex lanes. The faction agents
  // are warmed when the campaign starts (`warmAgents(gameId, aiFactionIds)`), once the player's faction is known.
  void resetFactionAgents(previous).then(() => warmAgents(currentGameId, []));
  return currentGameId;
};

type OutputBody = { output?: unknown; error?: unknown };
type ContentBody = { content?: unknown; error?: unknown };

/** Strict: throws on unavailable/invalid. Returns the raw `output`, or null if the server sent none. */
const callOutput = async (endpoint: string, body: Record<string, unknown>): Promise<unknown | null> => {
  const payload = await postAgent<OutputBody>(endpoint, { gameId: currentGameId, ...body }, 'agents');
  return payload.output ?? null;
};

/** Lenient: any failure becomes null (status is still recorded by postAgent). */
const callOutputOrNull = async (endpoint: string, body: Record<string, unknown>): Promise<unknown | null> => {
  if (isAgentLlmDisabled()) return null;
  try {
    return await callOutput(endpoint, body);
  } catch (error) {
    if (error instanceof AgentUnavailableError || error instanceof AgentInvalidReplyError) return null;
    throw error;
  }
};

const asObject = <T extends object>(value: unknown): T | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as T) : null;

export const resetFactionAgents = async (gameId: string): Promise<void> => {
  if (isAgentLlmDisabled()) return;
  try {
    await postAgent('agents/reset', { gameId }, 'agents', 5_000);
  } catch {
    // Reset is best effort.
  }
};

export type AgentServerCheck = { ok: true } | { ok: false; reason: string };

/**
 * Connection check before a campaign starts: GET /api/agents/health. Resolves ok under `?no_llm=1` (nothing to
 * reach). Never throws.
 */
export const checkAgentServer = async (timeoutMs = 6_000): Promise<AgentServerCheck> => {
  if (isAgentLlmDisabled()) return { ok: true };
  if (typeof fetch !== 'function') return { ok: false, reason: 'fetch is unavailable' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch('/api/agents/health', { signal: controller.signal });
    if (!response.ok) return { ok: false, reason: `the agent server answered HTTP ${response.status}` };
    const body = (await response.json().catch(() => null)) as { ok?: unknown } | null;
    if (body && body.ok === false) return { ok: false, reason: 'the agent server reported a problem' };
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: controller.signal.aborted ? 'the agent server did not answer in time' : ((error as Error).message || 'the agent server could not be reached') };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Ask the server to start the warm session processes for a game (faction agents, analyst, reflex lane) so the
 * first real call does not pay process start-up. Best effort and returns at once; `factionIds` limits which
 * faction personas are started (all five by default).
 */
export const warmAgents = async (gameId: string = currentGameId, factionIds?: string[]): Promise<void> => {
  if (isAgentLlmDisabled()) return;
  try {
    await postAgent('agents/warm', { gameId, ...(factionIds ? { factionIds } : {}) }, 'agents', 5_000);
  } catch {
    // Warming is an optimisation; a real call reports unavailability.
  }
};

export const agentNegotiate = async (
  factionId: string,
  prompt: string,
): Promise<{ to?: unknown; intent?: unknown; message?: unknown } | null> =>
  asObject(await callOutputOrNull('agents/negotiate', { factionId, prompt }));

export const agentDecide = async (
  factionId: string,
  prompt: string,
): Promise<{ actions?: unknown } | null> =>
  asObject(await callOutputOrNull('agents/decide', { factionId, prompt }));

export const agentRespond = async (
  factionId: string,
  prompt: string,
): Promise<{ accept?: unknown; reply?: unknown } | null> =>
  asObject(await callOutputOrNull('agents/respond', { factionId, prompt }));

/** In-character reply from a faction agent to a player message. */
export const agentComms = async (factionId: string, prompt: string): Promise<{ reply?: unknown } | null> =>
  asObject(await callOutputOrNull('agents/comms', { factionId, prompt }));

/**
 * Operational tier: a region's representative answers the player, or writes first (`kind` 'open'). Strict: throws
 * AgentUnavailableError / AgentInvalidReplyError; returns null only under ?no_llm=1. There is no scripted reply.
 */
export const agentRegion = async (kind: 'talk' | 'open', contactId: string, prompt: string): Promise<{ reply?: unknown } | null> => {
  if (isAgentLlmDisabled()) return null;
  const endpoint = kind === 'talk' ? 'agents/region-talk' : 'agents/region-open';
  const out = asObject<{ reply?: unknown }>(await callOutput(endpoint, { factionId: contactId, prompt }));
  if (!out) return invalid(endpoint, 'expected { reply }');
  return out;
};

export type IntentReply ={ intent?: unknown; posture?: unknown; research?: unknown; offers?: unknown };

/**
 * Operational tier: a faction's quarterly intent (package GM2). Throws AgentUnavailableError / AgentInvalidReplyError;
 * returns null only under ?no_llm=1.
 */
export const agentIntent = async (factionId: string, prompt: string): Promise<IntentReply | null> => {
  if (isAgentLlmDisabled()) return null;
  const out = asObject<IntentReply>(await callOutput('agents/intent', { factionId, prompt }));
  if (!out) return invalid('agents/intent', 'expected { intent, posture?, research?, offers? }');
  return out;
};

export type AgentProbeTask = 'dialogue' | 'event-choice' | 'faction-directive' | 'narrative-effects';

/**
 * Stateless reflex-tier call for small utility generations (dialogue lines, event picks,
 * one-line directives, narrative effects). Returns the text, or null when unavailable / no_llm.
 */
export const agentProbe = async (
  task: AgentProbeTask,
  prompt: string,
  timeoutMs?: number,
): Promise<string | null> => {
  if (isAgentLlmDisabled()) return null;
  try {
    const payload = await postAgent<ContentBody>(`agents/probe/${task}`, { gameId: currentGameId, prompt }, 'agents', timeoutMs);
    return typeof payload.content === 'string' && payload.content.trim() ? payload.content.trim() : null;
  } catch (error) {
    if (error instanceof AgentUnavailableError || error instanceof AgentInvalidReplyError) return null;
    throw error;
  }
};

export type LaunchDecision = { launch: boolean; reasoning: string };

export type CrisisResponse = { move: string; targetFactionId?: string; message: string };

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const invalid = (endpoint: string, reason: string): never => {
  recordAgentFailure('strategic', endpoint, 'invalid', reason);
  throw new AgentInvalidReplyError(endpoint, 'strategic', reason);
};

/**
 * Strategic tier: should this faction launch AGI now? Throws AgentUnavailableError when the agent
 * cannot be reached and AgentInvalidReplyError when it answers with the wrong shape.
 * Returns null only under ?no_llm=1.
 */
export const agentLaunchDecision = async (factionId: string, prompt: string): Promise<LaunchDecision | null> => {
  if (isAgentLlmDisabled()) return null;
  const out = asObject<Record<string, unknown>>(await callOutput('agents/launch-decision', { factionId, prompt }));
  if (!out || typeof out.launch !== 'boolean' || !isNonEmptyString(out.reasoning)) {
    return invalid('agents/launch-decision', 'expected { launch: boolean, reasoning: string }');
  }
  return { launch: out.launch, reasoning: out.reasoning.trim() };
};

/**
 * Strategic tier: a faction's response to a crisis (deployment window, breach, betrayal).
 * Throws like agentLaunchDecision; returns null only under ?no_llm=1.
 */
export const agentCrisisResponse = async (factionId: string, prompt: string): Promise<CrisisResponse | null> => {
  if (isAgentLlmDisabled()) return null;
  const out = asObject<Record<string, unknown>>(await callOutput('agents/crisis-response', { factionId, prompt }));
  if (!out || !isNonEmptyString(out.move) || !isNonEmptyString(out.message)) {
    return invalid('agents/crisis-response', 'expected { move: string, targetFactionId?: string, message: string }');
  }
  return {
    move: out.move.trim(),
    ...(isNonEmptyString(out.targetFactionId) ? { targetFactionId: out.targetFactionId.trim() } : {}),
    message: out.message.trim(),
  };
};
