/**
 * G1b: agents decide everything a player sees: offer replies, research choices, and a pause (not a script)
 * when an agent fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { AGREEMENT_TERMS, ensureCampaignState, proposeAgreement, respondToAgreement } from '../../src/core/campaign.js';
import { getLaunchRisk } from '../../src/core/risk.js';
import { chooseResearch, getCurrentProject } from '../../src/core/researchChoice.js';
import { buildDecisionPrompt, applyDecisionOutcome, type DecisionOutcome } from '../../src/ai/llmDecision.js';
import { decideActions } from '../../src/ai/decideActions.js';
import { applyResearchChoices, researchChoicesSection, validateResearchReply } from '../../src/ai/researchChoices.js';
import { buildAgreementConsentPrompt, requestAgreementConsent } from '../../src/ai/offerConsent.js';
import { AgentStepFailure, runAgentStep, type WaitChoice } from '../../src/ai/agentRetry.js';
import { negotiateForFaction, requestAllianceConsent } from '../../src/ai/negotiation.js';
import { resetAgentStatus } from '../../src/ai/agentStatus.js';
import { ACTIONS } from '../../src/data/actions.js';
import { mulberry32 } from '../../src/core/utils.js';
import { LAB_MILESTONE_TECHS } from '../helpers/launch.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const allowedFor = (state: ReturnType<typeof createInitialState>, id: string) =>
  ACTIONS.filter((a) => a.allowedFor.includes(state.factions[id].type) && (!a.factionSpecific || a.factionSpecific === id) && a.id !== 'deploy_agi' && a.id !== 'form_alliance');

/** A lab with its first milestone, so forks are open. */
const labWithFoundation = () => {
  const state = createInitialState();
  state.factions.us_lab_a.unlockedTechs.add(LAB_MILESTONE_TECHS[0]);
  state.factions.us_lab_b.unlockedTechs.add(LAB_MILESTONE_TECHS[0]);
  return state;
};

describe('research choices in the decide prompt', () => {
  it('lists each idle track with summary, tradeoff, cost and ETA, and says a fork closes its siblings and is public', () => {
    const state = labWithFoundation();
    const prompt = buildDecisionPrompt(state, 'us_lab_a', allowedFor(state, 'us_lab_a'));
    const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
    const section = payload.researchChoices;
    expect(section.idleTracks).toContain('capability');
    const options = section.choices.capability as Array<Record<string, unknown>>;
    const ids = options.map((o) => o.id);
    expect(ids).toEqual(expect.arrayContaining(['cap_scale', 'cap_agents', 'cap_reasoning']));
    const agents = options.find((o) => o.id === 'cap_agents')!;
    expect(agents.summary).toEqual(expect.any(String));
    expect(agents.tradeoff).toEqual(expect.any(String));
    expect(agents.cost).toBe(60);
    expect(agents).toHaveProperty('etaQuarters');
    expect(agents.closesTheOtherOptionsForTheCampaign).toBe(true);
    expect(agents.publicOnceChosen).toBe(true);
    expect(section.rule).toMatch(/closes its sibling options/);
    expect(section.rule).toMatch(/public/);
    expect(payload.outputFormat).toContain('"research"');
    expect(payload.constraints.researchRule).toMatch(/idle/);
  });

  it('shows rivals\' public commitments and leaves a busy track out of the choices', () => {
    const state = labWithFoundation();
    expect(chooseResearch(state, 'us_lab_b', 'cap_agents').ok).toBe(true);
    // completing a fork records it as public; simulate the record the engine writes
    ensureCampaignState(state).factions.us_lab_b.publicResearch.push({ betId: 'cap_agents', turn: state.turn });
    expect(chooseResearch(state, 'us_lab_a', 'cap_reasoning').ok).toBe(true);
    const section = researchChoicesSection(state, 'us_lab_a').researchChoices as {
      choices: Record<string, unknown>; runningProjects: Record<string, { betId: string }>; rivalsPublicCommitments: Array<{ factionId: string; commitments: Array<{ betId: string }> }>;
    };
    expect(section.choices.capability).toBeUndefined();
    expect(section.runningProjects.capability.betId).toBe('cap_reasoning');
    expect(section.rivalsPublicCommitments).toEqual([expect.objectContaining({ factionId: 'us_lab_b', commitments: [expect.objectContaining({ betId: 'cap_agents' })] })]);
  });

  it('never puts the true launch risk in the prompt', () => {
    const state = labWithFoundation();
    const prompt = buildDecisionPrompt(state, 'us_lab_a', allowedFor(state, 'us_lab_a'));
    expect(prompt).not.toContain('"point"');
    expect(prompt).not.toContain(String(getLaunchRisk(state, 'us_lab_a').point.toFixed(4)));
  });
});

