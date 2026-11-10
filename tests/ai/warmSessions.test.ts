import { describe, expect, it } from 'vitest';
import type { Options, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { Scheduler, SessionPool, extractJson, poolConfigFromEnv, type PoolConfig, type QueryFactory } from '../../server/warmSessions.js';

const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type FakeProcess = {
  options: Options;
  turns: string[];
  models: string[];
  efforts: string[];
  closed: boolean;
  interrupted: number;
  die: () => void;
};

type Behaviour = (prompt: string, proc: FakeProcess) => Promise<string | 'hang' | 'error'> | string | 'hang' | 'error';

/** A stand-in for the SDK's streaming-input Query: one result per user message. */
const makeFactory = (behaviour: Behaviour) => {
  const procs: FakeProcess[] = [];
  const factory: QueryFactory = ({ prompt, options }) => {
    let dead = false;
    let wakeDeath: (() => void) | null = null;
    const proc: FakeProcess = {
      options, turns: [], models: [], efforts: [], closed: false, interrupted: 0,
      die: () => { dead = true; setTimeout(() => wakeDeath?.(), 0); },
    };
    procs.push(proc);
    const sessionId = options.resume ?? `sess-${procs.length}`;
    let releaseHang: (() => void) | null = null;
    async function* generate() {
      const iterator = prompt[Symbol.asyncIterator]();
      while (!dead) {
        const next = await Promise.race([
          iterator.next(),
          new Promise<'dead'>((resolve) => { wakeDeath = () => resolve('dead'); }),
        ]);
        if (next === 'dead' || next.done) return;
        const text = String((next.value as SDKUserMessage).message.content);
        proc.turns.push(text);
        const outcome = await Promise.race([
          Promise.resolve(behaviour(text, proc)),
          new Promise<'dead'>((resolve) => { wakeDeath = () => resolve('dead'); }),
        ]);
        if (outcome === 'dead') return;
        if (outcome === 'hang') {
          await new Promise<void>((resolve) => { releaseHang = resolve; });
          yield { type: 'result', subtype: 'error_during_execution', is_error: true, session_id: sessionId } as never;
          continue;
        }
        if (outcome === 'error') { yield { type: 'result', subtype: 'error_during_execution', is_error: true, session_id: sessionId } as never; continue; }
        yield { type: 'result', subtype: 'success', is_error: false, result: outcome, session_id: sessionId } as never;
      }
    }
    const gen = generate();
    const query = Object.assign(gen, {
      setModel: async (model?: string) => { proc.models.push(String(model)); },
      applyFlagSettings: async (settings: { effortLevel?: unknown }) => { proc.efforts.push(String(settings.effortLevel)); },
      interrupt: async () => { proc.interrupted += 1; releaseHang?.(); return undefined; },
      close: () => { proc.closed = true; dead = true; wakeDeath?.(); },
    }) as unknown as Query;
    return query;
  };
  return { factory, procs };
};

const config = (over: Partial<PoolConfig> = {}): PoolConfig => ({
  maxConcurrent: 4, idleMs: 60_000, maxLive: 10, startupGraceMs: 1_000, interruptGraceMs: 200, agingMs: 20_000, ...over,
});

const call = (key: string, over: { priority?: number; model?: string; timeoutMs?: number } = {}) => ({
  sessionKey: key,
  spec: { systemPrompt: 'persona' },
  priority: over.priority ?? 1,
  req: { model: over.model ?? 'm-op', effort: 'low' as const, timeoutMs: over.timeoutMs ?? 2_000 },
  label: key,
});

const quiet = () => {};

describe('extractJson', () => {
  it('parses plain, fenced and prose-wrapped objects', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a":{"b":"}"}}\n```')).toEqual({ a: { b: '}' } });
    expect(extractJson('Sure! Here you go: {"a":[1,2]} Hope that helps')).toEqual({ a: [1, 2] });
    expect(extractJson('no json here')).toBeUndefined();
  });
});

describe('poolConfigFromEnv', () => {
  it('defaults to four concurrent turns and reads overrides', () => {
    expect(poolConfigFromEnv({}).maxConcurrent).toBe(4);
    expect(poolConfigFromEnv({ AGENT_MAX_CONCURRENCY: '2', AGENT_SESSION_IDLE_MS: '5000' })).toMatchObject({ maxConcurrent: 2, idleMs: 5000 });
    expect(poolConfigFromEnv({ AGENT_MAX_CONCURRENCY: 'x' }).maxConcurrent).toBe(4);
  });
});

