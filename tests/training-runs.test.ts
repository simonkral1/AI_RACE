import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/core/constants.js';
import { createInitialState } from '../src/core/state.js';
import { resolveTurn } from '../src/core/engine.js';
import { chooseResearch, cancelProject, getCurrentProject } from '../src/core/researchChoice.js';
import { getResearchPool, setResearchPool, getResearchOutput, getProductIncome } from '../src/core/research.js';
import { getFreeCompute } from '../src/core/compute.js';
import { getResearchForecast, getEconomyForecast } from '../src/core/forecast.js';
import { advanceTrainingRuns, getNextRunPlan, getObservedTrainingRun, getRunRequirements, getRunStatus, getTrainingRun } from '../src/core/trainingRuns.js';
import { ensureCampaignState, getEconomyBreakdown, recordIntelligence, stagedReleaseLive } from '../src/core/campaign.js';
import { getObservedFaction, getVisibleLog } from '../src/core/intelligence.js';
import { getDecayRate, getLaunchRisk } from '../src/core/risk.js';
import { deserializeState, serializeState } from '../src/core/persistence.js';
import { mulberry32 } from '../src/core/utils.js';
import type { GameState } from '../src/core/types.js';

const own = (state: GameState, id: string, ...ids: string[]): void => ids.forEach((t) => state.factions[id].unlockedTechs.add(t));

/** A lab with the first milestone and Reasoning (so the second milestone can run), a funded pool, compute and capital. */
const setup = (over: { compute?: number; capital?: number; id?: string; owned?: string[]; target?: string } = {}): { state: GameState; id: string } => {
  const state = createInitialState();
  const id = over.id ?? 'us_lab_a';
  const lab = state.factions[id];
  own(state, id, ...(over.owned ?? ['cap_foundation_model', 'cap_reasoning']));
  lab.resources.compute = over.compute ?? 70;
  lab.resources.capital = over.capital ?? 60;
  expect(chooseResearch(state, id, over.target ?? 'cap_reliable_agent')).toEqual({ ok: true });
  setResearchPool(lab, 'capability', 500);
  return { state, id };
};

const quarter = (state: GameState, seed = 1): void => resolveTurn(state, {}, mulberry32(seed));

describe('run requirements', () => {
  it('uses the base thresholds, capital, durations and locked compute for the four milestones', () => {
    const lab = createInitialState().factions.us_lab_a;
    const got = ['cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher', 'cap_agi_breakthrough'].map((id) => {
      const r = getRunRequirements(lab, id)!;
      return [r.threshold, r.capital, r.duration, r.locked];
    });
    expect(got).toEqual([[40, 6, 1, 15], [55, 12, 2, 25], [70, 20, 2, 35], [85, 30, 3, 45]]);
    expect(getRunRequirements(lab, 'ops_security_1')).toBeNull();
    expect(getRunRequirements(createInitialState().factions.us_gov, 'gov_model_eval_authority')).toBeNull();
  });

  it('applies the training-run perks, and the final-run variants only to the AGI milestone', () => {
    const state = createInitialState();
    const scale = state.factions.us_lab_a;
    own(state, 'us_lab_a', 'cap_scale'); // +15 compute, +30% capital on every run
    expect(getRunRequirements(scale, 'cap_reliable_agent')).toMatchObject({ threshold: 70, capital: 16, duration: 2 });
    expect(getRunRequirements(scale, 'cap_agi_breakthrough')).toMatchObject({ threshold: 95, capital: 39 }); // 100 is capped at 95

    const crash = createInitialState().factions.cn_lab;
    crash.unlockedTechs.add('cap_crash_program'); // final run: one quarter shorter, 10 less compute
    expect(getRunRequirements(crash, 'cap_agi_breakthrough')).toMatchObject({ threshold: 75, duration: 2 });
    expect(getRunRequirements(crash, 'cap_ai_researcher')).toMatchObject({ threshold: 70, duration: 2 });

    const verified = createInitialState().factions.us_lab_b;
    verified.unlockedTechs.add('cap_verified_build'); // final run: 50% more capital, same length
    expect(getRunRequirements(verified, 'cap_agi_breakthrough')).toMatchObject({ duration: 3, capital: 45 });

    const reasoning = createInitialState().factions.us_lab_b;
    reasoning.unlockedTechs.add('cap_reasoning'); // 10 less compute for every run
    expect(getRunRequirements(reasoning, 'cap_foundation_model')!.threshold).toBe(30);
  });
});

