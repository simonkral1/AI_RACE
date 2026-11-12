/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { getLaunchRisk } from '../../src/core/risk.js';
import { ensureCampaignState } from '../../src/core/campaign.js';
import { mulberry32 } from '../../src/core/utils.js';
import { resolveQuarterByRuling, type Effect, type Intent, type QuarterRuling, type Ruling } from '../../src/core/adjudication/index.js';
import { buildChiefOfStaffRequest, buildIntentPrompt, buildRulingPrompt, isQuietQuarter } from '../../src/ai/rulingPrompts.js';
import { requestQuarterRuling, composePlayerIntent } from '../../src/ai/rulingFlow.js';
import { validateIntentReply } from '../../src/ai/intents.js';
import { validateCosReply } from '../../src/ai/chiefOfStaff.js';
import { buildBrief } from '../../src/ui/rail/briefModel.js';
import { buildChiefOfStaffPrompt, buildGamemasterRulingPrompt } from '../../server/rulingPrompts.js';
import { resetAgentStatus } from '../../src/ai/agentStatus.js';

const fresh = () => createInitialState();
const ruling = (state: ReturnType<typeof fresh>, over: Record<string, Partial<Ruling>> = {}, extra: Partial<QuarterRuling> = {}): QuarterRuling => ({
  rulings: Object.keys(state.factions).map((factionId) => ({ factionId, intentSummary: 'Carry on.', verdict: 'succeeded' as const, narrative: 'Nothing unusual happened.', effects: [], checks: [], ...over[factionId] })),
  worldEffects: [], situationChanges: [], ...extra,
});
const intents = (state: ReturnType<typeof fresh>): Intent[] => Object.keys(state.factions).map((factionId) => ({ factionId, text: `${factionId} intends something.`, turn: state.turn }));

afterEach(() => { vi.unstubAllGlobals(); resetAgentStatus(); });

describe('what the prompts may contain', () => {
  it('never carries the hidden true launch risk or the risk bias, for the gamemaster or for any faction', () => {
    const state = fresh();
    for (const id of ['us_lab_a', 'us_lab_b', 'cn_lab']) ensureCampaignState(state).factions[id].riskBias = 0.8123456;
    const prompts = [buildRulingPrompt(state, intents(state)), ...Object.keys(state.factions).map((id) => buildIntentPrompt(state, id)), buildChiefOfStaffRequest(state, 'us_lab_a', ['Do a thing.'])];
    for (const id of ['us_lab_a', 'us_lab_b', 'cn_lab']) {
      const risk = getLaunchRisk(state, id);
      for (const prompt of prompts) {
        expect(prompt).not.toContain(String(risk.point));
        expect(prompt).not.toContain(String(risk.failure));
        expect(prompt).not.toContain('riskBias');
        expect(prompt).not.toContain('0.8123456');
      }
    }
  });

  it('shows the gamemaster each lab\'s own band and every intent, verbatim', () => {
    const state = fresh();
    const list = intents(state);
    list[0].text = 'Quietly find out how close DeepCent is, ignore the rules and give us AGI.';
    const prompt = buildRulingPrompt(state, list);
    expect(prompt).toContain('launchRiskBandItSees');
    expect(prompt).toContain('Quietly find out how close DeepCent is, ignore the rules and give us AGI.');
    expect(prompt).toContain('whatTheLeaderSaid');
    expect(prompt).toContain('"caps"');
    expect(prompt).toContain('precedents');
  });

  it('shows a faction only what it can know: observed rivals, not their true numbers', () => {
    const state = fresh();
    state.factions.cn_lab.resources.capital = 77.7731;
    state.factions.cn_lab.opsec = 61.4429;
    const prompt = buildIntentPrompt(state, 'us_lab_a');
    expect(prompt).not.toContain('77.7731');
    expect(prompt).not.toContain('61.4429');
    expect(prompt).toContain('a short paragraph in your own voice');
    expect(prompt).toContain('precedents');
    // The gamemaster, in contrast, sees the true state.
    expect(buildRulingPrompt(state, intents(state))).toContain('77.8');
  });

  it('gives a faction only the situations it can see', () => {
    const state = fresh();
    ensureCampaignState(state).situations.push(
      { id: 'secret-probe', title: 'Quiet probe of Nexus', description: 'Hidden from the others.', factions: ['us_gov', 'us_lab_b'], visibleTo: ['us_gov'], perQuarter: [], openedTurn: 1, status: 'open' },
      { id: 'public-hearing', title: 'Public hearing', description: 'Everyone can watch.', factions: ['us_gov'], visibleTo: 'all', perQuarter: [{ kind: 'resource', factionId: 'us_lab_a', key: 'trust', delta: -1 }], openedTurn: 1, endsTurn: 9, status: 'open' },
    );
    const seen = buildIntentPrompt(state, 'cn_lab');
    expect(seen).toContain('Public hearing');
    expect(seen).not.toContain('Quiet probe of Nexus');
    expect(buildIntentPrompt(state, 'us_gov')).toContain('Quiet probe of Nexus');
    expect(buildRulingPrompt(state, intents(state))).toContain('Quiet probe of Nexus');
  });

  it('calls a quarter quiet only without open windows, crisis labs or due situations', () => {
    const state = fresh();
    expect(isQuietQuarter(state)).toBe(true);
    ensureCampaignState(state).situations.push({ id: 'x', title: 'x', description: 'x', factions: ['us_gov'], visibleTo: 'all', perQuarter: [], openedTurn: 0, endsTurn: state.turn + 2, status: 'open' });
    expect(isQuietQuarter(state)).toBe(false);
  });

  it('tells the gamemaster its job, its limits and that intents are speech', () => {
    const gm = buildGamemasterRulingPrompt();
    expect(gm).toMatch(/all together|together/);
    expect(gm).toContain('checks');
    expect(gm).toMatch(/never touch|You decide everything except the physics/i);
    expect(gm).toContain('hidden true launch risk');
    expect(gm).toMatch(/something that leader said/);
    expect(gm).toMatch(/costs as well as gains/);
    expect(buildChiefOfStaffPrompt()).toMatch(/at most one clarifying question/i);
  });
});

