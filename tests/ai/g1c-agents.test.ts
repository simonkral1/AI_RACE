import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import type { ActionChoice, GameState } from '../../src/core/types.js';
import { ACTIONS } from '../../src/data/actions.js';
import { BALANCE } from '../../src/core/constants.js';
import { ensureCampaignState, proposeAgreement, runCampaignDiplomacy } from '../../src/core/campaign.js';
import { resolveTurn } from '../../src/core/engine.js';
import { getLaunchRisk } from '../../src/core/risk.js';
import { setResearchPool } from '../../src/core/research.js';
import { buildGameRules } from '../../server/gameRules.js';
import { DECIDE_SCHEMA } from '../../server/agentSchemas.js';
import { validateAgainstSchema } from '../../server/schemaValidate.js';
import { buildDecisionPrompt, normalizeChoices, validateDecisionReply } from '../../src/ai/llmDecision.js';
import { runAgentOffers, validateOffersReply } from '../../src/ai/agentOffers.js';
import { makeGenerationComplete, openLaunchWindow } from '../helpers/launch.js';
import { neutralRegions } from '../helpers/regions.js';
import { agreementDirective } from '../../src/ui/map/intel.js';

vi.mock('../../src/ai/gmClient.js', () => ({
  gmExplain: vi.fn(), gmAdvice: vi.fn(), gmNarrateEvent: vi.fn(), gmRespondDirective: vi.fn(), gmInterpretDirective: vi.fn(),
  gmSummary: vi.fn(), gmAsk: vi.fn(), gmOpening: vi.fn(), gmTurnSummary: vi.fn(), gmIntroduceEvent: vi.fn(), gmActionReview: vi.fn(),
  setGmGameId: vi.fn(), getGmGameId: vi.fn(() => 'default'),
}));
import { gmInterpretDirective } from '../../src/ai/gmClient.js';
import { createGamemaster } from '../../src/ai/gamemaster.js';

const allowedIds = (state: GameState, id: string): Set<string> =>
  new Set(ACTIONS.filter((a) => a.allowedFor.includes(state.factions[id].type) && (!a.factionSpecific || a.factionSpecific === id) && a.id !== 'deploy_agi' && a.id !== 'form_alliance').map((a) => a.id));
const allowedActions = (state: GameState, id: string) =>
  ACTIONS.filter((a) => a.allowedFor.includes(state.factions[id].type) && (!a.factionSpecific || a.factionSpecific === id));

describe('decide prompt (G1c)', () => {
  it('teaches training runs, erosion, regions and offers, and still hides the true launch risk', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 50);
    const prompt = buildDecisionPrompt(state, 'us_lab_a', ACTIONS.filter((a) => a.allowedFor.includes('lab') && !a.factionSpecific));
    const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
    expect(payload.trainingRuns.rules.perMilestone).toHaveLength(4);
    expect(payload.trainingRuns.freeCompute).toBeGreaterThan(0);
    expect(payload.erosion.rule).toContain(String(BALANCE.economy.trustAnchor));
    expect(payload.regions.regions).toHaveLength(5);
    expect(payload.regions.legalRegionMoves.some((m: { actionId: string; targetRegionId: string }) => m.actionId === 'court_region' && m.targetRegionId === 'gulf_compute')).toBe(true);
    // a lab can court but never pressure
    expect(payload.regions.legalRegionMoves.some((m: { actionId: string }) => m.actionId === 'pressure_region')).toBe(false);
    expect(payload.offers.legalOffers.length).toBeGreaterThan(0);
    expect(payload.outputFormat).toContain('targetRegionId');
    expect(payload.outputFormat).toContain('offers');
    // region moves are listed in the catalogue (their legality depends on the region), not as blocked
    expect(payload.actionReference.find((a: { id: string }) => a.id === 'court_region')).toMatchObject({ requiresTargetRegionId: true });
    expect(payload.unavailableThisQuarter.some((b: { id: string }) => b.id === 'court_region')).toBe(false);
    expect(payload.constraints.targetRequiredFor).not.toContain('court_region');
    const point = getLaunchRisk(state, 'us_lab_a').point;
    expect(prompt).not.toContain('"point"');
    expect(prompt).not.toContain(String(point));
  });

  it('shows a lab its next training run and the rival runs it can see', () => {
    const state = createInitialState();
    state.factions.us_lab_a.unlockedTechs.add('cap_foundation_model');
    state.factions.us_lab_a.unlockedTechs.add('cap_reasoning');
    setResearchPool(state.factions.us_lab_a, 'capability', 500);
    state.factions.us_lab_a.resources.compute = 40;
    const campaign = ensureCampaignState(state);
    campaign.factions.cn_lab.trainingRun = { techId: 'cap_agi_breakthrough', startTurn: 0, endTurn: 3, lockedCompute: 45 };
    const prompt = buildDecisionPrompt(state, 'us_lab_a', ACTIONS.filter((a) => a.allowedFor.includes('lab') && !a.factionSpecific));
    const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
    expect(payload.trainingRuns.nextMilestone).toMatchObject({ id: 'cap_reliable_agent', isAgiRun: false });
    expect(payload.trainingRuns).toHaveProperty('yourRun');
    // the AGI run is public one quarter after it starts
    state.turn = 1;
    const later = JSON.parse(buildDecisionPrompt(state, 'us_lab_a', []).replace(/^[^{]*/, ''));
    expect(later.trainingRuns.rivalRuns[0]).toMatchObject({ id: 'cn_lab', learnedFrom: 'public' });
  });

  it('gives governments the region pressure move and no training-run plan', () => {
    const state = createInitialState();
    const prompt = buildDecisionPrompt(state, 'us_gov', ACTIONS.filter((a) => a.allowedFor.includes('government') && !a.factionSpecific));
    const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
    expect(payload.regions.legalRegionMoves.some((m: { actionId: string }) => m.actionId === 'pressure_region')).toBe(true);
    expect(payload.trainingRuns.nextMilestone).toBeUndefined();
  });
});

