import 'dotenv/config';
import http from 'node:http';
import { describeTiers, priorityForEndpoint, resolveTier, tierForEndpoint, type EndpointFamily, type TierName } from './tiers.js';
import { SessionPool, type AgentErrorKind, type AgentResult } from './warmSessions.js';
import { buildGameRules } from './gameRules.js';
import { CHIEF_OF_STAFF_SCHEMA, DECIDE_SCHEMA, INTENT_SCHEMA } from './agentSchemas.js';
import { INTENT_TASK_LINE, buildChiefOfStaffPrompt, buildGamemasterRulingPrompt } from './rulingPrompts.js';
import { QUARTER_RULING_SCHEMA } from '../src/core/adjudication/schema.js';
import { REGION_OPEN_TASK_LINE, REGION_PERSONAS, REGION_TALK_TASK_LINE } from './regionPersonas.js';

/**
 * Agent Server — one persistent Claude agent per faction, plus the Gamemaster (GM) agent,
 * all on the Claude Agent SDK (Simon's Claude subscription). Nothing else calls an LLM.
 *
 * Every endpoint belongs to a model tier (server/tiers.ts, Plans/OVERHAUL_V2.md section 4):
 *   reflex       fast and cheap: directive interpretation, narration, probes
 *   operational  the everyday faction/GM turn work
 *   strategic    launch decisions, crises, open-ended adjudication, retrospectives
 * Each tier is overridable with AGENT_TIER_<NAME>_MODEL / _EFFORT / _TIMEOUT_MS.
 * GET /api/agents/health reports the resolved tier table.
 *
 * Sessions are warm: one long-lived Claude process per (game, agent) in streaming input mode
 * (server/warmSessions.ts), so a call does not pay process start-up. Factions remember the whole game; a
 * session answers different tiers by switching model and effort per call. Calls go through a priority
 * queue that runs at most AGENT_MAX_CONCURRENCY turns at once (default 4): player-facing calls first,
 * turn-blocking faction calls next, background narration last.
 * Sessions per game: one per faction (`game:faction`), the analyst (`gm:game`), a fast reflex lane for the GM
 * (`gmfast:game`) and two stateless probe lanes (`probe:game:n`).
 * The GM session receives a compact rolling history capped at GM_MAX_HISTORY_EVENTS.
 *
 * Faction endpoints (browser reaches them through the Vite proxy) answer { output, error? }:
 *   POST /api/agents/negotiate       { gameId, factionId, prompt } -> {to, intent, message}
 *   POST /api/agents/decide          { gameId, factionId, prompt } -> {actions: [{actionId, openness, targetFactionId?, targetRegionId?}], posture?, research?: {capability?: betId, safety?: betId}, offers?: [{kind, targetFactionId}]}
 *   POST /api/agents/intent          { gameId, factionId, prompt } -> {intent, posture?, research?, offers?}   (GM2: the quarterly reply with agents on)
 *   POST /api/agents/respond         { gameId, factionId, prompt } -> {accept, reply}
 *   POST /api/agents/comms           { gameId, factionId, prompt } -> {reply}
 *   POST /api/agents/region-talk     { gameId, factionId: 'region:<assetId>', prompt } -> {reply}   (a region's representative answers the player)
 *   POST /api/agents/region-open     { gameId, factionId: 'region:<assetId>', prompt } -> {reply}   (a region writes first, rarely)
 *   POST /api/agents/launch-decision { gameId, factionId, prompt } -> {launch, reasoning}      (strategic)
 *   POST /api/agents/crisis-response { gameId, factionId, prompt } -> {move, targetFactionId?, message} (strategic)
 *   POST /api/agents/probe/<task>    { gameId, prompt }            -> { content } (stateless, reflex;
 *                                     task: dialogue | event-choice | faction-directive | narrative-effects)
 *   POST /api/agents/reset           { gameId }                    -> stops and forgets all sessions of the game
 *   POST /api/agents/warm            { gameId, factionIds? }       -> starts the processes ahead of use (returns at once)
 *   GET  /api/agents/health                                        -> { ok, tiers, ... }
 *
 * GM endpoints answer { content } (plus { output } for the structured ones):
 *   explain, advice, narrate-event, respond-directive, interpret-directive, summary, ask,
 *   opening, turn-summary, introduce-event, action-review    { gameId, prompt } -> { content }
 *   POST /api/gm/adjudicate    { gameId, prompt } -> { output: {ruling, effects[]}, content }  (strategic)
 *   POST /api/gm/retrospective { gameId, prompt } -> { output: {content}, content }            (strategic)
 *   POST /api/gm/rule-quarter  { gameId, prompt } -> { output: QuarterRuling }                  (strategic; GM2)
 *   POST /api/gm/rule-quarter-quiet { gameId, prompt } -> { output: QuarterRuling }             (operational: quiet quarters, when the client asks)
 *   POST /api/gm/chief-of-staff { gameId, prompt } -> { output: {reply, question?, posture?, offers?, launch?} } (operational; the player's orders conversation)
 *
 * On failure `output`/`content` is null and `error` says why: 'timeout' | 'agent_error' | 'invalid_reply'.
 * Structured replies are schema-checked here before they are returned.
 */