describe('Scheduler', () => {
  it('runs at most maxConcurrent jobs and takes the lowest priority number first', async () => {
    const scheduler = new Scheduler(() => config({ maxConcurrent: 2 }));
    const order: string[] = [];
    let active = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const job = (name: string) => async () => {
      active += 1; peak = Math.max(peak, active); order.push(name);
      await new Promise<void>((resolve) => gates.push(resolve));
      active -= 1;
    };
    const all = [
      scheduler.schedule(2, 'a', job('first-a')),
      scheduler.schedule(2, 'b', job('first-b')),
      scheduler.schedule(2, 'c', job('background-c')),
      scheduler.schedule(0, 'd', job('player-d')),
    ];
    await tick();
    expect(order).toEqual(['first-a', 'first-b']);
    gates.shift()!();
    await tick();
    expect(order[2]).toBe('player-d');
    while (gates.length || active) { gates.shift()?.(); await tick(); }
    await Promise.all(all);
    expect(peak).toBe(2);
  });

  it('never runs two jobs of one session at once and ages waiting jobs', async () => {
    let now = 0;
    const scheduler = new Scheduler(() => config({ maxConcurrent: 1, agingMs: 1_000 }), () => now);
    const order: string[] = [];
    const gates: Array<() => void> = [];
    const job = (name: string) => async () => { order.push(name); await new Promise<void>((r) => gates.push(r)); };
    void scheduler.schedule(1, 's', job('running'));
    void scheduler.schedule(2, 's', job('old-background'));
    await tick();
    now = 5_000; // old-background ages past newer, nominally more important work
    void scheduler.schedule(0, 's', job('new-player'));
    gates.shift()!();
    await tick();
    expect(order).toEqual(['running', 'old-background']);
  });
});

