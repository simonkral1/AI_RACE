import { describe, expect, it } from 'vitest';
import { ACTIONS } from '../../src/data/actions.js';
import { SAFETY_THRESHOLDS } from '../../src/core/constants.js';
import { createInitialState } from '../../src/core/state.js';
import { normalizeChoices, validateDecisionReply } from '../../src/ai/llmDecision.js';

const actionIds = (...ids: string[]): Set<string> => new Set(ids);

describe('LLM action normalization', () => {
  it('rejects another faction’s special ability and retains valid lab actions', () => {
    const state = createInitialState();
    const choices = normalizeChoices(
      {
        actions: [
          { actionId: 'move_fast', openness: 'secret' },
          { actionId: 'open_research', openness: 'open' },
        ],
      },
      actionIds('move_fast', 'open_research', 'research_capabilities'),
      'us_lab_a',
      state,
    );

    expect(choices[0]).toMatchObject({ actionId: 'open_research', openness: 'open' });
    expect(choices.some((choice) => choice.actionId === 'move_fast')).toBe(false);
  });

  it('requires government special actions to target a lab', () => {
    const state = createInitialState();
    const choices = normalizeChoices(
      {
        actions: [
          { actionId: 'executive_order', openness: 'open', targetFactionId: 'cn_gov' },
          { actionId: 'executive_order', openness: 'open', targetFactionId: 'cn_lab' },
        ],
      },
      actionIds('executive_order', 'policy'),
      'us_gov',
      state,
    );

    expect(choices[0]).toMatchObject({ actionId: 'executive_order', targetFactionId: 'cn_lab' });
    expect(choices.some((choice) => choice.targetFactionId === 'cn_gov')).toBe(false);
  });

  it('rejects AGI deployment until the canonical safety gates and breakthrough are present', () => {
    const state = createInitialState();
    const allowed = actionIds('deploy_agi', 'research_capabilities');
    const lab = state.factions.us_lab_a;
    lab.canDeployAgi = true;
    lab.safetyScore = SAFETY_THRESHOLDS.faction - 1;
    state.globalSafety = SAFETY_THRESHOLDS.global + 1;

    const unsafe = normalizeChoices(
      { actions: [{ actionId: 'deploy_agi', openness: 'open' }] },
      allowed,
      lab.id,
      state,
    );
    expect(unsafe.some((choice) => choice.actionId === 'deploy_agi')).toBe(false);

    lab.safetyScore = SAFETY_THRESHOLDS.faction;
    const safe = normalizeChoices(
      { actions: [{ actionId: 'deploy_agi', openness: 'open' }] },
      allowed,
      lab.id,
      state,
    );
    expect(safe[0].actionId).toBe('deploy_agi');
  });

  it('keeps form_alliance unavailable to the LLM decision path', () => {
    const state = createInitialState();
    const choices = normalizeChoices(
      { actions: [{ actionId: 'form_alliance', openness: 'open', targetFactionId: 'cn_lab' }] },
      actionIds('form_alliance', 'research_capabilities'),
      'us_lab_a',
      state,
    );

    expect(choices.some((choice) => choice.actionId === 'form_alliance')).toBe(false);
    expect(ACTIONS.some((action) => action.id === 'form_alliance')).toBe(true);
  });
});

describe('LLM decision validation (repair trigger)', () => {
  const allowed = actionIds('build_compute', 'research_capabilities', 'espionage', 'deploy_agi');

  it('accepts a legal plan', () => {
    const state = createInitialState();
    const result = validateDecisionReply(
      { actions: [{ actionId: 'research_capabilities', openness: 'open' }] },
      allowed, 'us_lab_a', state,
    );
    expect(result.ok).toBe(true);
  });

  it('rejects an action outside the available set with a message naming it', () => {
    const state = createInitialState();
    const result = validateDecisionReply({ actions: [{ actionId: 'teleport', openness: 'open' }] }, allowed, 'us_lab_a', state);
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.message).toMatch(/teleport/);
  });

  it('rejects a missing target using the engine rule text', () => {
    const state = createInitialState();
    const result = validateDecisionReply({ actions: [{ actionId: 'espionage', openness: 'secret' }] }, allowed, 'us_lab_a', state);
    expect(!result.ok && result.message).toMatch(/target/i);
  });

  it('rejects an unaffordable action', () => {
    const state = createInitialState();
    state.factions.us_lab_a.resources.capital = 0;
    const result = validateDecisionReply({ actions: [{ actionId: 'build_compute', openness: 'open' }] }, allowed, 'us_lab_a', state);
    expect(!result.ok && result.message).toMatch(/Insufficient/);
  });

  it('rejects a reply that is not an actions list', () => {
    const state = createInitialState();
    expect(validateDecisionReply({ foo: 1 }, allowed, 'us_lab_a', state).ok).toBe(false);
    expect(validateDecisionReply(null, allowed, 'us_lab_a', state).ok).toBe(false);
  });
});