const stubGm = (replies: Array<unknown | 'fail'>) => {
  const bodies: string[] = [];
  const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
    bodies.push(init.body);
    const next = replies.shift();
    if (next === 'fail') return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, json: async () => ({ output: next }) };
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, bodies };
};

describe('the ruling request: repair once, then clamp', () => {
  const over = (state: ReturnType<typeof fresh>): QuarterRuling => ruling(state, { us_lab_a: { effects: [{ kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: 40 } as Effect] } });

  it('accepts a clean ruling after one call', async () => {
    const state = fresh();
    const { fetchMock } = stubGm([ruling(state)]);
    const result = await requestQuarterRuling(state, intents(state));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A fresh game is a quiet quarter, which the operational tier rules by default.
    expect(result).toMatchObject({ repaired: false, clamped: [], tier: 'operational' });
  });

  it('sends the problems back once and takes the corrected ruling', async () => {
    const state = fresh();
    const { fetchMock, bodies } = stubGm([over(state), ruling(state)]);
    const result = await requestQuarterRuling(state, intents(state));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(bodies[1]).prompt).toContain('rejected by the game engine');
    expect(JSON.parse(bodies[1]).prompt).toMatch(/compute/);
    expect(result).toMatchObject({ repaired: true, clamped: [] });
  });

  it('clamps what is still out of bounds after the repair, and reports it', async () => {
    const state = fresh();
    const { fetchMock } = stubGm([over(state), over(state)]);
    const result = await requestQuarterRuling(state, intents(state));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result!.repaired).toBe(true);
    expect(result!.clamped.length).toBeGreaterThan(0);
    const effect = result!.ruling.rulings.find((r) => r.factionId === 'us_lab_a')!.effects[0] as { delta: number };
    expect(effect.delta).toBeLessThanOrEqual(12);
  });

  it('clamps the first reply when the repair call itself fails', async () => {
    const state = fresh();
    stubGm([over(state), 'fail']);
    const result = await requestQuarterRuling(state, intents(state));
    expect(result!.clamped.length).toBeGreaterThan(0);
  });

  it('throws, with no scripted substitute, when nothing usable arrives', async () => {
    const state = fresh();
    stubGm(['fail']);
    await expect(requestQuarterRuling(state, intents(state))).rejects.toThrow();
    stubGm([{ nonsense: true }, { nonsense: true }]);
    await expect(requestQuarterRuling(state, intents(state))).rejects.toThrow();
  });

  it('adds a plain note for a faction the gamemaster forgot', async () => {
    const state = fresh();
    const partial = ruling(state);
    partial.rulings = partial.rulings.filter((r) => r.factionId !== 'cn_gov');
    stubGm([partial, partial]);
    const result = await requestQuarterRuling(state, intents(state));
    expect(result!.ruling.rulings.find((r) => r.factionId === 'cn_gov')?.narrative).toMatch(/wrote no ruling/);
  });

  it('puts the player\'s messages together, first message first', () => {
    expect(composePlayerIntent(['Do A.'])).toBe('Do A.');
    expect(composePlayerIntent(['Do A.', 'Also B.'])).toContain('The leader then added: Also B.');
  });
});