describe('rules text (G1c)', () => {
  it('states training runs, erosion, regions and agreements from BALANCE', () => {
    const rules = buildGameRules();
    expect(rules).toContain('TRAINING RUNS');
    expect(rules).toContain(Object.values(BALANCE.runs.milestones).map((m) => m.locked).join('/'));
    expect(rules).toContain('EROSION');
    expect(rules).toContain(`Trust above ${BALANCE.economy.trustAnchor}`);
    expect(rules).toContain('CONTESTED REGIONS');
    expect(rules).toContain('court_region');
    expect(rules).toContain('pressure_region');
    expect(rules).toContain('targetRegionId');
    expect(rules).toContain('"offers"');
  });
});

describe('region moves in decide replies', () => {
  let state: GameState;
  beforeEach(() => { state = neutralRegions(createInitialState()); });

  it('keeps targetRegionId for court_region, resolving a region name, and validates it with the engine rule', () => {
    const reply = { actions: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'the Gulf states' }, { actionId: 'research_safety', openness: 'open' }] };
    const check = validateDecisionReply(reply, allowedIds(state, 'us_lab_a'), 'us_lab_a', state);
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.value[0]).toMatchObject({ actionId: 'court_region', targetRegionId: 'gulf_compute' });
  });

  it('accepts an asset id, and a region name written in targetFactionId', () => {
    const viaId = normalizeChoices({ actions: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'taiwan_fabs' }] }, allowedIds(state, 'us_lab_a'), 'us_lab_a', state);
    expect(viaId[0]).toMatchObject({ actionId: 'court_region', targetRegionId: 'taiwan_fabs' });
    const viaFaction = normalizeChoices({ actions: [{ actionId: 'pressure_region', openness: 'open', targetFactionId: 'India' }] }, allowedIds(state, 'us_gov'), 'us_gov', state);
    expect(viaFaction[0]).toMatchObject({ actionId: 'pressure_region', targetRegionId: 'india_market' });
    expect(viaFaction[0].targetFactionId).toBeUndefined();
  });

  it('rejects an unknown region, a lab pressuring, and a region on cooldown, with a message for the repair round-trip', () => {
    const unknown = validateDecisionReply({ actions: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'Atlantis' }] }, allowedIds(state, 'us_lab_a'), 'us_lab_a', state);
    expect(unknown).toMatchObject({ ok: false });
    if (!unknown.ok) expect(unknown.message).toMatch(/contested region/i);
    const labPressure = validateDecisionReply({ actions: [{ actionId: 'pressure_region', openness: 'open', targetRegionId: 'gulf_compute' }] }, new Set(['pressure_region']), 'us_lab_a', state);
    expect(labPressure).toMatchObject({ ok: false });
    if (!labPressure.ok) expect(labPressure.message).toMatch(/unavailable/i);
    ensureCampaignState(state).regions.cooldowns['us_lab_a:gulf_compute'] = state.turn + 3;
    const cooling = validateDecisionReply({ actions: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'gulf_compute' }] }, allowedIds(state, 'us_lab_a'), 'us_lab_a', state);
    expect(cooling).toMatchObject({ ok: false });
  });

  it('still drops a non-faction target on a faction-targeted action', () => {
    const out = normalizeChoices({ actions: [{ actionId: 'espionage', openness: 'secret', targetFactionId: 'Taiwan' }] }, allowedIds(state, 'us_lab_a'), 'us_lab_a', state);
    expect(out.some((c) => c.actionId === 'espionage')).toBe(false);
  });

  it('the decide schema accepts region targets and offers', () => {
    const reply = {
      actions: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'gulf_compute' }],
      offers: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }],
    };
    expect(validateAgainstSchema(reply, DECIDE_SCHEMA as never)).toEqual([]);
    expect(validateAgainstSchema({ actions: [], offers: [{ kind: 'treaty', targetFactionId: 'cn_lab' }] }, DECIDE_SCHEMA as never)).not.toEqual([]);
  });
});

