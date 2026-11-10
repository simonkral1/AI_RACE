/**
 * Warm agent sessions for the agent server.
 *
 * The first implementation spawned one `claude` process per call through `query()` and resumed the
 * session, so every call paid process start-up (3s unloaded, 15-30s on a busy machine). The SDK supports
 * streaming input mode: `query({ prompt: <async iterable> })` starts one long-lived process that accepts
 * successive user messages and answers each with a `result`. This module keeps one such process per
 * session key (game + agent) and layers on top:
 *
 *  - a priority scheduler: at most `maxConcurrent` turns run at once (default 4); a session runs one turn
 *    at a time; lower priority numbers go first, and waiting items age so nothing starves;
 *  - per-call model and effort via `Query.setModel()` / `Query.applyFlagSettings({ effortLevel })`, so the
 *    faction session can answer an operational call and then a strategic one without a new process;
 *  - per-call timeout that interrupts the turn (`Query.interrupt()`) and keeps the process, closing it only
 *    when the interrupt is not honoured;
 *  - recovery: a process that dies is restarted with `resume: <session id>`, so the agent keeps its memory;
 *    a resume that fails starts clean;
 *  - idle shutdown and an LRU cap on live processes (the session id is kept, so a later call resumes);
 *  - reset per game.
 *
 * Streaming input mode cannot change `outputFormat` per message, so structured replies are requested in the
 * prompt text (`runJson`) and checked here; one repair turn is sent in the same session if the reply is bad.
 */

import { query as sdkQuery, type Options, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { validateAgainstSchema } from './schemaValidate.js';
import type { Effort } from './tiers.js';

export type AgentErrorKind = 'timeout' | 'agent_error' | 'invalid_reply';
export type AgentResult<T> = { ok: true; value: T } | { ok: false; error: AgentErrorKind };

export type QueryFactory = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;

export type PoolConfig = {
  /** Agent turns running at once across all sessions. */
  maxConcurrent: number;
  /** A session with no turn for this long has its process closed (the conversation resumes on next use). */
  idleMs: number;
  /** Most live processes; the least recently used idle one is closed to make room. */
  maxLive: number;
  /** Extra time the first turn of a fresh process may take, on top of the call timeout. */
  startupGraceMs: number;
  /** How long an interrupted turn may take to wind down before the process is closed. */
  interruptGraceMs: number;
  /** Seconds of waiting that improve a queued item's priority by one step. */
  agingMs: number;
};

const num = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return value && Number.isFinite(n) && n > 0 ? n : fallback;
};

export const poolConfigFromEnv = (env: Record<string, string | undefined> = process.env): PoolConfig => ({
  maxConcurrent: Math.max(1, Math.floor(num(env.AGENT_MAX_CONCURRENCY, 4))),
  idleMs: num(env.AGENT_SESSION_IDLE_MS, 10 * 60_000),
  maxLive: Math.max(1, Math.floor(num(env.AGENT_MAX_LIVE_SESSIONS, 10))),
  startupGraceMs: num(env.AGENT_STARTUP_GRACE_MS, 45_000),
  interruptGraceMs: num(env.AGENT_INTERRUPT_GRACE_MS, 8_000),
  agingMs: num(env.AGENT_QUEUE_AGING_MS, 20_000),
});

// ---------------------------------------------------------------------------
// Reply parsing
// ---------------------------------------------------------------------------

/** First balanced JSON object or array in `text`, tolerating markdown fences and surrounding prose. */
export const extractJson = (text: string): unknown | undefined => {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const direct = tryParse(cleaned);
  if (direct !== undefined) return direct;
  for (let start = 0; start < cleaned.length; start += 1) {
    const open = cleaned[start];
    if (open !== '{' && open !== '[') continue;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth === 0) {
          const parsed = tryParse(cleaned.slice(start, i + 1));
          if (parsed !== undefined) return parsed;
          break;
        }
      }
    }
  }
  return undefined;
};

const tryParse = (text: string): unknown | undefined => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