describe('research reply validation and application', () => {
  it('accepts a missing field and a startable bet on an idle track', () => {
    const state = labWithFoundation();
    expect(validateResearchReply({ actions: [] }, state, 'us_lab_a')).toEqual({ ok: true, value: null });
    expect(validateResearchReply({ research: { capability: 'cap_scale' } }, state, 'us_lab_a')).toEqual({ ok: true, value: { capability: 'cap_scale' } });
  });

  it('rejects unknown ids, the wrong track, a busy track, closed forks and bets whose prerequisites are missing', () => {
    const state = labWithFoundation();
    const reasons = (research: unknown) => {
      const result = validateResearchReply({ research }, state, 'us_lab_a');
      return result.ok ? '' : result.message;
    };
    expect(reasons({ capability: 'cap_nonsense' })).toMatch(/not a research bet id/);
    expect(reasons({ capability: 'safe_interp_1' })).toMatch(/safety bet, not a capability one/);
    expect(reasons({ capability: 'cap_closed_loop' })).toMatch(/cannot start/); // needs the Reliable agent milestone first
    expect(reasons({ safety: 'safe_interp_2' })).toMatch(/cannot start/); // level II before level I
    expect(reasons({ speed: 'cap_scale' })).toMatch(/tracks are/);
    expect(reasons('cap_scale')).toMatch(/must be/);
    expect(chooseResearch(state, 'us_lab_a', 'cap_scale').ok).toBe(true);
    expect(reasons({ capability: 'cap_agents' })).toMatch(/already working on/);
    // once Scale is owned its siblings are closed
    state.factions.us_lab_a.researchProjects = {};
    state.factions.us_lab_a.unlockedTechs.add('cap_scale');
    expect(reasons({ capability: 'cap_agents' })).toMatch(/Closed/);
  });

  it('applies through chooseResearch and drops what the engine refuses; an omitted track stays idle', () => {
    const state = labWithFoundation();
    const started = applyResearchChoices(state, 'us_lab_a', { capability: 'cap_agents', safety: 'cap_scale' });
    expect(started).toEqual(['cap_agents']);
    expect(getCurrentProject(state, 'us_lab_a', 'capability')?.betId).toBe('cap_agents');
    expect(getCurrentProject(state, 'us_lab_a', 'safety')).toBeNull();
    const outcome: DecisionOutcome = { research: { safety: 'safe_interp_1' } };
    applyDecisionOutcome(state, 'us_lab_a', outcome);
    expect(getCurrentProject(state, 'us_lab_a', 'safety')?.betId).toBe('safe_interp_1');
  });
});

