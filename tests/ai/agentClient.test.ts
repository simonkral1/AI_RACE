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

  it('keeps null-on-failure for established callers but records the failure per tier', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')) as typeof fetch;
    expect(await agentDecide('us_lab_a', 'p')).toBeNull();
    expect(await gmAsk('q')).toBeNull();
    const status = getAgentStatus();
    expect(status.operational.lastFailureKind).toBe('unavailable');
    expect(status.operational.lastFailureReason).toMatch(/ECONNREFUSED/);
    expect(status.operational.lastSuccessAt).toBeNull();
  });

  it('records success and returns the output', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(json({ output: { actions: [] } })) as typeof fetch;
    expect(await agentDecide('us_lab_a', 'p')).toEqual({ actions: [] });
    expect(getAgentStatus().operational.lastSuccessAt).not.toBeNull();
  });

  it('treats a server-reported timeout as unavailable and HTTP errors as unavailable', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(json({ output: null, error: 'timeout' })) as typeof fetch;
    await expect(agentLaunchDecision('us_lab_a', 'p')).rejects.toBeInstanceOf(AgentUnavailableError);
    globalThis.fetch = vi.fn().mockResolvedValue(json({ error: 'x' }, 500)) as typeof fetch;
    await expect(agentCrisisResponse('us_lab_a', 'p')).rejects.toBeInstanceOf(AgentUnavailableError);
    expect(getAgentStatus().strategic.lastFailureKind).toBe('unavailable');
  });

  it('distinguishes an invalid reply from an unavailable agent', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(json({ output: { launch: 'yes' } })) as typeof fetch;
    await expect(agentLaunchDecision('us_lab_a', 'p')).rejects.toBeInstanceOf(AgentInvalidReplyError);
    globalThis.fetch = vi.fn().mockResolvedValue(json({ output: null, error: 'invalid_reply' })) as typeof fetch;
    await expect(agentCrisisResponse('us_lab_a', 'p')).rejects.toBeInstanceOf(AgentInvalidReplyError);
    expect(getAgentStatus().strategic.lastFailureKind).toBe('invalid');
  });

  it('returns typed strategic results', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(json({ output: { launch: true, reasoning: ' safe enough ' } }))
      .mockResolvedValueOnce(json({ output: { move: 'warn', targetFactionId: 'cn_lab', message: 'Back off.' } })) as typeof fetch;
    expect(await agentLaunchDecision('us_lab_a', 'p')).toEqual({ launch: true, reasoning: 'safe enough' });
    expect(await agentCrisisResponse('us_gov', 'p')).toEqual({ move: 'warn', targetFactionId: 'cn_lab', message: 'Back off.' });
  });

  it('types the strategic GM endpoints', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(json({ output: { ruling: 'Granted.', effects: [{ target: 'cn_lab', stat: 'trust', delta: -3 }] } }))
      .mockResolvedValueOnce(json({ output: { content: 'The long view.' }, content: 'The long view.' }))
      .mockResolvedValueOnce(json({ output: { ruling: '', effects: [] } })) as typeof fetch;
    expect(await gmAdjudicate('p')).toEqual({ ruling: 'Granted.', effects: [{ target: 'cn_lab', stat: 'trust', delta: -3 }] });
    expect(await gmRetrospective('p')).toBe('The long view.');
    await expect(gmAdjudicate('p')).rejects.toBeInstanceOf(AgentInvalidReplyError);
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