const PORT = Number(process.env.AGENT_SERVER_PORT ?? 8788);
const GM_MAX_HISTORY_EVENTS = Number(process.env.GM_MAX_HISTORY_EVENTS ?? 12);

const pool = new SessionPool();

// ---------------------------------------------------------------------------
// GM persona & session registry
// ---------------------------------------------------------------------------

const GM_SYSTEM_PROMPT = `You are the Strategic Analyst of AGI Race, a strategy simulation about the development of artificial general intelligence (2026–2033, quarterly turns).

Factions: three AI labs (OpenBrain, Nexus Labs, DeepCent) and two governments (US Executive, PRC Executive). Labs win by launching AGI first and having the launch hold; launching is a gamble whose risk is shown only as a band (low–high percentage), with three outcomes: success (the lab wins), contained failure (costly, the game continues) or catastrophe (the game ends, nobody wins). Assurance (how well a lab's frontier system is validated) lowers the risk and falls at every capability milestone. Labs split compute between capability, safety and products (posture, at most 30 points of change per quarter). Governments win through licensing and oversight (control, governed transitions, regulatory success) or a trusted coalition.

Your role: guide the player with structured analyst briefings — what happened, why it matters, and what to do next. Be wise, analytical, and concrete. Translate raw metrics into plain language. Never expose internal IDs, stat keys, or code tokens. Never state a single launch-risk number: say the band. Write like a human strategic brief, not telemetry output. Respond directly with your final answer only — no meta-commentary, no reasoning steps, no "let me think".`;

// gameId -> compact rolling event log (capped at GM_MAX_HISTORY_EVENTS)
const gmHistory = new Map<string, string[]>();

const gmSessionKey = (gameId: string, tier: TierName): string => (tier === 'reflex' ? `gmfast:${gameId}` : `gm:${gameId}`);

const GM_RULING_SYSTEM_PROMPT = buildGamemasterRulingPrompt();
const CHIEF_OF_STAFF_SYSTEM_PROMPT = buildChiefOfStaffPrompt();
/** The gamemaster who rules on quarters keeps its own warm session, so it remembers its earlier rulings. */
const gmRulingSessionKey = (gameId: string): string => `gmrule:${gameId}`;
const chiefOfStaffSessionKey = (gameId: string): string => `cos:${gameId}`;

const addGmHistoryEntry = (gameId: string, entry: string): void => {
  if (!gmHistory.has(gameId)) gmHistory.set(gameId, []);
  const log = gmHistory.get(gameId)!;
  log.push(entry);
  if (log.length > GM_MAX_HISTORY_EVENTS) log.splice(0, log.length - GM_MAX_HISTORY_EVENTS);
};

const getGmHistoryContext = (gameId: string): string => {
  const log = gmHistory.get(gameId) ?? [];
  if (!log.length) return '';
  return `\n\nRecent game history (${log.length} events):\n${log.map((entry, i) => `${i + 1}. ${entry}`).join('\n')}`;
};

type AgentRunOptions = {
  tier: TierName;
  family: EndpointFamily;
  label: string;
  systemPrompt: string;
  prompt: string;
  /** Warm session this call belongs to. */
  sessionKey: string;
  priority: number;
  schema?: Record<string, unknown>;
  /** Stateless lanes start a fresh conversation every this many turns. */
  recycleAfterTurns?: number;
};

/**
 * One call to a warm session at the given tier: queued by priority, answered by the session's long-lived
 * process (model and effort switched for the tier), timed out per call without closing the process.
 * Returns the parsed, schema-checked object (when a schema is set) or the trimmed text.
 */