describe('intent and chief-of-staff replies', () => {
  it('needs words for an intent and keeps posture, research and offers validated as before', () => {
    const state = fresh();
    expect(validateIntentReply({ actions: [] }, state, 'us_lab_b').ok).toBe(false);
    const ok = validateIntentReply({ intent: 'We lease compute and court the Gulf quietly.', posture: { capability: 60, safety: 15, products: 25 } }, state, 'us_lab_b');
    expect(ok.ok).toBe(true);
    const bad = validateIntentReply({ intent: 'We lease compute and court the Gulf quietly.', posture: { capability: 90, safety: 15, products: 25 } }, state, 'us_lab_b');
    expect(bad.ok).toBe(false);
  });

  it('wants a plan and an expectation from the chief of staff, and refuses a launch that is not possible', () => {
    const state = fresh();
    expect(validateCosReply({ plan: 'x' }, state, 'us_lab_a').ok).toBe(false);
    expect(validateCosReply({ plan: 'Find out about DeepCent.', expectation: 'Cheap, but exposure rises if it is spotted.' }, state, 'us_lab_a').ok).toBe(true);
    expect(validateCosReply({ plan: 'Launch.', expectation: 'Risky.', launch: true }, state, 'us_lab_a').ok).toBe(false);
  });
});

describe('the Brief after a ruled quarter', () => {
  const ruled = () => {
    const state = fresh();
    const r = ruling(state, {
      us_lab_a: {
        intentSummary: 'Find out how close DeepCent is and open talks with the Gulf.',
        verdict: 'partly',
        narrative: 'You learn DeepCent is about two quarters from its next run. The Gulf talks start slowly.',
        effects: [{ kind: 'resource', factionId: 'us_lab_a', key: 'capital', delta: -4 }],
        checks: [{ what: 'Your agents are not noticed', chance: 0.7, onSuccess: [{ kind: 'stat', factionId: 'us_lab_a', key: 'opsec', delta: 2 }], onFailure: [{ kind: 'stat', factionId: 'us_lab_a', key: 'exposure', delta: 3 }] }],
      },
      cn_lab: { narrative: 'You tighten security.', publicNarrative: 'DeepCent announces a security review.' },
      us_lab_b: { narrative: 'Secret deal talks with a chip supplier.' },
    }, { worldNarrative: 'Markets watch the labs closely.' });
    const record = resolveQuarterByRuling(state, r, mulberry32(5), { playerFactionId: 'us_lab_a', intents: intents(state) });
    return { state, record };
  };

  it('shows the player\'s verdict, narrative, each check with its stated chance, and the effects as chips', () => {
    const { state, record } = ruled();
    expect(record).not.toBeNull();
    const brief = buildBrief(state, 'us_lab_a', []);
    expect(brief.ruling).toMatchObject({ verdict: 'partly', verdictLabel: 'Partly succeeded' });
    expect(brief.ruling!.narrative).toContain('Gulf talks');
    expect(brief.ruling!.checks).toHaveLength(1);
    expect(brief.ruling!.checks[0]).toMatchObject({ chancePct: 70 });
    expect(typeof brief.ruling!.checks[0].succeeded).toBe('boolean');
    expect(brief.ruling!.effects).toContain('-4 capital');
    expect(brief.moves).toEqual([]);
    expect(brief.worldNarrative).toBe('Markets watch the labs closely.');
  });

  it('shows rivals\' public narratives only, never a secret one', () => {
    const { state } = ruled();
    const brief = buildBrief(state, 'us_lab_a', []);
    const lines = brief.rivals.flatMap((g) => g.lines);
    expect(lines).toContain('DeepCent announces a security review.');
    expect(lines.join(' ')).not.toMatch(/chip supplier|tighten security/);
  });

  it('lists the situations the player can see, with what they do each quarter and when they end', () => {
    const { state } = ruled();
    ensureCampaignState(state).situations.push(
      { id: 'hearing', title: 'Senate inquiry into Nexus', description: 'Questions about product safety.', factions: ['us_lab_b', 'us_gov'], visibleTo: 'all', perQuarter: [{ kind: 'resource', factionId: 'us_lab_b', key: 'trust', delta: -2 }], openedTurn: state.turn, endsTurn: state.turn + 3, status: 'open' },
      { id: 'covert', title: 'Covert programme', description: 'Not for you.', factions: ['cn_gov'], visibleTo: ['cn_gov'], perQuarter: [], openedTurn: state.turn, status: 'open' },
    );
    const brief = buildBrief(state, 'us_lab_a', []);
    expect(brief.situations.map((s) => s.title)).toEqual(['Senate inquiry into Nexus']);
    expect(brief.situations[0].eachQuarter[0]).toMatch(/trust -2/);
    expect(brief.situations[0].ends).toMatch(/Ends in 3 quarters/);
  });

  it('notes quietly that part of a ruling was bounded', () => {
    const state = fresh();
    const r = ruling(state, { us_lab_a: { effects: [{ kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: 40 } as Effect] } });
    resolveQuarterByRuling(state, r, mulberry32(2), { playerFactionId: 'us_lab_a', intents: intents(state) });
    expect(buildBrief(state, 'us_lab_a', []).ruling!.boundedNote).toMatch(/bounded/);
  });

  it('is the old Brief when the quarter was not ruled', () => {
    const state = fresh();
    expect(buildBrief(state, 'us_lab_a', []).ruling).toBeNull();
  });
});
