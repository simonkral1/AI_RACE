/**
 * Shared bookkeeping for the browser agent clients (agentClient.ts, gmClient.ts).
 *
 * Distinguishes two failure kinds:
 *  - unavailable: the agent could not be reached or did not answer in time (network, HTTP error, timeout,
 *    or the server reporting timeout/agent_error). Thrown as AgentUnavailableError by the strict calls.
 *  - invalid: the agent answered, but the reply was not usable (server schema check, or a caller's validator).
 *
 * `getAgentStatus()` reports the last success and last failure per tier so the UI can show
 * "agents unavailable, retrying" later without every caller tracking it.
 */

export type AgentTier = 'reflex' | 'operational' | 'strategic';

export type AgentFailureKind = 'unavailable' | 'invalid';

export type AgentTierStatus = {
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastFailureKind: AgentFailureKind | null;
  lastFailureReason: string | null;
  lastEndpoint: string | null;
};

export class AgentUnavailableError extends Error {
  readonly tier: AgentTier;
  readonly endpoint: string;
  constructor(endpoint: string, tier: AgentTier, reason: string) {
    super(`Agent unavailable (${endpoint}): ${reason}`);
    this.name = 'AgentUnavailableError';
    this.endpoint = endpoint;
    this.tier = tier;
  }
}

export class AgentInvalidReplyError extends Error {
  readonly tier: AgentTier;
  readonly endpoint: string;
  constructor(endpoint: string, tier: AgentTier, reason: string) {
    super(`Agent reply invalid (${endpoint}): ${reason}`);
    this.name = 'AgentInvalidReplyError';
    this.endpoint = endpoint;
    this.tier = tier;
  }
}

/** Mirror of server/tiers.ts ENDPOINT_TIERS, keyed by the path suffix after /api/. */
export const ENDPOINT_TIER: Record<string, AgentTier> = {
  'gm/interpret-directive': 'reflex',
  'gm/action-review': 'reflex',
  'gm/narrate-event': 'reflex',
  'gm/introduce-event': 'reflex',
  'agents/probe/dialogue': 'reflex',
  'agents/probe/event-choice': 'reflex',
  'agents/probe/faction-directive': 'reflex',
  'agents/probe/narrative-effects': 'reflex',
  'agents/decide': 'operational',
  'agents/negotiate': 'operational',
  'agents/respond': 'operational',
  'agents/comms': 'operational',
  'agents/region-talk': 'operational',
  'agents/region-open': 'operational',
  'agents/intent': 'operational',
  'gm/chief-of-staff': 'operational',
  'gm/rule-quarter-quiet': 'operational',
  'gm/advice': 'operational',
  'gm/ask': 'operational',
  'gm/explain': 'operational',
  'gm/turn-summary': 'operational',
  'gm/opening': 'operational',
  'gm/summary': 'operational',
  'gm/respond-directive': 'operational',
  'agents/launch-decision': 'strategic',
  'agents/crisis-response': 'strategic',
  'gm/adjudicate': 'strategic',
  'gm/rule-quarter': 'strategic',
  'gm/retrospective': 'strategic',
};

/** Client timeouts sit just above the server's per-tier timeouts (server/tiers.ts). */
export const CLIENT_TIMEOUT_MS: Record<AgentTier, { agents: number; gm: number }> = {
  reflex: { agents: 48_000, gm: 48_000 },
  operational: { agents: 95_000, gm: 47_000 },
  strategic: { agents: 125_000, gm: 125_000 },
};

export const tierForEndpoint = (endpoint: string): AgentTier => ENDPOINT_TIER[endpoint] ?? 'operational';

const emptyStatus = (): AgentTierStatus => ({
  lastSuccessAt: null,
  lastFailureAt: null,
  lastFailureKind: null,
  lastFailureReason: null,
  lastEndpoint: null,
});

const status: Record<AgentTier, AgentTierStatus> = {
  reflex: emptyStatus(),
  operational: emptyStatus(),
  strategic: emptyStatus(),
};

export const recordAgentSuccess = (tier: AgentTier, endpoint: string): void => {
  status[tier].lastSuccessAt = Date.now();
  status[tier].lastEndpoint = endpoint;
};

export const recordAgentFailure = (
  tier: AgentTier,
  endpoint: string,
  kind: AgentFailureKind,
  reason: string,
): void => {
  const s = status[tier];
  s.lastFailureAt = Date.now();
  s.lastFailureKind = kind;
  s.lastFailureReason = reason;
  s.lastEndpoint = endpoint;
};

/** Snapshot (a copy) of the last success/failure per tier. */
export const getAgentStatus = (): Record<AgentTier, AgentTierStatus> => ({
  reflex: { ...status.reflex },
  operational: { ...status.operational },
  strategic: { ...status.strategic },
});

export const resetAgentStatus = (): void => {
  for (const tier of Object.keys(status) as AgentTier[]) status[tier] = emptyStatus();
};

export const isAgentLlmDisabled = (): boolean => {
  if (typeof window === 'undefined' || typeof window.document === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('no_llm') === '1';
  } catch {
    return false;
  }
};

type FailureBody = { error?: unknown };

/**
 * POST JSON to an agent-server endpoint and return the parsed body.
 * Throws AgentUnavailableError on network failure, HTTP error or timeout,
 * and when the server reports 'timeout' / 'agent_error'. A server-reported
 * 'invalid_reply' throws AgentInvalidReplyError.
 */
export const postAgent = async <T extends FailureBody>(
  endpoint: string,
  body: unknown,
  family: 'agents' | 'gm',
  timeoutMs?: number,
): Promise<T> => {
  const tier = tierForEndpoint(endpoint);
  if (typeof fetch !== 'function') {
    recordAgentFailure(tier, endpoint, 'unavailable', 'fetch unavailable');
    throw new AgentUnavailableError(endpoint, tier, 'fetch unavailable');
  }
  const controller = new AbortController();
  const limit = timeoutMs ?? CLIENT_TIMEOUT_MS[tier][family];
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, limit);
  let payload: T;
  try {
    const response = await fetch(`/api/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    payload = (await response.json()) as T;
  } catch (error) {
    const reason = timedOut ? `timed out after ${limit}ms` : (error as Error).message || 'network error';
    recordAgentFailure(tier, endpoint, 'unavailable', reason);
    throw new AgentUnavailableError(endpoint, tier, reason);
  } finally {
    clearTimeout(timer);
  }

  const serverError = typeof payload?.error === 'string' ? payload.error : null;
  if (serverError === 'invalid_reply') {
    recordAgentFailure(tier, endpoint, 'invalid', 'server rejected the reply against its schema');
    throw new AgentInvalidReplyError(endpoint, tier, 'server rejected the reply against its schema');
  }
  if (serverError === 'timeout' || serverError === 'agent_error') {
    recordAgentFailure(tier, endpoint, 'unavailable', serverError);
    throw new AgentUnavailableError(endpoint, tier, serverError);
  }
  recordAgentSuccess(tier, endpoint);
  return payload;
};