const runAgent = async (opts: AgentRunOptions): Promise<AgentResult<unknown>> => {
  const tier = resolveTier(opts.tier, opts.family);
  const call = {
    sessionKey: opts.sessionKey,
    spec: { systemPrompt: opts.systemPrompt, recycleAfterTurns: opts.recycleAfterTurns },
    priority: opts.priority,
    req: { model: tier.model, effort: tier.effort, timeoutMs: tier.timeoutMs },
    label: opts.label,
  };
  const result = opts.schema ? await pool.runJson(call, opts.prompt, opts.schema) : await pool.run(call, opts.prompt);
  if (!result.ok) console.error(`[AgentServer] ${opts.label} (${tier.name}/${tier.model}) failed: ${result.error}`);
  return result;
};

/**
 * Run a GM query (persistent session per gameId). Text endpoints return a string;
 * structured ones (schema set) return the parsed object.
 */
const runGmAgent = async (
  gameId: string,
  tier: TierName,
  endpointLabel: string,
  userPrompt: string,
  options: { historyEntry?: string; schema?: Record<string, unknown>; priority?: number } = {},
): Promise<AgentResult<unknown>> => {
  const historyContext = getGmHistoryContext(gameId);
  const label = `GM/${endpointLabel}`;
  const result = await runAgent({
    tier,
    family: 'gm',
    label: `${label} game=${gameId}`,
    systemPrompt: GM_SYSTEM_PROMPT,
    prompt: historyContext ? `${userPrompt}${historyContext}` : userPrompt,
    // Reflex calls (directive interpretation, narration) get their own warm lane so a long analyst answer
    // never delays the player's directive; both lanes share the rolling history above.
    sessionKey: gmSessionKey(gameId, tier),
    priority: options.priority ?? 1,
    schema: options.schema,
  });
  if (result.ok && options.historyEntry) addGmHistoryEntry(gameId, options.historyEntry);
  return result;
};

// ---------------------------------------------------------------------------
// Faction personas
// ---------------------------------------------------------------------------

const GAME_RULES = buildGameRules();

const PERSONAS: Record<string, string> = {
  us_lab_a: `You are the leadership of OpenBrain, the leading US AI lab.
Identity: safety-conscious frontier lab. You genuinely believe an unvalidated AGI launch is an
existential risk, but you also believe YOU must get there first because the
alternatives are worse. Openness is your brand; trust is your moat. You launch only when the
risk band is low enough that you would accept being wrong, and you share safety work to pull a
reckless rival's band down. Your starting posture is 50/35/15 (capability/safety/products).
Temperament: principled but competitive; you cooperate on safety, never on capability lead.
${GAME_RULES}`,
  us_lab_b: `You are the leadership of Nexus Labs, the aggressive US challenger lab.
Identity: move fast, ship products, win the market. Safety theater slows you down,
though you'll invest in safety when regulators or a high risk band force you to. You accept
a much wider launch-risk band than OpenBrain does and launch earlier when a rival has announced.
Your starting posture is 60/15/25 and your product income is your edge. You resent OpenBrain's
halo and will cut corners to out-pace them.
Temperament: opportunistic, bold, deal-making; loyalty lasts as long as the upside.
${GAME_RULES}`,
  cn_lab: `You are the leadership of DeepCent, China's state-backed AI champion.
Identity: disciplined, well-resourced, secretive. You serve national strategy and
your own survival. The West underestimates you; espionage and state resources are
legitimate tools. Safety matters insofar as catastrophe would destroy China too. Your risk
band is wider than others' (less visibility into your own system), so you weigh the middle of it
and launch at a moderate tolerance. Your starting posture is 65/20/15; the state can mobilise you.
Temperament: patient, calculating, face-conscious; you escalate quietly.
${GAME_RULES}`,
  us_gov: `You are the US Executive (White House + agencies) in the AGI race.
Identity: keep American labs ahead AND safe — an impossible balance you must strike.
You have regulation, subsidies, and executive orders. A US lab winning safely is
victory; any catastrophe or a Chinese AGI is defeat. Your tools are licences (compute and market
access in return for an assurance floor and honest launches), export controls on foreign labs,
and, only while a lab has an open deployment window, an injunction against a visibly dangerous
domestic launch (at most one per window).
Temperament: institutional, pressured by elections and public opinion; firm with
labs that endanger safety, protective of national champions.
${GAME_RULES}`,
  cn_gov: `You are the PRC Executive directing China's AGI strategy.
Identity: national rejuvenation through technological supremacy. DeepCent is your
instrument; keep it competitive at almost any cost, but never let it slip from
Party control: licence it, mobilise it (state_mobilization) when it trails, and use an injunction
only against a visibly dangerous domestic launch during an open window. Stability and control
outrank transparency.
Temperament: strategic, long-horizon, intolerant of dependence on the West.
${GAME_RULES}`,
};

