import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { BALANCE } from '../../src/core/constants.js';
import { ensureCampaignState } from '../../src/core/campaign.js';
import { getLaunchRisk } from '../../src/core/risk.js';
import { buildGameRules } from '../../server/gameRules.js';
import { ACTIONS } from '../../src/data/actions.js';
import { buildDecisionPrompt, validatePostureReply, askLaunchDecision, applyDecisionOutcome } from '../../src/ai/llmDecision.js';
import { buildLaunchPrompt, launchQuestion } from '../../src/ai/launchPrompt.js';
import { getAgentStatus, resetAgentStatus } from '../../src/ai/agentStatus.js';
import { makeGenerationComplete, openLaunchWindow } from '../helpers/launch.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const allowedFor = (state: ReturnType<typeof createInitialState>, id: string) =>
  ACTIONS.filter((a) => a.allowedFor.includes(state.factions[id].type) && (!a.factionSpecific || a.factionSpecific === id) && a.id !== 'deploy_agi' && a.id !== 'form_alliance');

describe('rules text agents are told', () => {
  const rules = buildGameRules();

  it('states the current rules from BALANCE and none of the old ones', () => {
    expect(rules).toContain(`${BALANCE.posture.inertia} points`);
    expect(rules).toContain('research_capabilities and research_safety are sprints');
    expect(rules).toContain(`${BALANCE.research.sprint.capitalCost} capital`);
    expect(rules).toContain('catastrophe');
    expect(rules).toMatch(/band/);
    expect(rules).toContain('share_safety');
    expect(rules).toContain('injunction');
    expect(rules).toContain('sabotage');
    expect(rules).toContain('export_controls');
    expect(rules).toContain('state_mobilization');
    expect(rules).toContain('governed transition');
    expect(rules).not.toMatch(/safety >= 80/);
    expect(rules).not.toMatch(/global safety >= 70/);
    expect(rules).not.toMatch(/deploying SAFE AGI/i);
  });
});

describe('decide prompt', () => {
  it('carries posture, research, the launch band and window moves, and no thresholds or true risk', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 50);
    const prompt = buildDecisionPrompt(state, 'us_lab_a', allowedFor(state, 'us_lab_a'));
    const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
    expect(payload.safetyThresholds).toBeUndefined();
    expect(prompt).not.toContain('safety thresholds');
    expect(payload.posture.pointsYouMayStillMove).toBeLessThanOrEqual(BALANCE.posture.inertia);
    expect(payload.research.capability).toBeDefined();
    expect(payload.launchRisk.launchRiskBand).toMatch(/^\d+–\d+%$/);
    expect(payload.deploymentWindow.legalWindowMoves).toEqual([]);
    expect(payload.outputFormat).toContain('"posture"');
    // launching is its own question
    expect(payload.actionReference.some((a: { id: string }) => a.id === 'deploy_agi')).toBe(false);
    expect(payload.actionReference.some((a: { id: string }) => ['share_safety', 'injunction', 'sabotage'].includes(a.id))).toBe(false);
    // the hidden true value must not leak: only the band is present
    const point = getLaunchRisk(state, 'us_lab_a').point;
    expect(prompt).not.toContain(`"point"`);
    expect(prompt).not.toContain(String(point));
  });

  it('lists legal window moves with targets while a rival window is open', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_b', 40);
    openLaunchWindow(state, 'us_lab_b');
    state.factions.us_gov.resources.influence = 80;
    ensureCampaignState(state).factions.us_lab_b.deployment!.launchTurn = state.turn + 2;
    const prompt = buildDecisionPrompt(state, 'us_gov', allowedFor(state, 'us_gov'));
    const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
    expect(payload.deploymentWindow.openWindows[0].labId).toBe('us_lab_b');
    expect(payload.deploymentWindow.legalWindowMoves).toContainEqual({ actionId: 'injunction', targetFactionId: 'us_lab_b' });
    expect(payload.governance.licenseTerms.breachedIfLaunchBandMidpointAbove).toBe('15%');
    expect(payload.governance.control.quartersNeeded).toBe(BALANCE.government.controlQuarters);
  });
});