describe('agreement offers from agents', () => {
  it('validates offers like proposeAgreement and counts the per-quarter cap', () => {
    const state = createInitialState();
    expect(validateOffersReply({ actions: [] }, state, 'us_lab_a')).toEqual({ ok: true, value: [] });
    expect(validateOffersReply({ offers: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }] }, state, 'us_lab_a')).toEqual({ ok: true, value: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }] });
    const lab2Gov = validateOffersReply({ offers: [{ kind: 'compute_access', targetFactionId: 'us_gov' }] }, state, 'us_lab_a');
    expect(lab2Gov).toMatchObject({ ok: false });
    expect(validateOffersReply({ offers: [{ kind: 'deployment_pause', targetFactionId: 'nobody' }] }, state, 'us_lab_a')).toMatchObject({ ok: false });
    expect(validateOffersReply({ offers: [{ kind: 'deployment_pause', targetFactionId: 'us_lab_a' }] }, state, 'us_lab_a')).toMatchObject({ ok: false });
    expect(validateOffersReply({ offers: 'pause' }, state, 'us_lab_a')).toMatchObject({ ok: false });
    const three = validateOffersReply({ offers: ['cn_lab', 'us_lab_b', 'us_gov'].map((targetFactionId) => ({ kind: 'joint_evaluation', targetFactionId })) }, state, 'us_lab_a');
    expect(three).toMatchObject({ ok: false });
    // an offer already pending is a rejection too
    proposeAgreement(state, 'us_lab_a', 'cn_lab', 'deployment_pause');
    expect(validateOffersReply({ offers: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }] }, state, 'us_lab_a')).toMatchObject({ ok: false });
  });

  it('the decide reply carries offers through repair-validation into the outcome shape', () => {
    const state = createInitialState();
    const check = validateOffersReply({ offers: [{ kind: 'joint_evaluation', targetFactionId: 'us_lab_b' }] }, state, 'us_lab_a');
    expect(check).toEqual({ ok: true, value: [{ kind: 'joint_evaluation', targetFactionId: 'us_lab_b' }] });
  });

  it('proposes each offer and forms the agreement only when the target agent accepts', async () => {
    const state = createInitialState();
    const ask = vi.fn(async (agreement: { targetId: string }) => (agreement.targetId === 'cn_lab' ? { accept: true, reply: 'Agreed.' } : { accept: false, reply: 'No.' }));
    const outcomes = await runAgentOffers(state, {
      us_lab_a: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }],
      us_lab_b: [{ kind: 'joint_evaluation', targetFactionId: 'us_lab_a' }],
    }, 'us_gov', ask as never);
    expect(outcomes.map((o) => o.status)).toEqual(['accepted', 'declined']);
    const agreements = ensureCampaignState(state).agreements;
    expect(agreements.find((a) => a.kind === 'deployment_pause')?.status).toBe('active');
    expect(agreements.find((a) => a.kind === 'joint_evaluation')?.status).toBe('declined');
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('leaves an offer to the player pending and an unanswered offer unanswered', async () => {
    const state = createInitialState();
    const ask = vi.fn(async () => null);
    const outcomes = await runAgentOffers(state, {
      us_lab_b: [{ kind: 'joint_evaluation', targetFactionId: 'us_lab_a' }],
      us_gov: [{ kind: 'compute_access', targetFactionId: 'cn_lab' }],
    }, 'us_lab_a', ask);
    expect(outcomes.map((o) => o.status)).toEqual(['player', 'unanswered']);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ensureCampaignState(state).agreements.every((a) => a.status === 'offered')).toBe(true);
  });
});