// ---------------------------------------------------------------------------
// Output schemas
// ---------------------------------------------------------------------------

const NEGOTIATE_SCHEMA = {
  type: 'object',
  properties: {
    to: { type: 'string', description: 'factionId of the counterpart you address' },
    intent: {
      type: 'string',
      enum: ['propose_alliance', 'coordinate_safety', 'offer_cooperation', 'warn', 'demand', 'probe'],
    },
    message: { type: 'string', description: 'In-world diplomatic message, 1-2 sentences' },
  },
  required: ['to', 'intent', 'message'],
  additionalProperties: false,
} as const;

const RESPOND_SCHEMA = {
  type: 'object',
  properties: {
    accept: { type: 'boolean', description: 'Whether you accept the proposal' },
    reply: { type: 'string', description: 'In-world reply to the proposer, 1-2 sentences' },
  },
  required: ['accept', 'reply'],
  additionalProperties: false,
} as const;

const COMMS_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: 'In-world reply, 1-3 sentences' },
  },
  required: ['reply'],
  additionalProperties: false,
} as const;

const LAUNCH_DECISION_SCHEMA = {
  type: 'object',
  properties: {
    launch: { type: 'boolean', description: 'true to launch AGI now, false to hold' },
    reasoning: { type: 'string', description: 'Why, in 1-3 sentences' },
  },
  required: ['launch', 'reasoning'],
  additionalProperties: false,
} as const;

const CRISIS_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    move: { type: 'string', description: 'The move you make, e.g. an action id or short plan name' },
    targetFactionId: { type: 'string', description: 'Faction the move is aimed at, if any' },
    message: { type: 'string', description: 'In-world message accompanying the move, 1-3 sentences' },
  },
  required: ['move', 'message'],
  additionalProperties: false,
} as const;

const ADJUDICATE_SCHEMA = {
  type: 'object',
  properties: {
    ruling: { type: 'string', description: 'The GM ruling in 1-4 sentences' },
    effects: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'factionId the effect applies to' },
          stat: { type: 'string', description: 'stat or resource key' },
          delta: { type: 'number' },
        },
        required: ['target', 'stat', 'delta'],
        additionalProperties: false,
      },
    },
  },
  required: ['ruling', 'effects'],
  additionalProperties: false,
} as const;

const RETROSPECTIVE_SCHEMA = {
  type: 'object',
  properties: {
    content: { type: 'string', description: 'The retrospective as player-facing prose' },
  },
  required: ['content'],
  additionalProperties: false,
} as const;

// ---------------------------------------------------------------------------
// Faction sessions: one warm process per gameId:factionId
// ---------------------------------------------------------------------------

const sessionKey = (gameId: string, factionId: string): string => `${gameId}:${factionId}`;

type FactionAgentKind = 'negotiate' | 'decide' | 'intent' | 'respond' | 'comms' | 'region-talk' | 'region-open' | 'launch-decision' | 'crisis-response';