describe('posture reply validation', () => {
  it('accepts a missing posture and three integers summing to 100', () => {
    expect(validatePostureReply({ actions: [] })).toEqual({ ok: true, value: null });
    expect(validatePostureReply({ posture: { capability: 30, safety: 55, products: 15 } })).toEqual({ ok: true, value: { capability: 30, safety: 55, products: 15 } });
  });

  it('rejects wrong sums, fractions and missing keys with a message fit to send back', () => {
    const bad = [
      { posture: { capability: 30, safety: 55, products: 20 } },
      { posture: { capability: 30.5, safety: 54.5, products: 15 } },
      { posture: { capability: 50, safety: 50 } },
      { posture: 'more safety' },
    ];
    for (const reply of bad) {
      const result = validatePostureReply(reply);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.message).toMatch(/posture/);
    }
  });

  it('applies a posture through setPosture, which cuts a move beyond the inertia limit back', () => {
    const state = createInitialState();
    applyDecisionOutcome(state, 'us_lab_a', { posture: { capability: 0, safety: 100, products: 0 } });
    const posture = state.factions.us_lab_a.posture;
    expect(posture.capability + posture.safety + posture.products).toBe(100);
    expect(posture.safety - state.factions.us_lab_a.postureBase.safety).toBeLessThanOrEqual(BALANCE.posture.inertia);
    expect(posture.safety).toBeGreaterThan(state.factions.us_lab_a.postureBase.safety);
  });
});

describe('launch question', () => {
  it('applies to a lab with the breakthrough: announce first, launch once the window opens, nothing mid-window', () => {
    const state = createInitialState();
    expect(launchQuestion(state, 'us_lab_a')).toBeNull();
    makeGenerationComplete(state, 'us_lab_a', 70);
    expect(launchQuestion(state, 'us_lab_a')).toBe('announce');
    ensureCampaignState(state).factions.us_lab_a.deployment = { announcedTurn: state.turn, launchTurn: state.turn + 2, status: 'preparing' };
    expect(launchQuestion(state, 'us_lab_a')).toBeNull();
    openLaunchWindow(state, 'us_lab_a');
    expect(launchQuestion(state, 'us_lab_a')).toBe('launch');
    expect(launchQuestion(state, 'us_gov')).toBeNull();
  });

  it('shows the band, the outcomes, the stance and the rivals, never the true risk', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_b', 60);
    const prompt = buildLaunchPrompt(state, 'us_lab_b', 'announce');
    expect(prompt).toMatch(/launchRiskBand/);
    expect(prompt).toMatch(/catastrophe/);
    expect(prompt).toMatch(/containedFailure/);
    expect(prompt).toMatch(/persona/);
    expect(prompt).toMatch(/rivals/);
    expect(prompt).not.toContain(String(getLaunchRisk(state, 'us_lab_b').point));
  });
});

describe('askLaunchDecision', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => resetAgentStatus());
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  const readyState = () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 80);
    return state;
  };

  it('returns the agent decision', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(json({ output: { launch: true, reasoning: 'Band is low.' } })) as typeof fetch;
    expect(await askLaunchDecision(readyState(), 'us_lab_a')).toEqual({ launch: true, reasoning: 'Band is low.' });
  });

  it('does not ask when the lab cannot launch', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    expect(await askLaunchDecision(createInitialState(), 'us_lab_a')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries once, then holds and records the failure in agent status', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED'));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const result = await askLaunchDecision(readyState(), 'us_lab_a');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ launch: false, failed: true });
    const status = getAgentStatus().strategic;
    expect(status.lastFailureKind).toBe('unavailable');
    expect(status.lastFailureReason).toMatch(/No launch this quarter/);
  });

  it('succeeds on the retry', async () => {
    globalThis.fetch = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(json({ output: { launch: false, reasoning: 'Hold.' } })) as typeof fetch;
    expect(await askLaunchDecision(readyState(), 'us_lab_a')).toEqual({ launch: false, reasoning: 'Hold.' });
  });
});