describe('decide through the agent (strict, the player build)', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => resetAgentStatus());
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  const reply = (output: unknown) => vi.fn().mockResolvedValue(json({ output })) as typeof fetch;

  it('returns the agent\'s research choice in the outcome and starts nothing for a track it leaves out', async () => {
    const state = labWithFoundation();
    globalThis.fetch = reply({ actions: [{ actionId: 'policy', openness: 'open' }], research: { capability: 'cap_scale' } });
    const outcome: DecisionOutcome = {};
    const actions = await decideActions(state, 'us_lab_a', mulberry32(1), { outcome, strict: true });
    expect(actions.length).toBeGreaterThan(0);
    expect(outcome.research).toEqual({ capability: 'cap_scale' });
    applyDecisionOutcome(state, 'us_lab_a', outcome);
    expect(getCurrentProject(state, 'us_lab_a', 'capability')?.betId).toBe('cap_scale');
    expect(getCurrentProject(state, 'us_lab_a', 'safety')).toBeNull();
  });

  it('leaves both tracks idle when the reply carries no research (the scripted policy does not fill them)', async () => {
    const state = labWithFoundation();
    globalThis.fetch = reply({ actions: [{ actionId: 'policy', openness: 'open' }] });
    const outcome: DecisionOutcome = {};
    await decideActions(state, 'us_lab_a', mulberry32(1), { outcome, strict: true });
    applyDecisionOutcome(state, 'us_lab_a', outcome);
    expect(getCurrentProject(state, 'us_lab_a', 'capability')).toBeNull();
    expect(getCurrentProject(state, 'us_lab_a', 'safety')).toBeNull();
  });

  it('repairs an invalid research choice once, then uses the corrected reply', async () => {
    const state = labWithFoundation();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ output: { actions: [{ actionId: 'policy', openness: 'open' }], research: { capability: 'cap_closed_loop' } } }))
      .mockResolvedValueOnce(json({ output: { actions: [{ actionId: 'policy', openness: 'open' }], research: { capability: 'cap_agents' } } }));
    globalThis.fetch = fetchMock as typeof fetch;
    const outcome: DecisionOutcome = {};
    await decideActions(state, 'us_lab_a', mulberry32(1), { outcome, strict: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const repairBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string);
    expect(repairBody.prompt).toMatch(/cannot start/);
    expect(outcome.research).toEqual({ capability: 'cap_agents' });
  });

  it('throws instead of falling back to the scripted planner when the agent is unreachable', async () => {
    const state = labWithFoundation();
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')) as typeof fetch;
    await expect(decideActions(state, 'us_lab_a', mulberry32(1), { outcome: {}, strict: true })).rejects.toBeInstanceOf(AgentStepFailure);
    // and nothing was started by a script
    expect(getCurrentProject(state, 'us_lab_a', 'capability')).toBeNull();
  });

  it('is unchanged without strict: the scripted planner and research policy cover a missing agent', async () => {
    const state = labWithFoundation();
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('down')) as typeof fetch;
    const actions = await decideActions(state, 'us_lab_a', mulberry32(1), { outcome: {} });
    expect(actions.length).toBeGreaterThan(0);
    expect(getCurrentProject(state, 'us_lab_a', 'capability')).not.toBeNull();
  });
});

describe('player agreement offers are answered by the faction\'s agent', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => resetAgentStatus());
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  const offerState = () => {
    const state = createInitialState();
    const offer = proposeAgreement(state, 'us_lab_a', 'us_lab_b', 'joint_evaluation')!;
    return { state, offer };
  };

  it('sends the written terms, the faction\'s situation and the conversation, and no true risk', () => {
    const { state, offer } = offerState();
    const prompt = buildAgreementConsentPrompt(state, offer, [
      { role: 'user', content: 'Let us run a joint evaluation.' },
      { role: 'assistant', content: 'Tell me what you would share.' },
    ]);
    const payload = JSON.parse(prompt);
    expect(payload.proposal.writtenTerms).toBe(AGREEMENT_TERMS.joint_evaluation);
    expect(payload.proposal.from.id).toBe('us_lab_a');
    expect(payload.yourSituation.you.id).toBe('us_lab_b');
    expect(payload.yourSituation).toHaveProperty('bilateralTrustWithProposer');
    expect(payload.yourSituation).toHaveProperty('yourLaunchRisk');
    expect(payload.conversationSoFar).toEqual([
      { speaker: 'OpenBrain', said: 'Let us run a joint evaluation.' },
      { speaker: 'Nexus Labs', said: 'Tell me what you would share.' },
    ]);
    expect(prompt).not.toContain('"point"');
    expect(prompt).not.toMatch(/shouldAccept/i);
  });

  it('forms the agreement only on accept: the faction\'s reply is returned and the offer stays offered until applied', async () => {
    const { state, offer } = offerState();
    globalThis.fetch = vi.fn().mockResolvedValue(json({ output: { accept: false, reply: 'Not while you hold back your evaluations.' } })) as typeof fetch;
    const declined = await requestAgreementConsent(state, offer, []);
    expect(declined).toEqual({ accept: false, reply: 'Not while you hold back your evaluations.' });
    expect(ensureCampaignState(state).agreements.find((a) => a.id === offer.id)?.status).toBe('offered');
    respondToAgreement(state, offer.id, 'us_lab_b', declined.accept);
    expect(ensureCampaignState(state).agreements.find((a) => a.id === offer.id)?.status).toBe('declined');

    const second = proposeAgreement(state, 'us_lab_a', 'us_lab_b', 'deployment_pause')!;
    globalThis.fetch = vi.fn().mockResolvedValue(json({ output: { accept: true, reply: 'Agreed. We will pause.' } })) as typeof fetch;
    const accepted = await requestAgreementConsent(state, second, []);
    expect(accepted.accept).toBe(true);
    respondToAgreement(state, second.id, 'us_lab_b', accepted.accept);
    expect(ensureCampaignState(state).agreements.find((a) => a.id === second.id)?.status).toBe('active');
  });

  it('throws AgentStepFailure when the agent does not answer, so the thread can show Retry', async () => {
    const { state, offer } = offerState();
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('timeout')) as typeof fetch;
    await expect(requestAgreementConsent(state, offer, [])).rejects.toBeInstanceOf(AgentStepFailure);
    globalThis.fetch = vi.fn().mockResolvedValue(json({ output: { accept: true, reply: '   ' } })) as typeof fetch;
    await expect(requestAgreementConsent(state, offer, [])).rejects.toBeInstanceOf(AgentStepFailure);
  });
});