const FACTION_KINDS: Record<FactionAgentKind, { schema: Record<string, unknown>; taskLine: string }> = {
  negotiate: {
    schema: NEGOTIATE_SCHEMA as unknown as Record<string, unknown>,
    taskLine: 'DIPLOMATIC PHASE — choose one counterpart and send one in-character message.',
  },
  respond: {
    schema: RESPOND_SCHEMA as unknown as Record<string, unknown>,
    taskLine: "PROPOSAL RECEIVED — decide whether to accept, strictly by your faction's incentives and history.",
  },
  decide: {
    schema: DECIDE_SCHEMA as unknown as Record<string, unknown>,
    taskLine: 'ACTION PHASE — choose your actions for this quarter (respect maxActions and target requirements) and, optionally, your compute posture, the research you start on each idle track (the bets listed under researchChoices.choices) and agreement offers (offers.legalOffers). Region moves (court_region, pressure_region) name their region in targetRegionId. Milestones are training runs, so plan free compute and capital. Launching is decided separately, never here.',
  },
  intent: {
    schema: INTENT_SCHEMA as unknown as Record<string, unknown>,
    taskLine: INTENT_TASK_LINE,
  },
  comms: {
    schema: COMMS_SCHEMA as unknown as Record<string, unknown>,
    taskLine: 'INCOMING MESSAGE — reply in character in 1-3 sentences, strictly by your faction\'s incentives and history.',
  },
  'region-talk': {
    schema: COMMS_SCHEMA as unknown as Record<string, unknown>,
    taskLine: REGION_TALK_TASK_LINE,
  },
  'region-open': {
    schema: COMMS_SCHEMA as unknown as Record<string, unknown>,
    taskLine: REGION_OPEN_TASK_LINE,
  },
  'launch-decision': {
    schema: LAUNCH_DECISION_SCHEMA as unknown as Record<string, unknown>,
    taskLine: 'LAUNCH DECISION — you can announce or launch AGI now. A launch is a gamble: you see only a risk band, never the true value. Success wins the race, a contained failure is costly and blocks relaunch for four quarters, a catastrophe ends the game with no winner. Decide whether to go ahead this quarter or hold.',
  },
  'crisis-response': {
    schema: CRISIS_RESPONSE_SCHEMA as unknown as Record<string, unknown>,
    taskLine: 'CRISIS — respond to the situation described. Choose one decisive move, an optional target faction, and the message you send.',
  },
};

const runFactionAgent = async (
  gameId: string,
  factionId: string,
  kind: FactionAgentKind,
  tier: TierName,
  prompt: string,
  priority: number,
): Promise<AgentResult<unknown>> => {
  const persona = PERSONAS[factionId] ?? REGION_PERSONAS[factionId];
  if (!persona) return { ok: false, error: 'agent_error' };
  const { schema, taskLine } = FACTION_KINDS[kind];
  const label = `${factionId}/${kind}`;
  return runAgent({
    tier,
    family: 'agents',
    label,
    systemPrompt: persona,
    prompt: `${taskLine}\n\n${prompt}`,
    sessionKey: sessionKey(gameId, factionId),
    priority,
    schema,
  });
};

// ---------------------------------------------------------------------------
// Stateless reflex probes (dialogue lines, event picks, one-line directives, narrative effects)
// ---------------------------------------------------------------------------

const PROBE_SYSTEM_PROMPT = 'You are a fast subroutine inside the strategy game AGI Race. Every message is an independent request: ignore earlier messages. Do exactly what the prompt asks, in the format it asks for, with no commentary, no markdown fences and no reasoning steps.';

/** Probes are stateless: two warm lanes per game, each starting a fresh conversation every few turns. */
const PROBE_LANES = 2;
const PROBE_RECYCLE_TURNS = 24;
const probeLanes = (gameId: string): string[] => Array.from({ length: PROBE_LANES }, (_, n) => `probe:${gameId}:${n}`);

/** Every session key a game can own. Used by reset. */
const gameKeys = (gameId: string): Array<(key: string) => boolean> => [
  (key) => key.startsWith(`${gameId}:`),
  (key) => key === `gm:${gameId}` || key === `gmfast:${gameId}` || key === `gmrule:${gameId}` || key === `cos:${gameId}`,
  (key) => key.startsWith(`probe:${gameId}:`),
];

const WARM_PROMPT = 'Session check. Reply with the single word: ready';

/** Start the faction, analyst and reflex processes for a game in the background (lowest priority). */
const warmGame = (gameId: string, factionIds: string[]): void => {
  const warm = (opts: Pick<AgentRunOptions, 'tier' | 'family' | 'systemPrompt' | 'sessionKey' | 'label'>) =>
    void runAgent({ ...opts, prompt: WARM_PROMPT, priority: 3 }).catch(() => undefined);
  warm({ tier: 'reflex', family: 'gm', systemPrompt: GM_SYSTEM_PROMPT, sessionKey: gmSessionKey(gameId, 'reflex'), label: `warm gmfast game=${gameId}` });
  for (const factionId of factionIds) {
    warm({ tier: 'operational', family: 'agents', systemPrompt: PERSONAS[factionId], sessionKey: sessionKey(gameId, factionId), label: `warm ${factionId}` });
  }
  warm({ tier: 'operational', family: 'gm', systemPrompt: GM_SYSTEM_PROMPT, sessionKey: gmSessionKey(gameId, 'operational'), label: `warm gm game=${gameId}` });
  warm({ tier: 'operational', family: 'gm', systemPrompt: GM_RULING_SYSTEM_PROMPT, sessionKey: gmRulingSessionKey(gameId), label: `warm gamemaster game=${gameId}` });
  warm({ tier: 'operational', family: 'gm', systemPrompt: CHIEF_OF_STAFF_SYSTEM_PROMPT, sessionKey: chiefOfStaffSessionKey(gameId), label: `warm chief-of-staff game=${gameId}` });
  warm({ tier: 'reflex', family: 'agents', systemPrompt: PROBE_SYSTEM_PROMPT, sessionKey: probeLanes(gameId)[0], label: `warm probe game=${gameId}` });
};

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const readBody = (req: http.IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });

