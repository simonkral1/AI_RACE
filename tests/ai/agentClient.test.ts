import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentInvalidReplyError,
  AgentUnavailableError,
  agentDecide,
  agentLaunchDecision,
  agentCrisisResponse,
  agentProbe,
  getAgentStatus,
} from '../../src/ai/agentClient.js';
import { gmAdjudicate, gmAsk, gmRetrospective } from '../../src/ai/gmClient.js';
import { resetAgentStatus } from '../../src/ai/agentStatus.js';
import { buildRepairPrompt, requestWithRepair } from '../../src/ai/agentRepair.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('agent clients', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => resetAgentStatus());
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('posts probes to named reflex endpoints', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ content: ' hello ' }));
    globalThis.fetch = fetchMock as typeof fetch;
    expect(await agentProbe('dialogue', 'p')).toBe('hello');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/agents/probe/dialogue');
  });
});

describe('requestWithRepair', () => {
  const validate = (raw: { n: number }) => (raw.n > 0 ? { ok: true as const, value: raw.n } : { ok: false as const, message: 'n must be positive' });

  it('returns the first valid reply without a second call', async () => {
    const call = vi.fn().mockResolvedValue({ n: 2 });
    expect(await requestWithRepair(call, validate)).toBe(2);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('sends the validation message back once and accepts a corrected reply', async () => {
    const call = vi.fn().mockResolvedValueOnce({ n: 0 }).mockResolvedValueOnce({ n: 5 });
    expect(await requestWithRepair(call, validate)).toBe(5);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[0][0]).toBeUndefined();
    expect(call.mock.calls[1][0]).toBe(buildRepairPrompt('n must be positive'));
    expect(call.mock.calls[1][0]).toContain('n must be positive');
  });

  it('gives up after one repair and records the invalid reply', async () => {
    resetAgentStatus();
    const call = vi.fn().mockResolvedValue({ n: 0 });
    expect(await requestWithRepair(call, validate, { tier: 'operational', endpoint: 'agents/decide' })).toBeNull();
    expect(call).toHaveBeenCalledTimes(2);
    expect(getAgentStatus().operational.lastFailureKind).toBe('invalid');
  });

  it('does not repair when the agent is unavailable', async () => {
    const call = vi.fn().mockResolvedValue(null);
    expect(await requestWithRepair(call, validate)).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });
});