describe('a milestone is a training run', () => {
  it('starts when the pool covers the cost, free compute meets the threshold and the capital can be paid', () => {
    const { state, id } = setup(); // Reasoning: threshold 45, capital 12, 2 quarters, 25 locked
    const lab = state.factions[id];
    expect(getRunStatus(state, id, 'cap_reliable_agent')).toMatchObject({ phase: 'starting' });
    quarter(state);
    const run = getTrainingRun(state, id)!;
    expect(run).toMatchObject({ techId: 'cap_reliable_agent', startTurn: 1, endTurn: 3, lockedCompute: 25 });
    expect(lab.unlockedTechs.has('cap_reliable_agent')).toBe(false);
    expect(getFreeCompute(state, id)).toBe(lab.resources.compute - 25);
    // The cost was paid from the pool (500 + this quarter's output - 120) and 12 capital was paid.
    expect(getResearchPool(lab, 'capability')).toBeGreaterThan(380);
    expect(getResearchPool(lab, 'capability')).toBeLessThan(500 + 100 - 120 + 1);
    expect(getCurrentProject(state, id, 'capability')).toMatchObject({ betId: 'cap_reliable_agent', progress: 120, etaQuarters: 2, run: { phase: 'running', quartersLeft: 2, lockedCompute: 25 } });
    expect(getCurrentProject(state, id, 'capability')!.run!.text).toBe('Training run: 2 quarters left, 25 compute locked');
  });

  it('owns the milestone, and applies assurance decay, only when the run completes', () => {
    const { state, id } = setup();
    const lab = state.factions[id];
    const before = lab.safetyScore;
    quarter(state, 1); // starts
    quarter(state, 2); // 1 quarter left
    expect(lab.unlockedTechs.has('cap_reliable_agent')).toBe(false);
    expect(ensureCampaignState(state).factions[id].assuranceGeneration).toBe(1); // only the foundation model so far
    quarter(state, 3); // completes
    expect(lab.unlockedTechs.has('cap_reliable_agent')).toBe(true);
    expect(getTrainingRun(state, id)).toBeNull();
    expect(getFreeCompute(state, id)).toBe(lab.resources.compute);
    expect(ensureCampaignState(state).factions[id].assuranceGeneration).toBe(2);
    expect(state.log.some((l) => l.includes('generation 2: assurance fell'))).toBe(true);
    expect(before).toBeGreaterThan(0);
  });

  it('locked compute produces no research and no product income', () => {
    const { state, id } = setup({ compute: 80 });
    const lab = state.factions[id];
    const freeBefore = getFreeCompute(state, id);
    const outputBefore = getResearchOutput(state, id).total;
    const productBefore = getProductIncome(state, id).amount;
    quarter(state);
    expect(freeBefore).toBe(80);
    expect(getFreeCompute(state, id)).toBe(55);
    expect(getResearchOutput(state, id).total).toBeCloseTo(outputBefore - 25 * BALANCE.research.perCompute * getResearchOutput(state, id).multiplier, 5);
    expect(getProductIncome(state, id).amount).toBeCloseTo(productBefore * 55 / 80, 5);
    expect(getEconomyForecast(state, id)).toMatchObject({ computeTotal: lab.resources.compute, computeLocked: 25, computeFree: 55 });
  });

  it('waits, and says exactly what is missing: compute, capital, or both', () => {
    // Government compute-access agreements add compute during the quarter, so start well below the threshold.
    const { state, id } = setup({ compute: 20, capital: 60 });
    const lab = state.factions[id];
    expect(getRunRequirements(lab, 'cap_reliable_agent')!.threshold).toBe(45); // Reasoning
    lab.unlockedTechs.delete('cap_reasoning');
    lab.unlockedTechs.add('cap_agents'); // no compute perk: threshold 55
    expect(getRunStatus(state, id, 'cap_reliable_agent')).toMatchObject({ phase: 'waiting', missing: { compute: { need: 55, have: 20 }, capital: null } });
    expect(getCurrentProject(state, id, 'capability')!.run!.text).toBe('Waiting for 55 free compute (you have 20)');
    expect(getResearchForecast(state, id).capability.run!.text).toBe('Waiting for 55 free compute (you have 20)');
    quarter(state);
    expect(getTrainingRun(state, id)).toBeNull(); // still waiting; the pool kept accumulating
    expect(getResearchPool(lab, 'capability')).toBeGreaterThanOrEqual(500);

    lab.resources.compute = 70;
    lab.resources.capital = 5;
    expect(getRunStatus(state, id, 'cap_reliable_agent')!.text).toBe('Waiting for 12 capital (you have 5)');
    lab.resources.compute = 50;
    expect(getRunStatus(state, id, 'cap_reliable_agent')!.text).toBe('Waiting for 55 free compute (you have 50) and 12 capital (you have 5)');
    // Fixing it starts the run at the end of the quarter.
    lab.resources.compute = 70;
    lab.resources.capital = 50;
    expect(getRunStatus(state, id, 'cap_reliable_agent')).toMatchObject({ phase: 'starting' });
  });

  it('shows no run line until the pool covers the cost', () => {
    const { state, id } = setup();
    setResearchPool(state.factions[id], 'capability', 10);
    expect(getRunStatus(state, id, 'cap_reliable_agent')).toBeNull();
    expect(getCurrentProject(state, id, 'capability')!.run).toBeNull();
  });

  it('cannot be cancelled while it runs', () => {
    const { state, id } = setup();
    quarter(state);
    expect(cancelProject(state, id, 'capability')).toMatchObject({ ok: false });
    expect(getTrainingRun(state, id)).not.toBeNull();
  });

  it('runs one at a time, and the next starts after the first completes', () => {
    const { state, id } = setup({ compute: 90 });
    quarter(state, 1); quarter(state, 2); quarter(state, 3);
    expect(state.factions[id].unlockedTechs.has('cap_reliable_agent')).toBe(true);
    own(state, id, 'cap_closed_loop');
    expect(chooseResearch(state, id, 'cap_ai_researcher')).toEqual({ ok: true });
    setResearchPool(state.factions[id], 'capability', 900);
    state.factions[id].resources.capital = 60;
    quarter(state, 4);
    expect(getTrainingRun(state, id)).toMatchObject({ techId: 'cap_ai_researcher', lockedCompute: 35 });
  });

  it('keeps government milestones instant', () => {
    const state = createInitialState();
    const gov = state.factions.us_gov;
    expect(chooseResearch(state, gov.id, 'gov_model_eval_authority')).toEqual({ ok: true });
    setResearchPool(gov, 'safety', 500);
    quarter(state);
    expect(gov.unlockedTechs.has('gov_model_eval_authority')).toBe(true);
    expect(getTrainingRun(state, gov.id)).toBeNull();
    expect(advanceTrainingRuns(state, gov)).toEqual([]);
  });

  it('survives a save and load, and old saves have no run', () => {
    const { state, id } = setup();
    quarter(state);
    const loaded = deserializeState(JSON.parse(JSON.stringify(serializeState(state))));
    expect(getTrainingRun(loaded, id)).toEqual(getTrainingRun(state, id));
    expect(getFreeCompute(loaded, id)).toBe(getFreeCompute(state, id));
    quarter(loaded, 2); quarter(loaded, 3);
    expect(loaded.factions[id].unlockedTechs.has('cap_reliable_agent')).toBe(true);

    const json = JSON.parse(JSON.stringify(serializeState(createInitialState())));
    for (const f of Object.values(json.campaign.factions) as Array<Record<string, unknown>>) delete f.trainingRun;
    const old = deserializeState(json);
    expect(getTrainingRun(old, 'us_lab_a')).toBeNull();
  });

  it('plans the next run for scripted policies', () => {
    const { state, id } = setup();
    expect(getNextRunPlan(state, id)).toMatchObject({ techId: 'cap_reliable_agent', funded: expect.any(Number), running: false });
    expect(getNextRunPlan(state, id)!.funded).toBeGreaterThan(1);
    expect(getNextRunPlan(state, 'us_gov')).toBeNull();
  });
});