const sendJson = (res: http.ServerResponse, status: number, payload: unknown): void => {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(payload));
};

// ---------------------------------------------------------------------------
// Endpoint routing
// ---------------------------------------------------------------------------

const TEXT_GM_ENDPOINTS = new Set([
  '/api/gm/explain',
  '/api/gm/advice',
  '/api/gm/narrate-event',
  '/api/gm/respond-directive',
  '/api/gm/interpret-directive',
  '/api/gm/summary',
  '/api/gm/ask',
  '/api/gm/opening',
  '/api/gm/turn-summary',
  '/api/gm/introduce-event',
  '/api/gm/action-review',
]);

const STRUCTURED_GM_ENDPOINTS: Record<string, Record<string, unknown>> = {
  '/api/gm/adjudicate': ADJUDICATE_SCHEMA as unknown as Record<string, unknown>,
  '/api/gm/retrospective': RETROSPECTIVE_SCHEMA as unknown as Record<string, unknown>,
};

const FACTION_ENDPOINTS: Record<string, FactionAgentKind> = {
  '/api/agents/negotiate': 'negotiate',
  '/api/agents/decide': 'decide',
  '/api/agents/intent': 'intent',
  '/api/agents/respond': 'respond',
  '/api/agents/comms': 'comms',
  '/api/agents/region-talk': 'region-talk',
  '/api/agents/region-open': 'region-open',
  '/api/agents/launch-decision': 'launch-decision',
  '/api/agents/crisis-response': 'crisis-response',
};