describe('scripted diplomacy is optional (default stays scripted)', () => {
  const pendingOfferState = (): GameState => {
    const state = createInitialState();
    state.turn = 3; // scripted governments also propose every third quarter
    proposeAgreement(state, 'us_lab_a', 'us_lab_b', 'joint_evaluation');
    state.factions.us_lab_b.resources.capital = 50;
    return state;
  };

  it('by default a scripted rule answers an offer to an AI faction and governments propose', () => {
    const state = pendingOfferState();
    runCampaignDiplomacy(state, 'us_lab_a');
    const agreements = ensureCampaignState(state).agreements;
    expect(agreements[0].status).not.toBe('offered');
    expect(agreements.length).toBeGreaterThan(1);
  });

  it('with agentsDecide neither answers nor proposals happen, but stale offers still expire', () => {
    const state = pendingOfferState();
    runCampaignDiplomacy(state, 'us_lab_a', { agentsDecide: true });
    const agreements = ensureCampaignState(state).agreements;
    expect(agreements).toHaveLength(1);
    expect(agreements[0].status).toBe('offered');
    state.turn = 6;
    runCampaignDiplomacy(state, 'us_lab_a', { agentsDecide: true });
    expect(agreements[0].status).toBe('expired');
  });

  it('resolveTurn passes the option through and gives the same result as before without it', () => {
    const a = pendingOfferState();
    const b = pendingOfferState();
    const rng = () => 0.5;
    resolveTurn(a, {}, rng, 'us_lab_a');
    resolveTurn(b, {}, rng, 'us_lab_a', { agentsDecide: true });
    expect(ensureCampaignState(a).agreements[0].status).not.toBe('offered');
    expect(ensureCampaignState(b).agreements[0].status).toBe('offered');
  });
});