describe('the final run', () => {
  const finalSetup = (fork: string, compute = 100) => {
    const owned = ['cap_foundation_model', 'cap_reasoning', 'cap_reliable_agent', 'cap_supervised_automation', 'cap_ai_researcher', fork];
    const s = setup({ owned, compute, capital: 90, target: 'cap_agi_breakthrough' });
    s.state.campaign = ensureCampaignState(s.state);
    s.state.campaign!.factions[s.id].assuranceGeneration = 3;
    return s;
  };

  it('moves Verified build\'s +10 assurance from the purchase to the run completion', () => {
    const { state, id } = finalSetup('cap_verified_build'); // duration 3, capital 45
    const lab = state.factions[id];
    lab.safetyScore = 80;
    const gain = (): number => lab.safetyScore;
    quarter(state, 1);
    expect(getTrainingRun(state, id)).toMatchObject({ techId: 'cap_agi_breakthrough', endTurn: 4 });
    const duringRun = gain();
    quarter(state, 2); quarter(state, 3);
    expect(lab.unlockedTechs.has('cap_agi_breakthrough')).toBe(false);
    expect(lab.canDeployAgi).toBe(false);
    expect(gain() - duringRun).toBeLessThan(10); // validation only: no +10 yet
    const beforeCompletion = gain();
    quarter(state, 4);
    expect(lab.unlockedTechs.has('cap_agi_breakthrough')).toBe(true);
    expect(lab.canDeployAgi).toBe(true);
    // Generation 4 decays assurance, but the +10 is applied first, so the result is well above decay alone (plus validation).
    expect(gain()).toBeGreaterThan(beforeCompletion * (1 - getDecayRate(lab)) + 5);
  });

  it('becomes public one quarter after it starts, with one public log line, and stays private before', () => {
    const { state, id } = finalSetup('cap_crash_program'); // 2 quarters
    const observer = 'us_lab_b';
    quarter(state, 1); // starts at turn 1
    expect(getTrainingRun(state, id)!.endTurn).toBe(3);
    // The turn it started the run is not yet public, and a milestone other than the AGI run never is.
    expect(getObservedFaction(state, observer, id).trainingRun).toBeNull();
    expect(getObservedFaction(state, observer, id).deployment).toBe('No public announcement');
    expect(state.log.some((l) => l.includes('AGI-generation training run'))).toBe(false);
    quarter(state, 2); // one quarter after the start: public
    const seen = getObservedFaction(state, observer, id);
    expect(seen.trainingRun).toMatchObject({ techId: 'cap_agi_breakthrough', quartersLeft: 1, lockedCompute: null, source: 'public' });
    expect(seen.deployment).toMatch(/Training run under way/);
    expect(getObservedFaction(state, 'us_gov', id).trainingRun).not.toBeNull();
    expect(getObservedFaction(state, id, id).trainingRun).toMatchObject({ source: 'own', lockedCompute: 45 });
    const lines = state.log.filter((l) => l.includes('AGI-generation training run'));
    expect(lines).toHaveLength(1);
    expect(getVisibleLog(state, observer, lines)).toEqual(lines);
    quarter(state, 3);
    expect(state.log.filter((l) => l.includes('AGI-generation training run'))).toHaveLength(1);
  });

  it('is public from its start with Staged release (two quarters earlier)', () => {
    const { state, id } = finalSetup('cap_staged_release');
    quarter(state, 1);
    expect(getObservedFaction(state, 'us_lab_b', id).trainingRun).toMatchObject({ source: 'public' });
    expect(state.log.some((l) => l.includes('AGI-generation training run'))).toBe(true);
  });

  it('starts the staged release at run completion: band halves and product income is paid from then until launch', () => {
    const { state, id } = finalSetup('cap_staged_release'); // 3 quarters
    const campaign = ensureCampaignState(state).factions[id];
    quarter(state, 1); quarter(state, 2);
    expect(campaign.stagedReleaseSince).toBeUndefined();
    expect(stagedReleaseLive(state, id)).toBe(false);
    const fullBand = getLaunchRisk(state, id);
    quarter(state, 3); quarter(state, 4); // run ends at turn 4
    expect(state.factions[id].unlockedTechs.has('cap_agi_breakthrough')).toBe(true);
    expect(campaign.stagedReleaseSince).toBe(4);
    expect(stagedReleaseLive(state, id)).toBe(true);
    expect(getLaunchRisk(state, id).high - getLaunchRisk(state, id).low).toBeLessThan(fullBand.high - fullBand.low);
    const staged = getEconomyBreakdown(state, state.factions[id], 5).income;
    campaign.stagedReleaseSince = undefined;
    expect(staged - getEconomyBreakdown(state, state.factions[id], 5).income).toBeCloseTo(BALANCE.bets.stagedRelease.incomePerQuarter);
  });

  it('shows a run to a rival only through fresh inspection or espionage intel (other milestones)', () => {
    const { state, id } = setup();
    quarter(state);
    expect(getObservedTrainingRun(state, 'us_lab_b', id)).toBeNull();
    recordIntelligence(state, 'us_lab_b', id, 'publication');
    expect(getObservedTrainingRun(state, 'us_lab_b', id)).toBeNull();
    recordIntelligence(state, 'us_lab_b', id, 'espionage');
    expect(getObservedTrainingRun(state, 'us_lab_b', id)).toMatchObject({ techId: 'cap_reliable_agent', source: 'intel', lockedCompute: 25 });
    expect(getObservedFaction(state, 'us_lab_b', id).trainingRun!.name).toBe('Reliable agent');
    state.turn += 5; // the report expires
    expect(getObservedTrainingRun(state, 'us_lab_b', id)).toBeNull();
  });
});