type QueueItem = {
  priority: number;
  sessionKey: string;
  enqueuedAt: number;
  seq: number;
  run: () => Promise<void>;
};

/** Runs at most `maxConcurrent` jobs, one per session at a time, lowest (aged) priority number first. */
export class Scheduler {
  private queue: QueueItem[] = [];
  private busy = new Set<string>();
  private running = 0;
  private seq = 0;

  constructor(private readonly config: () => PoolConfig, private readonly now: () => number = Date.now) {}

  get runningCount(): number { return this.running; }
  get queuedCount(): number { return this.queue.length; }
  /** Jobs running or waiting for a session key. */
  load(sessionKey: string): number {
    return this.queue.filter((item) => item.sessionKey === sessionKey).length + (this.busy.has(sessionKey) ? 1 : 0);
  }

  schedule<T>(priority: number, sessionKey: string, job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        priority,
        sessionKey,
        enqueuedAt: this.now(),
        seq: this.seq++,
        run: async () => {
          try { resolve(await job()); } catch (error) { reject(error); }
        },
      });
      this.pump();
    });
  }

  private effective(item: QueueItem): number {
    return item.priority - Math.floor((this.now() - item.enqueuedAt) / this.config().agingMs);
  }

  private pump(): void {
    while (this.running < this.config().maxConcurrent) {
      let best = -1;
      for (let i = 0; i < this.queue.length; i += 1) {
        const item = this.queue[i];
        if (this.busy.has(item.sessionKey)) continue;
        if (best < 0) { best = i; continue; }
        const a = this.effective(item);
        const b = this.effective(this.queue[best]);
        if (a < b || (a === b && item.seq < this.queue[best].seq)) best = i;
      }
      if (best < 0) return;
      const [item] = this.queue.splice(best, 1);
      this.busy.add(item.sessionKey);
      this.running += 1;
      void item.run().finally(() => {
        this.busy.delete(item.sessionKey);
        this.running -= 1;
        this.pump();
      });
    }
  }
}

// ---------------------------------------------------------------------------
// One warm session
// ---------------------------------------------------------------------------

export type TurnRequest = {
  prompt: string;
  model: string;
  effort: Effort;
  timeoutMs: number;
};

type TurnOutcome =
  | { kind: 'result'; text: string }
  | { kind: 'error' }
  | { kind: 'died' }
  | { kind: 'timeout' };

type Pending = { resolve: (outcome: TurnOutcome) => void };

class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiter: (() => void) | null = null;
  private closed = false;

  push(prompt: string): void {
    this.items.push({ type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null });
    this.waiter?.();
  }

  close(): void {
    this.closed = true;
    this.waiter?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      const next = this.items.shift();
      if (next) { yield next; continue; }
      await new Promise<void>((resolve) => { this.waiter = resolve; });
      this.waiter = null;
    }
  }
}

export type SessionSpec = {
  key: string;
  systemPrompt: string;
  /** Drop the conversation (new process, no resume) after this many turns. For stateless lanes. */
  recycleAfterTurns?: number;
};

export class WarmSession {
  readonly key: string;
  readonly systemPrompt: string;
  private readonly recycleAfterTurns: number | undefined;
  private q: Query | null = null;
  private input: InputQueue | null = null;
  private pending: Pending | null = null;
  private claudeSessionId: string | undefined;
  private model: string | null = null;
  private effort: Effort | null = null;
  private turns = 0;
  /** Results still to come from turns we gave up on (timeout); they must not answer the next call. */
  private staleResults = 0;
  private generation = 0;
  private draining: Promise<void> | null = null;
  lastUsedAt = Date.now();
  starts = 0;
  closedByReset = false;

  constructor(
    spec: SessionSpec,
    private readonly factory: QueryFactory,
    private readonly config: () => PoolConfig,
    private readonly log: (message: string) => void = () => {},
  ) {
    this.key = spec.key;
    this.systemPrompt = spec.systemPrompt;
    this.recycleAfterTurns = spec.recycleAfterTurns;
  }

  get alive(): boolean { return this.q !== null; }
  get resumeId(): string | undefined { return this.claudeSessionId; }