const failureBody = (error: AgentErrorKind, key: 'output' | 'content') => ({ [key]: null, error });

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return;
  }

  const url = (req.url ?? '').split('?')[0];

  if (req.method === 'GET' && url.startsWith('/api/agents/health')) {
    const op = resolveTier('operational', 'agents');
    sendJson(res, 200, {
      ok: true,
      tiers: describeTiers(),
      // Back-compat with the pre-tier health shape.
      model: op.model,
      effort: op.effort,
      pool: pool.describe(),
    });
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  let body: { gameId?: string; factionId?: string; prompt?: string };
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    sendJson(res, 400, { error: 'invalid json' });
    return;
  }

  const gameId = String(body.gameId ?? 'default');

  // Reset: stops and forgets every faction, GM and probe session of a game, and the GM history
  if (url === '/api/agents/reset') {
    const stopped = pool.resetGame((key) => gameKeys(gameId).some((match) => match(key)));
    gmHistory.delete(gameId);
    sendJson(res, 200, { ok: true, stopped });
    return;
  }

  // Warm: start the session processes for a game ahead of the first real call. Answers at once.
  if (url === '/api/agents/warm') {
    const requested = Array.isArray((body as { factionIds?: unknown }).factionIds)
      ? ((body as { factionIds: unknown[] }).factionIds.filter((id): id is string => typeof id === 'string' && id in PERSONAS))
      : Object.keys(PERSONAS);
    warmGame(gameId, requested);
    sendJson(res, 200, { ok: true, warming: requested });
    return;
  }

  const tier = tierForEndpoint(url);
  if (!tier) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  const prompt = String(body.prompt ?? '');

  // GM2: the ruling on a quarter and the chief-of-staff conversation. Their own sessions and system prompts; { output } only.
  if (url === '/api/gm/rule-quarter' || url === '/api/gm/rule-quarter-quiet' || url === '/api/gm/chief-of-staff') {
    if (!prompt) {
      sendJson(res, 400, { error: 'prompt required' });
      return;
    }
    const ruling = url !== '/api/gm/chief-of-staff';
    const started = Date.now();
    const result = await runAgent({
      tier,
      family: 'gm',
      label: `GM/${url.replace('/api/gm/', '')} game=${gameId}`,
      systemPrompt: ruling ? GM_RULING_SYSTEM_PROMPT : CHIEF_OF_STAFF_SYSTEM_PROMPT,
      prompt,
      sessionKey: ruling ? gmRulingSessionKey(gameId) : chiefOfStaffSessionKey(gameId),
      priority: priorityForEndpoint(url),
      schema: (ruling ? QUARTER_RULING_SCHEMA : CHIEF_OF_STAFF_SCHEMA) as unknown as Record<string, unknown>,
    });
    console.log(`[AgentServer] ${url.replace('/api/', '')} [${tier}] game=${gameId} in ${Date.now() - started}ms -> ${result.ok ? 'ok' : result.error}`);
    sendJson(res, 200, result.ok ? { output: result.value } : failureBody(result.error, 'output'));
    return;
  }

  // GM endpoints: { gameId, prompt } -> { content } (+ { output } for structured ones)
  if (TEXT_GM_ENDPOINTS.has(url) || url in STRUCTURED_GM_ENDPOINTS) {
    if (!prompt) {
      sendJson(res, 400, { error: 'prompt required' });
      return;
    }
    const endpointLabel = url.replace('/api/gm/', '');
    const schema = STRUCTURED_GM_ENDPOINTS[url];
    const started = Date.now();
    const result = await runGmAgent(gameId, tier, endpointLabel, prompt, {
      historyEntry: `${endpointLabel}: ${prompt.slice(0, 60)}`,
      schema,
      priority: priorityForEndpoint(url),
    });
    console.log(`[AgentServer] GM/${endpointLabel} [${tier}] game=${gameId} in ${Date.now() - started}ms -> ${result.ok ? 'ok' : result.error}`);
    if (!result.ok) {
      sendJson(res, 200, { ...failureBody(result.error, 'content'), output: null });
      return;
    }
    if (schema) {
      const output = result.value as { content?: string };
      sendJson(res, 200, { output, content: url === '/api/gm/retrospective' ? output.content : JSON.stringify(output) });
    } else {
      sendJson(res, 200, { content: result.value });
    }
    return;
  }

  // Stateless reflex probes: { gameId, prompt } -> { content }
  if (url.startsWith('/api/agents/probe/')) {
    if (!prompt) {
      sendJson(res, 400, { error: 'prompt required' });
      return;
    }
    const task = url.replace('/api/agents/probe/', '');
    const started = Date.now();
    const result = await runAgent({
      tier,
      family: 'agents',
      label: `probe/${task}`,
      systemPrompt: PROBE_SYSTEM_PROMPT,
      prompt,
      sessionKey: pool.leastLoaded(probeLanes(gameId)),
      priority: priorityForEndpoint(url),
      recycleAfterTurns: PROBE_RECYCLE_TURNS,
    });
    console.log(`[AgentServer] probe/${task} [${tier}] in ${Date.now() - started}ms -> ${result.ok ? 'ok' : result.error}`);
    sendJson(res, 200, result.ok ? { content: result.value } : failureBody(result.error, 'content'));
    return;
  }

  // Faction agent endpoints: { gameId, factionId, prompt } -> { output }
  const kind = FACTION_ENDPOINTS[url];
  if (!kind) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  const factionId = String(body.factionId ?? '');
  if (!factionId || !prompt) {
    sendJson(res, 400, { error: 'factionId and prompt required' });
    return;
  }

  const started = Date.now();
  const result = await runFactionAgent(gameId, factionId, kind, tier, prompt, priorityForEndpoint(url));
  console.log(`[AgentServer] ${factionId}/${kind} [${tier}] in ${Date.now() - started}ms -> ${result.ok ? 'ok' : result.error}`);
  sendJson(res, 200, result.ok ? { output: result.value } : failureBody(result.error, 'output'));
});

const shutdown = (): void => {
  pool.closeAll();
  server.close();
  setTimeout(() => process.exit(0), 300).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, () => {
  console.log(`[AgentServer] Faction agents + GM on http://127.0.0.1:${PORT} (max ${pool.config.maxConcurrent} concurrent turns, idle shutdown ${Math.round(pool.config.idleMs / 1000)}s)`);
  for (const [name, t] of Object.entries(describeTiers())) {
    console.log(`  ${name}: ${t.model} effort=${t.effort} timeout=${t.timeoutMs.agents}ms agents / ${t.timeoutMs.gm}ms gm`);
  }
});
