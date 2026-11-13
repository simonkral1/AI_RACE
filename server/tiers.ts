/**
 * Model tiers for the agent server (Plans/OVERHAUL_V2.md section 4).
 *
 * Every endpoint maps to one tier. A tier is a model + reasoning effort + timeout, overridable by
 * `AGENT_TIER_<NAME>_MODEL`, `AGENT_TIER_<NAME>_EFFORT` and `AGENT_TIER_<NAME>_TIMEOUT_MS`.
 * The older knobs keep working as fallbacks for the operational tier:
 *   faction endpoints: AGENT_SERVER_MODEL / AGENT_SERVER_EFFORT / AGENT_SERVER_TIMEOUT_MS
 *   gm endpoints:      GM_MODEL / GM_EFFORT / GM_TIMEOUT_MS
 */

export type TierName = 'reflex' | 'operational' | 'strategic';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type EndpointFamily = 'agents' | 'gm';
type Env = Record<string, string | undefined>;

export const TIER_NAMES: readonly TierName[] = ['reflex', 'operational', 'strategic'];

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export const TIER_DEFAULTS: Record<TierName, { model: string; effort: Effort }> = {
  reflex: { model: 'claude-haiku-5-5', effort: 'low' },
  operational: { model: 'claude-sonnet-5-5', effort: 'low' },
  strategic: { model: 'claude-opus-5-5', effort: 'medium' },
};

/** Per-tier timeouts. Operational differs by family: GM calls are short, faction agents think longer. */
export const TIER_TIMEOUT_MS: Record<TierName, { agents: number; gm: number }> = {
  // Per-turn limits on a warm session (process start-up is not counted: a fresh process gets AGENT_STARTUP_GRACE_MS
  // on top, see server/warmSessions.ts). Reflex turns take 2-3s unloaded and under 10s on a busy machine.
  reflex: { agents: 30_000, gm: 30_000 },
  operational: { agents: 90_000, gm: 45_000 },
  strategic: { agents: 120_000, gm: 120_000 },
};

/** Endpoint path -> tier. Anything not listed here is not served. */
export const ENDPOINT_TIERS: Record<string, TierName> = {
  // reflex
  '/api/gm/interpret-directive': 'reflex',
  '/api/gm/action-review': 'reflex',
  '/api/gm/narrate-event': 'reflex',
  '/api/gm/introduce-event': 'reflex',
  '/api/agents/probe/dialogue': 'reflex',
  '/api/agents/probe/event-choice': 'reflex',
  '/api/agents/probe/faction-directive': 'reflex',
  '/api/agents/probe/narrative-effects': 'reflex',
  // operational
  '/api/agents/decide': 'operational',
  '/api/agents/negotiate': 'operational',
  '/api/agents/respond': 'operational',
  '/api/agents/comms': 'operational',
  '/api/agents/region-talk': 'operational',
  '/api/agents/region-open': 'operational',
  '/api/agents/intent': 'operational',
  '/api/gm/chief-of-staff': 'operational',
  /** A quiet quarter (no open launch window, no crisis-stage lab, no situation due) when the setting asks for the cheaper tier. */
  '/api/gm/rule-quarter-quiet': 'operational',
  '/api/gm/advice': 'operational',
  '/api/gm/ask': 'operational',
  '/api/gm/explain': 'operational',
  '/api/gm/turn-summary': 'operational',
  '/api/gm/opening': 'operational',
  '/api/gm/summary': 'operational',
  '/api/gm/respond-directive': 'operational',
  // strategic
  '/api/agents/launch-decision': 'strategic',
  '/api/agents/crisis-response': 'strategic',
  '/api/gm/adjudicate': 'strategic',
  '/api/gm/rule-quarter': 'strategic',
  '/api/gm/retrospective': 'strategic',
};

/**
 * Queue priority (lower runs first): 0 = the player is waiting on it, 1 = the quarter is waiting on it,
 * 2 = background narration and probes. Waiting items age so nothing starves (AGENT_QUEUE_AGING_MS).
 */
export const ENDPOINT_PRIORITY: Record<string, number> = {
  '/api/gm/interpret-directive': 0,
  '/api/gm/respond-directive': 0,
  '/api/gm/ask': 0,
  '/api/gm/advice': 0,
  '/api/gm/explain': 0,
  '/api/agents/comms': 0,
  '/api/agents/region-talk': 0,
  '/api/gm/chief-of-staff': 0,
  '/api/agents/decide': 1,
  '/api/agents/intent': 1,
  '/api/gm/rule-quarter': 1,
  '/api/gm/rule-quarter-quiet': 1,
  '/api/agents/negotiate': 1,
  '/api/agents/respond': 1,
  '/api/agents/launch-decision': 1,
  '/api/agents/crisis-response': 1,
  '/api/gm/adjudicate': 1,
  '/api/gm/opening': 1,
};

export const priorityForEndpoint = (path: string): number => ENDPOINT_PRIORITY[path] ?? 2;

export type ResolvedTier = { name: TierName; model: string; effort: Effort; timeoutMs: number };

const pick = (...values: Array<string | undefined>): string | undefined =>
  values.map((v) => v?.trim()).find((v) => v);

const asEffort = (value: string | undefined, fallback: Effort): Effort =>
  value && (EFFORTS as readonly string[]).includes(value) ? (value as Effort) : fallback;

const asMs = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return value && Number.isFinite(n) && n > 0 ? n : fallback;
};

export const resolveTier = (name: TierName, family: EndpointFamily, env: Env = process.env): ResolvedTier => {
  const upper = name.toUpperCase();
  const legacy = name === 'operational'
    ? family === 'gm'
      ? { model: pick(env.GM_MODEL, env.AGENT_SERVER_MODEL), effort: pick(env.GM_EFFORT, env.AGENT_SERVER_EFFORT), timeout: pick(env.GM_TIMEOUT_MS) }
      : { model: env.AGENT_SERVER_MODEL, effort: env.AGENT_SERVER_EFFORT, timeout: env.AGENT_SERVER_TIMEOUT_MS }
    : { model: undefined, effort: undefined, timeout: undefined };
  const defaults = TIER_DEFAULTS[name];
  return {
    name,
    model: pick(env[`AGENT_TIER_${upper}_MODEL`], legacy.model) ?? defaults.model,
    effort: asEffort(pick(env[`AGENT_TIER_${upper}_EFFORT`], legacy.effort), defaults.effort),
    timeoutMs: asMs(pick(env[`AGENT_TIER_${upper}_TIMEOUT_MS`], legacy.timeout), TIER_TIMEOUT_MS[name][family]),
  };
};

export const tierForEndpoint = (path: string): TierName | null => ENDPOINT_TIERS[path] ?? null;

/** The table reported by /api/agents/health. */
export const describeTiers = (env: Env = process.env) =>
  Object.fromEntries(
    TIER_NAMES.map((name) => {
      const agents = resolveTier(name, 'agents', env);
      const gm = resolveTier(name, 'gm', env);
      return [name, {
        model: agents.model,
        effort: agents.effort,
        timeoutMs: { agents: agents.timeoutMs, gm: gm.timeoutMs },
        gmModel: gm.model,
        gmEffort: gm.effort,
        endpoints: Object.entries(ENDPOINT_TIERS).filter(([, t]) => t === name).map(([p]) => p),
      }];
    }),
  );