  private start(req: TurnRequest, resume: boolean): void {
    this.input = new InputQueue();
    this.staleResults = 0;
    this.starts += 1;
    this.generation += 1;
    const generation = this.generation;
    const options: Options = {
      model: req.model,
      effort: req.effort,
      systemPrompt: this.systemPrompt,
      tools: [],
      settingSources: [],
      persistSession: true,
      ...(resume && this.claudeSessionId ? { resume: this.claudeSessionId } : {}),
    };
    const q = this.factory({ prompt: this.input, options });
    this.q = q;
    this.model = req.model;
    this.effort = req.effort;
    void this.pump(q, generation);
  }

  /** Read the process output for its whole life; every `result` answers the pending turn. */
  private async pump(q: Query, generation: number): Promise<void> {
    try {
      for await (const message of q as AsyncIterable<SDKMessage>) {
        if (generation !== this.generation) return;
        if (message.type === 'system' && 'session_id' in message && typeof message.session_id === 'string') {
          this.claudeSessionId = message.session_id;
        }
        if (message.type !== 'result') continue;
        if (typeof message.session_id === 'string') this.claudeSessionId = message.session_id;
        if (this.staleResults > 0) { this.staleResults -= 1; continue; }
        const pending = this.pending;
        this.pending = null;
        if (!pending) continue; // result of a turn we already gave up on
        if (message.subtype === 'success' && !message.is_error) {
          pending.resolve({ kind: 'result', text: typeof message.result === 'string' ? message.result.trim() : '' });
        } else {
          this.log(`${this.key}: error result ${message.subtype}${message.subtype === 'success' ? ` (${String(message.result).slice(0, 200)})` : ''}`);
          pending.resolve({ kind: 'error' });
        }
      }
    } catch (error) {
      this.log(`${this.key}: process failed: ${(error as Error).message}`);
    }
    if (generation !== this.generation) return;
    // The process ended on its own: mark dead so the next turn restarts it with resume.
    this.q = null;
    this.input = null;
    const pending = this.pending;
    this.pending = null;
    pending?.resolve({ kind: 'died' });
  }

  /** Close the process. The conversation survives (resume id kept) unless `forget` is set. */
  close(forget = false): void {
    this.generation += 1; // detach the pump
    const q = this.q;
    const input = this.input;
    this.q = null;
    this.input = null;
    input?.close();
    try { q?.close(); } catch { /* already gone */ }
    const pending = this.pending;
    this.pending = null;
    pending?.resolve({ kind: 'died' });
    if (forget) { this.claudeSessionId = undefined; this.turns = 0; }
  }

  /** Forget the conversation and stop the process (game reset). */
  reset(): void {
    this.closedByReset = true;
    this.close(true);
  }

  private async syncModel(req: TurnRequest): Promise<boolean> {
    const q = this.q;
    if (!q) return false;
    try {
      if (this.model !== req.model) { await q.setModel(req.model); this.model = req.model; }
      if (this.effort !== req.effort) { await q.applyFlagSettings({ effortLevel: req.effort }); this.effort = req.effort; }
      return true;
    } catch (error) {
      this.log(`${this.key}: could not switch model/effort: ${(error as Error).message}`);
      return false;
    }
  }