describe('scarcity', () => {
  it('makes compute upkeep superlinear', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    const upkeepAt = (compute: number): number => {
      lab.resources.compute = compute;
      lab.resources.cybersecurity = 0;
      return getEconomyBreakdown(state, lab).upkeep;
    };
    expect(upkeepAt(80) / upkeepAt(40)).toBeCloseTo(Math.pow(2, BALANCE.economy.computeUpkeepExponent), 5);
    expect(upkeepAt(80) - upkeepAt(40)).toBeGreaterThan(upkeepAt(40) - upkeepAt(0));
  });

  it('runs a lab that builds, leases and launches products without thought short of capital', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    const campaign = ensureCampaignState(state).factions[lab.id];
    lab.resources.compute = 100;
    lab.resources.cybersecurity = 70;
    campaign.products = 3;
    campaign.leases = [{ endTurn: 99, compute: 10, upkeep: 3 }, { endTurn: 99, compute: 10, upkeep: 3 }];
    expect(getEconomyBreakdown(state, lab).net).toBeLessThan(2);
  });

  it('erodes trust, influence and cybersecurity toward their anchors instead of letting them pile up', () => {
    const state = createInitialState();
    const gov = state.factions.us_gov;
    gov.resources.trust = 100; gov.resources.influence = 100; gov.resources.cybersecurity = 100;
    const E = BALANCE.economy;
    const turn = (): void => resolveTurn(state, {}, mulberry32(3));
    turn();
    expect(gov.resources.trust).toBeLessThan(100 - (100 - E.trustAnchor) * E.trustDrift + 5);
    expect(gov.resources.influence).toBeLessThan(100);
    expect(gov.resources.cybersecurity).toBeLessThan(100);
  });
});