describe('SessionPool', () => {
  it('keeps one process for many calls and switches model and effort per call', async () => {
    const { factory, procs } = makeFactory((p) => `echo:${p}`);
    const pool = new SessionPool(factory, config(), quiet);
    const results = [];
    for (let i = 0; i < 5; i += 1) results.push(await pool.run(call('g:f', { model: i === 3 ? 'm-strat' : 'm-op' }), `hello ${i}`));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(procs).toHaveLength(1);
    expect(procs[0].turns).toHaveLength(5);
    expect(procs[0].options).toMatchObject({ model: 'm-op', systemPrompt: 'persona', tools: [], persistSession: true });
    expect(procs[0].models).toEqual(['m-strat', 'm-op']);
    pool.closeAll();
  });

  it('serialises turns of one session and bounds total concurrency', async () => {
    let active = 0;
    let peak = 0;
    const { factory, procs } = makeFactory(async () => { active += 1; peak = Math.max(peak, active); await tick(15); active -= 1; return 'ok'; });
    const pool = new SessionPool(factory, config({ maxConcurrent: 3 }), quiet);
    await Promise.all(Array.from({ length: 8 }, (_, i) => pool.run(call(`g:f${i % 4}`), `p${i}`)));
    expect(peak).toBeLessThanOrEqual(3);
    expect(procs).toHaveLength(4);
    pool.closeAll();
  });

  it('answers a call to a player-facing session before queued background work', async () => {
    const order: string[] = [];
    const { factory } = makeFactory(async (p) => { order.push(p); await tick(20); return 'ok'; });
    const pool = new SessionPool(factory, config({ maxConcurrent: 1 }), quiet);
    const all = [
      pool.run(call('s1', { priority: 2 }), 'bg-1'),
      pool.run(call('s2', { priority: 2 }), 'bg-2'),
      pool.run(call('s3', { priority: 0 }), 'player'),
    ];
    await Promise.all(all);
    expect(order).toEqual(['bg-1', 'player', 'bg-2']);
    pool.closeAll();
  });

  it('restarts a dead process with resume and keeps the conversation id', async () => {
    let n = 0;
    const { factory, procs } = makeFactory((_p, proc) => {
      n += 1;
      if (n === 2) { proc.die(); return new Promise(() => undefined); }
      return 'fine';
    });
    const pool = new SessionPool(factory, config(), quiet);
    expect((await pool.run(call('g:f'), 'one')).ok).toBe(true);
    const second = await pool.run(call('g:f'), 'two');
    expect(second).toEqual({ ok: true, value: 'fine' });
    expect(procs).toHaveLength(2);
    expect(procs[0].options.resume).toBeUndefined();
    expect(procs[1].options.resume).toBe('sess-1');
    pool.closeAll();
  });

  it('times out a hung turn by interrupting it, keeps the process, and serves the next call', async () => {
    let n = 0;
    const { factory, procs } = makeFactory(() => { n += 1; return n === 2 ? 'hang' : 'fine'; });
    const pool = new SessionPool(factory, config({ interruptGraceMs: 500 }), quiet);
    expect((await pool.run(call('g:f'), 'one')).ok).toBe(true);
    const slow = await pool.run(call('g:f', { timeoutMs: 40 }), 'two');
    expect(slow).toEqual({ ok: false, error: 'timeout' });
    const next = await pool.run(call('g:f'), 'three');
    expect(next).toEqual({ ok: true, value: 'fine' });
    expect(procs).toHaveLength(1);
    expect(procs[0].interrupted).toBe(1);
    expect(procs[0].closed).toBe(false);
    pool.closeAll();
  });

  it('reports an agent error result without restarting', async () => {
    const { factory, procs } = makeFactory(() => 'error');
    const pool = new SessionPool(factory, config(), quiet);
    expect(await pool.run(call('g:f'), 'x')).toEqual({ ok: false, error: 'agent_error' });
    expect(procs).toHaveLength(1);
    pool.closeAll();
  });

  it('parses structured replies, repairs once in the same session, and rejects what stays invalid', async () => {
    const schema = { type: 'object', properties: { launch: { type: 'boolean' } }, required: ['launch'], additionalProperties: false };
    const replies = ['not json at all', '```json\n{"launch": true}\n```'];
    const { factory, procs } = makeFactory(() => replies.shift() ?? 'still not json');
    const pool = new SessionPool(factory, config(), quiet);
    const repaired = await pool.runJson(call('g:f'), 'decide', schema);
    expect(repaired).toEqual({ ok: true, value: { launch: true } });
    expect(procs[0].turns[0]).toContain('JSON Schema');
    expect(procs[0].turns[1]).toContain('could not be used');
    const bad = await pool.runJson(call('g:f'), 'again', schema);
    expect(bad).toEqual({ ok: false, error: 'invalid_reply' });
    pool.closeAll();
  });

  it('shuts idle sessions down and resumes them on the next call', async () => {
    const { factory, procs } = makeFactory(() => 'ok');
    const pool = new SessionPool(factory, config({ idleMs: 1_000 }), quiet);
    await pool.run(call('g:f'), 'one');
    expect(pool.closeIdle(Date.now() + 500)).toBe(0);
    expect(pool.closeIdle(Date.now() + 5_000)).toBe(1);
    expect(procs[0].closed).toBe(true);
    await pool.run(call('g:f'), 'two');
    expect(procs).toHaveLength(2);
    expect(procs[1].options.resume).toBe('sess-1');
    pool.closeAll();
  });

  it('resets a game: stops its processes and starts clean afterwards', async () => {
    const { factory, procs } = makeFactory(() => 'ok');
    const pool = new SessionPool(factory, config(), quiet);
    await pool.run(call('g1:f'), 'one');
    await pool.run(call('g2:f'), 'one');
    expect(pool.resetGame((key) => key.startsWith('g1:'))).toBe(1);
    expect(procs[0].closed).toBe(true);
    expect(procs[1].closed).toBe(false);
    await pool.run(call('g1:f'), 'again');
    expect(procs).toHaveLength(3);
    expect(procs[2].options.resume).toBeUndefined();
    pool.closeAll();
  });

  it('closes the least recently used idle session when over the live cap', async () => {
    const { factory, procs } = makeFactory(() => 'ok');
    const pool = new SessionPool(factory, config({ maxLive: 2 }), quiet);
    await pool.run(call('a'), 'x');
    await tick(5);
    await pool.run(call('b'), 'x');
    await tick(5);
    await pool.run(call('c'), 'x');
    expect(procs.map((p) => p.closed)).toEqual([true, false, false]);
    pool.closeAll();
  });

  it('recycles a stateless lane after its turn budget', async () => {
    const { factory, procs } = makeFactory(() => 'ok');
    const pool = new SessionPool(factory, config(), quiet);
    const lane = { ...call('probe:g:0'), spec: { systemPrompt: 'probe', recycleAfterTurns: 2 } };
    for (let i = 0; i < 5; i += 1) await pool.run(lane, `p${i}`);
    expect(procs).toHaveLength(3);
    expect(procs[1].options.resume).toBeUndefined();
    pool.closeAll();
  });
});