  private async attempt(req: TurnRequest, resume: boolean): Promise<TurnOutcome> {
    if (this.draining) await this.draining;
    if (this.recycleAfterTurns && this.turns >= this.recycleAfterTurns) this.close(true);
    let grace = 0;
    if (!this.q) {
      this.start(req, resume);
      grace = this.config().startupGraceMs;
    } else if (!(await this.syncModel(req))) {
      this.close();
      this.start(req, resume);
      grace = this.config().startupGraceMs;
    }
    const input = this.input;
    if (!input || !this.q) return { kind: 'died' };

    const outcome = await new Promise<TurnOutcome>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending?.resolve === wrapped) {
          // Keep the process: ask it to stop this turn and let the next call wait for it to wind down.
          this.staleResults += 1;
          this.draining = this.interruptAndDrain();
          this.pending = null;
          resolve({ kind: 'timeout' });
        }
      }, req.timeoutMs + grace);
      const wrapped = (o: TurnOutcome): void => { clearTimeout(timer); resolve(o); };
      this.pending = { resolve: wrapped };
      input.push(req.prompt);
    });
    this.turns += 1;
    this.lastUsedAt = Date.now();
    return outcome;
  }

  private interruptAndDrain(): Promise<void> {
    const q = this.q;
    const generation = this.generation;
    return (async () => {
      if (!q) return;
      const grace = this.config().interruptGraceMs;
      let finished = false;
      const stopped = Promise.race([
        q.interrupt().then(() => { finished = true; }, () => { finished = false; }),
        new Promise<void>((resolve) => setTimeout(resolve, grace)),
      ]);
      await stopped;
      // The interrupted turn ends with its own result, which finds no pending call and is dropped. Give the
      // process a moment, then close it if the interrupt was refused.
      if (!finished && generation === this.generation) {
        this.log(`${this.key}: interrupt not honoured, closing the process`);
        this.close();
      }
    })().finally(() => { this.draining = null; });
  }

  /** One user turn. A dead process is restarted with resume once, then without it. */
  async turn(req: TurnRequest): Promise<AgentResult<string>> {
    this.lastUsedAt = Date.now();
    let resume = true;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const outcome = await this.attempt(req, resume);
      if (outcome.kind === 'result') {
        return outcome.text ? { ok: true, value: outcome.text } : { ok: false, error: 'invalid_reply' };
      }
      if (outcome.kind === 'timeout') return { ok: false, error: 'timeout' };
      if (outcome.kind === 'error') return { ok: false, error: 'agent_error' };
      if (this.closedByReset) return { ok: false, error: 'agent_error' };
      // died: restart (with resume first, then clean)
      this.log(`${this.key}: process ended during a turn, restarting${attempt === 0 && this.claudeSessionId ? ' with resume' : ' clean'}`);
      this.close(attempt >= 1);
      resume = attempt < 1;
    }
    return { ok: false, error: 'agent_error' };
  }
}

// ---------------------------------------------------------------------------
// Pool
// ---------------------------------------------------------------------------

export type CallOptions = {
  sessionKey: string;
  spec: Omit<SessionSpec, 'key'>;
  priority: number;
  req: Omit<TurnRequest, 'prompt'>;
  label: string;
};

export class SessionPool {
  private sessions = new Map<string, WarmSession>();
  readonly scheduler: Scheduler;
  private sweeper: ReturnType<typeof setInterval> | null = null;
  readonly stats = { calls: 0, ok: 0, failed: 0, restarts: 0 };

  constructor(
    private readonly factory: QueryFactory = sdkQuery as unknown as QueryFactory,
    readonly config: PoolConfig = poolConfigFromEnv(),
    private readonly log: (message: string) => void = (m) => console.log(`[AgentServer] ${m}`),
  ) {
    this.scheduler = new Scheduler(() => this.config);
  }