describe('order interpreter: the sentences the interface writes', () => {
  let state: GameState;
  const gm = createGamemaster();
  const mock = vi.mocked(gmInterpretDirective);

  beforeEach(() => {
    vi.clearAllMocks();
    state = neutralRegions(createInitialState());
  });

  type Row = {
    name: string;
    faction: string;
    sentence: string;
    reply: unknown;
    orders: Array<Partial<ActionChoice>>;
    offers?: Array<{ kind: string; targetFactionId: string }>;
  };

  // Sentences are copied from src/ui/launch/windowModel.ts and src/ui/map/{cards,intel}.ts; replies are what a
  // correct model returns. The test exercises reply validation, target resolution and the prompt wiring.
  const rows: Row[] = [
    { name: 'court (lab, map card)', faction: 'us_lab_a', sentence: 'Court Gulf to bring it toward our bloc',
      reply: { orders: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'gulf_compute' }] },
      orders: [{ actionId: 'court_region', targetRegionId: 'gulf_compute' }] },
    { name: 'court, region only named in the sentence', faction: 'us_lab_a', sentence: 'Offer India a compute partnership',
      reply: { orders: [{ actionId: 'court_region', openness: 'open' }] },
      orders: [{ actionId: 'court_region', targetRegionId: 'india_market' }] },
    { name: 'court, region name in the target field', faction: 'us_lab_a', sentence: 'Secure chip fabrication capacity in Taiwan',
      reply: { orders: [{ actionId: 'court_region', openness: 'open', targetFactionId: 'Taiwan' }] },
      orders: [{ actionId: 'court_region', targetRegionId: 'taiwan_fabs' }] },
    { name: 'pressure (government, map card)', faction: 'us_gov', sentence: 'Pressure Taiwan to move toward our bloc',
      reply: { orders: [{ actionId: 'pressure_region', openness: 'open', targetRegionId: 'taiwan_fabs' }] },
      orders: [{ actionId: 'pressure_region', targetRegionId: 'taiwan_fabs' }] },
    { name: 'court (government, map card)', faction: 'cn_gov', sentence: 'Court Netherlands in public',
      reply: { orders: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'netherlands_litho' }] },
      orders: [{ actionId: 'court_region', targetRegionId: 'netherlands_litho' }] },
    { name: 'offer a pause (launch window)', faction: 'us_lab_a', sentence: 'Offer DeepCent a deployment pause.',
      reply: { orders: [], offers: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }] },
      orders: [], offers: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }] },
    { name: 'share safety work (launch window)', faction: 'us_lab_a', sentence: 'Share our safety work with DeepCent before they launch.',
      reply: { orders: [{ actionId: 'share_safety', openness: 'open', targetFactionId: 'cn_lab' }] },
      orders: [{ actionId: 'share_safety', targetFactionId: 'cn_lab' }] },
    { name: 'export controls (launch window)', faction: 'us_gov', sentence: 'Impose export controls on DeepCent.',
      reply: { orders: [{ actionId: 'export_controls', openness: 'open', targetFactionId: 'cn_lab' }] },
      orders: [{ actionId: 'export_controls', targetFactionId: 'cn_lab' }] },
    { name: 'injunction (launch window)', faction: 'us_gov', sentence: "Issue an injunction to delay OpenBrain's launch.",
      reply: { orders: [{ actionId: 'injunction', openness: 'open', targetFactionId: 'us_lab_a' }] },
      orders: [{ actionId: 'injunction', targetFactionId: 'us_lab_a' }] },
    { name: 'agreement sentence (map)', faction: 'us_gov', sentence: agreementDirective(createInitialState(), 'compute_access', 'us_lab_b'),
      reply: { orders: [], offers: [{ kind: 'compute_access', targetFactionId: 'us_lab_b' }] },
      orders: [], offers: [{ kind: 'compute_access', targetFactionId: 'us_lab_b' }] },
    { name: 'pause plus a region move in one order', faction: 'us_lab_a', sentence: 'Offer DeepCent a deployment pause and court the EU.',
      reply: { orders: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'eu_market' }], offers: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }] },
      orders: [{ actionId: 'court_region', targetRegionId: 'eu_market' }], offers: [{ kind: 'deployment_pause', targetFactionId: 'cn_lab' }] },
  ];

  it.each(rows)('$name', async (row) => {
    // A window is open on DeepCent, so the window moves are legal for the lab; OpenBrain also has one for the injunction row.
    makeGenerationComplete(state, 'cn_lab', 60);
    openLaunchWindow(state, 'cn_lab');
    makeGenerationComplete(state, 'us_lab_a', 60);
    if (row.name.startsWith('injunction')) openLaunchWindow(state, 'us_lab_a');
    state.factions.us_gov.resources.influence = 80;
    mock.mockResolvedValue(JSON.stringify(row.reply));
    const targets = Object.values(state.factions).filter((f) => f.id !== row.faction).map((f) => ({ id: f.id, name: f.name, type: f.type }));
    const result = await gm.interpretDirectiveActions(row.sentence, state, row.faction, allowedActions(state, row.faction), targets, 2);
    expect(result.source).toBe('llm');
    expect(result.orders).toHaveLength(row.orders.length);
    row.orders.forEach((expected, i) => expect(result.orders[i]).toMatchObject(expected));
    if (row.orders.some((o) => o.targetRegionId)) expect(result.orders.every((o) => !o.targetRegionId || o.targetFactionId === undefined)).toBe(true);
    expect(result.offers).toEqual(row.offers);
    // the prompt carries the sentence, the region facts, the run facts and the offer facts
    const prompt = String(mock.mock.calls.at(-1)?.[0]);
    expect(prompt).toContain(row.sentence);
    expect(prompt).toContain('legalRegionMoves');
    expect(prompt).toContain('perMilestone');
    expect(prompt).toContain('legalOffers');
    expect(prompt).toContain('training run');
  });

  it('sends an unknown region back for repair and does not invent one', async () => {
    mock.mockResolvedValue(JSON.stringify({ orders: [{ actionId: 'court_region', openness: 'open', targetRegionId: 'Atlantis' }] }));
    const result = await gm.interpretDirectiveActions('Court the abyss', state, 'us_lab_a', allowedActions(state, 'us_lab_a'), [], 2);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(result.orders).toEqual([]);
    expect(result.source).toBe('error');
  });

  it('refuses an illegal offer after one repair round-trip', async () => {
    mock.mockResolvedValue(JSON.stringify({ orders: [], offers: [{ kind: 'license', targetFactionId: 'cn_lab' }] }));
    const result = await gm.interpretDirectiveActions('Offer DeepCent a licence.', state, 'us_lab_a', allowedActions(state, 'us_lab_a'), [], 2);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(String(mock.mock.calls[1][0])).toMatch(/license/i);
    expect(result.source).toBe('error');
  });
});