describe('strict negotiation and consent', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => resetAgentStatus());
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it('negotiation throws when strict and the agent is down; otherwise the deterministic exchange stands', async () => {
    const state = createInitialState();
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('down')) as typeof fetch;
    await expect(negotiateForFaction(state, 'us_lab_b', true)).rejects.toBeInstanceOf(AgentStepFailure);
    expect(await negotiateForFaction(state, 'us_lab_b')).not.toBeNull();
  });

  it('alliance consent throws when strict and the agent is down', async () => {
    const state = createInitialState();
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('down')) as typeof fetch;
    await expect(requestAllianceConsent(state, 'us_lab_a', 'us_lab_b', 'ally?', true)).rejects.toBeInstanceOf(AgentStepFailure);
    expect((await requestAllianceConsent(state, 'us_lab_a', 'us_lab_b', 'ally?')).reply).toMatch(/Nexus Labs/);
  });
});

describe('pause and retry state machine', () => {
  const failing = (times: number, value = 'ok') => {
    let calls = 0;
    const attempt = vi.fn(async () => {
      calls += 1;
      if (calls <= times) throw new AgentStepFailure(`failure ${calls}`);
      return value;
    });
    return attempt;
  };

  it('succeeds without pausing when the first call works', async () => {
    const onWait = vi.fn<(info: { reason: string; attempts: number }) => Promise<WaitChoice>>();
    const result = await runAgentStep({ attempt: failing(0), onWait });
    expect(result).toEqual({ status: 'ok', value: 'ok', attempts: 1 });
    expect(onWait).not.toHaveBeenCalled();
  });

  it('retries once on its own before it pauses', async () => {
    const onWait = vi.fn<(info: { reason: string; attempts: number }) => Promise<WaitChoice>>();
    const result = await runAgentStep({ attempt: failing(1), onWait });
    expect(result).toEqual({ status: 'ok', value: 'ok', attempts: 2 });
    expect(onWait).not.toHaveBeenCalled();
  });

  it('pauses after the automatic tries fail, and Retry makes one more attempt', async () => {
    const attempt = failing(2);
    const onWait = vi.fn(async (): Promise<WaitChoice> => 'retry');
    const result = await runAgentStep({ attempt, onWait });
    expect(onWait).toHaveBeenCalledTimes(1);
    expect(onWait).toHaveBeenCalledWith({ reason: 'failure 2', attempts: 2 });
    expect(result).toEqual({ status: 'ok', value: 'ok', attempts: 3 });
  });

  it('shows the pause again after a failed Retry', async () => {
    const attempt = failing(3);
    const onWait = vi.fn(async (): Promise<WaitChoice> => 'retry');
    const result = await runAgentStep({ attempt, onWait });
    expect(onWait).toHaveBeenCalledTimes(2);
    expect(result.status).toBe('ok');
    expect(attempt).toHaveBeenCalledTimes(4);
  });

  it('"continue without them" skips the step and reports why; nothing else is called', async () => {
    const attempt = failing(10);
    const result = await runAgentStep({ attempt, onWait: async () => 'skip' });
    expect(result).toEqual({ status: 'skipped', reason: 'failure 2', attempts: 2 });
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('does not swallow programming errors', async () => {
    await expect(runAgentStep({ attempt: async () => { throw new TypeError('bug'); }, onWait: async () => 'skip' })).rejects.toBeInstanceOf(TypeError);
  });
});