  startSweeper(intervalMs = 30_000): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => this.closeIdle(), intervalMs);
    this.sweeper.unref?.();
  }

  closeIdle(now = Date.now()): number {
    let closed = 0;
    for (const session of this.sessions.values()) {
      if (session.alive && this.scheduler.load(session.key) === 0 && now - session.lastUsedAt > this.config.idleMs) {
        this.log(`idle shutdown ${session.key}`);
        session.close();
        closed += 1;
      }
    }
    return closed;
  }

  private session(key: string, spec: Omit<SessionSpec, 'key'>): WarmSession {
    let session = this.sessions.get(key);
    if (!session) {
      session = new WarmSession({ key, ...spec }, this.factory, () => this.config, this.log);
      this.sessions.set(key, session);
    }
    if (!session.alive) this.makeRoom(key);
    return session;
  }

  private makeRoom(exceptKey: string): void {
    const live = [...this.sessions.values()].filter((s) => s.alive);
    if (live.length < this.config.maxLive) return;
    const victim = live
      .filter((s) => s.key !== exceptKey && this.scheduler.load(s.key) === 0)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
    if (victim) { this.log(`closing ${victim.key} to stay under ${this.config.maxLive} live sessions`); victim.close(); }
  }

  /** Queue one turn (plus, when `validate` rejects the reply, one repair turn in the same slot). */
  async run(options: CallOptions, prompt: string): Promise<AgentResult<string>> {
    this.stats.calls += 1;
    this.startSweeper();
    const result = await this.scheduler.schedule(options.priority, options.sessionKey, async () => {
      const session = this.session(options.sessionKey, options.spec);
      return session.turn({ ...options.req, prompt });
    });
    if (result.ok) this.stats.ok += 1; else this.stats.failed += 1;
    return result;
  }

  /**
   * Structured call: the schema goes into the prompt, the reply is parsed and schema-checked, and one repair
   * turn is sent in the same session when it is not valid.
   */
  async runJson(options: CallOptions, prompt: string, schema: Record<string, unknown>): Promise<AgentResult<unknown>> {
    this.stats.calls += 1;
    this.startSweeper();
    const framed = `${prompt}\n\n${jsonInstruction(schema)}`;
    const outcome = await this.scheduler.schedule(options.priority, options.sessionKey, async (): Promise<AgentResult<unknown>> => {
      const session = this.session(options.sessionKey, options.spec);
      const first = await session.turn({ ...options.req, prompt: framed });
      if (!first.ok) return first;
      const parsed = checkJson(first.value, schema);
      if (parsed.ok) return parsed;
      this.log(`${options.label} reply rejected (${parsed.problems}); one repair turn`);
      const second = await session.turn({
        ...options.req,
        prompt: `Your last reply could not be used: ${parsed.problems}\nReply again with ONLY the corrected JSON object, nothing else.`,
      });
      if (!second.ok) return second;
      const reparsed = checkJson(second.value, schema);
      if (reparsed.ok) return reparsed;
      this.log(`${options.label} invalid reply after repair: ${reparsed.problems}`);
      return { ok: false, error: 'invalid_reply' };
    });
    if (outcome.ok) this.stats.ok += 1; else this.stats.failed += 1;
    return outcome;
  }

  /** Least loaded of several lane keys (stateless probes use a few lanes). */
  leastLoaded(keys: string[]): string {
    return [...keys].sort((a, b) => this.scheduler.load(a) - this.scheduler.load(b))[0];
  }

  /** Forget every session of a game (new campaign): stops processes and drops conversations. */
  resetGame(matches: (key: string) => boolean): number {
    let n = 0;
    for (const [key, session] of [...this.sessions]) {
      if (!matches(key)) continue;
      session.reset();
      this.sessions.delete(key);
      n += 1;
    }
    return n;
  }

  closeAll(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    for (const session of this.sessions.values()) session.close();
  }

  describe() {
    const sessions = [...this.sessions.values()];
    return {
      sessions: sessions.length,
      live: sessions.filter((s) => s.alive).length,
      running: this.scheduler.runningCount,
      queued: this.scheduler.queuedCount,
      maxConcurrent: this.config.maxConcurrent,
      idleMs: this.config.idleMs,
      processStarts: sessions.reduce((sum, s) => sum + s.starts, 0),
      calls: this.stats.calls,
      ok: this.stats.ok,
      failed: this.stats.failed,
    };
  }
}

export const jsonInstruction = (schema: Record<string, unknown>): string =>
  `Reply with ONLY one JSON object, with no markdown fences and no commentary, matching this JSON Schema:\n${JSON.stringify(schema)}`;

const checkJson = (text: string, schema: Record<string, unknown>): { ok: true; value: unknown } | { ok: false; problems: string } => {
  const value = extractJson(text);
  if (value === undefined) return { ok: false, problems: 'it was not valid JSON' };
  const problems = validateAgainstSchema(value, schema);
  return problems.length ? { ok: false, problems: problems.join('; ') } : { ok: true, value };
};
