import { describe, expect, it } from 'vitest';
import { ENDPOINT_TIERS, TIER_DEFAULTS, describeTiers, resolveTier, tierForEndpoint } from '../../server/tiers.js';
import { validateAgainstSchema } from '../../server/schemaValidate.js';
import { CLIENT_TIMEOUT_MS, ENDPOINT_TIER } from '../../src/ai/agentStatus.js';

describe('tier router', () => {
  it('uses the spec defaults and per-family timeouts', () => {
    expect(resolveTier('reflex', 'gm', {})).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low', timeoutMs: 45_000 });
    expect(resolveTier('operational', 'gm', {})).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low', timeoutMs: 45_000 });
    expect(resolveTier('operational', 'agents', {})).toMatchObject({ timeoutMs: 90_000 });
    expect(resolveTier('strategic', 'agents', {})).toMatchObject({ model: 'claude-opus-5-5', effort: 'medium', timeoutMs: 120_000 });
  });

  it('maps endpoints to the specified tiers', () => {
    expect(tierForEndpoint('/api/gm/interpret-directive')).toBe('reflex');
    expect(tierForEndpoint('/api/agents/decide')).toBe('operational');
    expect(tierForEndpoint('/api/gm/respond-directive')).toBe('operational');
    expect(tierForEndpoint('/api/agents/launch-decision')).toBe('strategic');
    expect(tierForEndpoint('/api/gm/retrospective')).toBe('strategic');
    expect(tierForEndpoint('/api/llm')).toBeNull();
  });

  it('lets AGENT_TIER_* env vars override, taking precedence over legacy knobs', () => {
    const env = {
      AGENT_TIER_STRATEGIC_MODEL: 'claude-test',
      AGENT_TIER_STRATEGIC_EFFORT: 'high',
      AGENT_TIER_OPERATIONAL_MODEL: 'tier-model',
      AGENT_SERVER_MODEL: 'legacy-model',
    };
    expect(resolveTier('strategic', 'gm', env)).toMatchObject({ model: 'claude-test', effort: 'high' });
    expect(resolveTier('operational', 'agents', env).model).toBe('tier-model');
  });

  it('keeps the legacy env vars as operational fallbacks only', () => {
    const env = { AGENT_SERVER_MODEL: 'legacy-agent', GM_MODEL: 'legacy-gm', GM_EFFORT: 'medium', GM_TIMEOUT_MS: '9000' };
    expect(resolveTier('operational', 'agents', env).model).toBe('legacy-agent');
    expect(resolveTier('operational', 'gm', env)).toMatchObject({ model: 'legacy-gm', effort: 'medium', timeoutMs: 9000 });
    expect(resolveTier('reflex', 'gm', env).model).toBe(TIER_DEFAULTS.reflex.model);
  });

  it('ignores an invalid effort value', () => {
    expect(resolveTier('reflex', 'gm', { AGENT_TIER_REFLEX_EFFORT: 'turbo' }).effort).toBe('low');
  });

  it('reports the tier table for health', () => {
    const table = describeTiers({});
    expect(Object.keys(table)).toEqual(['reflex', 'operational', 'strategic']);
    expect(table.strategic.endpoints).toContain('/api/gm/adjudicate');
  });

  it('keeps the browser tier map in sync with the server', () => {
    for (const [path, tier] of Object.entries(ENDPOINT_TIERS)) {
      expect(ENDPOINT_TIER[path.replace('/api/', '')]).toBe(tier);
    }
    expect(Object.keys(ENDPOINT_TIER)).toHaveLength(Object.keys(ENDPOINT_TIERS).length);
    expect(CLIENT_TIMEOUT_MS.strategic.gm).toBeGreaterThan(120_000);
  });
});

describe('schema validation', () => {
  const schema = {
    type: 'object',
    properties: {
      ruling: { type: 'string' },
      effects: {
        type: 'array',
        items: {
          type: 'object',
          properties: { target: { type: 'string' }, stat: { type: 'string' }, delta: { type: 'number' } },
          required: ['target', 'stat', 'delta'],
          additionalProperties: false,
        },
      },
    },
    required: ['ruling', 'effects'],
    additionalProperties: false,
  } as const;

  it('accepts a conforming reply', () => {
    expect(validateAgainstSchema({ ruling: 'ok', effects: [{ target: 'cn_lab', stat: 'trust', delta: -2 }] }, schema)).toEqual([]);
  });

  it('reports missing, mistyped and unexpected fields', () => {
    const problems = validateAgainstSchema({ ruling: 3, effects: [{ target: 'x', delta: 'a', extra: 1 }], nope: true }, schema);
    expect(problems.join('\n')).toMatch(/ruling: expected string/);
    expect(problems.join('\n')).toMatch(/effects\[0\]\.stat: required/);
    expect(problems.join('\n')).toMatch(/effects\[0\]\.delta: expected number/);
    expect(problems.join('\n')).toMatch(/effects\[0\]\.extra: unexpected property/);
    expect(problems.join('\n')).toMatch(/\$\.nope: unexpected property/);
  });
});
