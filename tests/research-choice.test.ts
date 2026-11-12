import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BALANCE } from '../src/core/constants.js';
import { createInitialState } from '../src/core/state.js';
import { resolveTurn } from '../src/core/engine.js';
import { chooseAiResearch } from '../src/ai/researchPolicy.js';
import { decideActionsHeuristic } from '../src/ai/decideActions.js';
import {
  cancelProject, chooseResearch, getCurrentProject, getStartableBets, pendingResearchChoices, whyCannotStart,
} from '../src/core/researchChoice.js';
import { getResearchForecast } from '../src/core/forecast.js';
import { getResearchOutput, getResearchPool, setResearchPool } from '../src/core/research.js';
import { getResearchMilestone } from '../src/core/researchStrategy.js';
import { getObservedFaction, getPublicResearch } from '../src/core/intelligence.js';
import { deserializeState, serializeState } from '../src/core/persistence.js';
import { ensureCampaignState, proposeAgreement, respondToAgreement } from '../src/core/campaign.js';
import { aggregatePerks } from '../src/core/researchBets.js';
import { POLICIES } from '../src/sim/policies.js';
import { mulberry32 } from '../src/core/utils.js';
import type { GameState } from '../src/core/types.js';

const rich = (state: GameState, id: string): void => {
  setResearchPool(state.factions[id], 'capability', 5000);
  setResearchPool(state.factions[id], 'safety', 5000);
  // Lab milestones complete through training runs (R4), which need free compute and capital.
  if (state.factions[id].type === 'lab') state.factions[id].resources.compute = 100;
  state.factions[id].resources.capital = 100;
};

/** Choose each bet in turn (one per track per quarter) with money no object, resolving a quarter after each batch. */
const drive = (state: GameState, id: string, picks: string[], seed = 1): void => {
  const rng = mulberry32(seed);
  for (const pick of picks) {
    rich(state, id);
    const result = chooseResearch(state, id, pick);
    expect(result, `${id} choosing ${pick}`).toEqual({ ok: true });
    // A lab milestone takes its training run's quarters; everything else completes in one.
    for (let quarter = 0; quarter < 8 && !state.factions[id].unlockedTechs.has(pick); quarter += 1) {
      rich(state, id);
      resolveTurn(state, {}, rng);
    }
    expect(state.factions[id].unlockedTechs.has(pick), `${id} completed ${pick}`).toBe(true);
  }
};

describe('choosing research', () => {
  it('starts a project on the bet\'s track, one per track, and shows it with cost, progress and ETA', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    expect(getCurrentProject(state, lab.id, 'capability')).toBeNull();
    expect(chooseResearch(state, lab.id, 'cap_foundation_model')).toEqual({ ok: true });
    const project = getCurrentProject(state, lab.id, 'capability')!;
    expect(project).toMatchObject({ betId: 'cap_foundation_model', cost: 20, progress: 0 });
    expect(project.etaQuarters).toBe(Math.ceil(20 / getResearchOutput(state, lab.id).capability));
    expect(getCurrentProject(state, lab.id, 'safety')).toBeNull();
    // A second capability project cannot start while one is running.
    const busy = chooseResearch(state, lab.id, 'ops_efficient_inference');
    expect(busy.ok).toBe(false);
    expect(chooseResearch(state, lab.id, 'cap_foundation_model')).toEqual({ ok: false, reason: 'Already in progress.' });
    setResearchPool(lab, 'capability', 7);
    expect(getCurrentProject(state, lab.id, 'capability')).toMatchObject({ progress: 7 });
    setResearchPool(lab, 'capability', 700);
    // A funded milestone is a training run: it starts at the end of this quarter and completes one quarter later.
    expect(getCurrentProject(state, lab.id, 'capability')).toMatchObject({ progress: 20, etaQuarters: 2, run: { phase: 'starting' } });
    // The forecast sees the project too.
    expect(getResearchForecast(state, lab.id).capability).toMatchObject({ targetId: 'cap_foundation_model', nextTechCost: 20, etaQuarters: 1 });
  });

  it('refuses what is not startable, with a plain reason', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    expect(whyCannotStart(lab, 'cap_scale')).toMatch(/Foundation model/);
    expect(whyCannotStart(lab, 'safe_interp_1')).toMatch(/Foundation model first/); // bets need the first milestone
    expect(whyCannotStart(lab, 'ops_efficient_inference')).toMatch(/Foundation model first/);
    expect(whyCannotStart(lab, 'safe_interp_2')).toMatch(/Foundation model|Interpretability I/);
    expect(whyCannotStart(lab, 'gov_light_touch')).toMatch(/not available/);
    expect(whyCannotStart(lab, 'nope')).toMatch(/Unknown/);
    expect(chooseResearch(state, lab.id, 'cap_reliable_agent').ok).toBe(false);
    lab.unlockedTechs.add('cap_foundation_model');
    expect(whyCannotStart(lab, 'safe_interp_2')).toMatch(/Interpretability I first/);
    expect(whyCannotStart(lab, 'cap_reliable_agent')).toMatch(/one of/);
    expect(chooseResearch(state, 'nobody', 'cap_scale')).toEqual({ ok: false, reason: 'Unknown faction.' });
    state.gameOver = true;
    expect(chooseResearch(state, lab.id, 'cap_scale').ok).toBe(false);
  });

  it('reports the tracks that wait for a decision', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    expect(pendingResearchChoices(state, lab.id)).toEqual(['capability']); // safety bets need the first milestone
    lab.unlockedTechs.add('cap_foundation_model');
    expect(pendingResearchChoices(state, lab.id)).toEqual(['capability', 'safety']);
    chooseResearch(state, lab.id, 'cap_scale');
    expect(pendingResearchChoices(state, lab.id)).toEqual(['safety']);
    chooseResearch(state, lab.id, 'safe_align_1');
    expect(pendingResearchChoices(state, lab.id)).toEqual([]);
    expect(pendingResearchChoices(state, 'us_gov')).toEqual(['safety']); // governments: the milestone only (program needs it)
    expect(pendingResearchChoices(state, 'nobody')).toEqual([]);
  });

  it('completes at the end of the quarter in which the pool covers the cost, and not before', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_b;
    lab.unlockedTechs.add('cap_foundation_model');
    chooseResearch(state, lab.id, 'ops_datacenter_engineering'); // 80 RP
    const income = getResearchOutput(state, lab.id).capability;
    expect(income).toBeLessThan(80); // one quarter of Nexus' output cannot pay for it ...
    expect(2 * income).toBeGreaterThanOrEqual(80);
    resolveTurn(state, {}, mulberry32(1));
    expect(lab.unlockedTechs.has('ops_datacenter_engineering')).toBe(false);
    expect(getCurrentProject(state, lab.id, 'capability')!.progress).toBeCloseTo(income, 5);
    resolveTurn(state, {}, mulberry32(2)); // ... two can
    expect(lab.unlockedTechs.has('ops_datacenter_engineering')).toBe(true);
    expect(getCurrentProject(state, lab.id, 'capability')).toBeNull();
    // The pool keeps the surplus.
    expect(getResearchPool(lab, 'capability')).toBeGreaterThan(2 * income - 80 - 1e-6);
  });

  it('never chooses for the player, on either track, however many quarters pass', () => {
    const state = createInitialState();
    const player = state.factions.us_lab_a;
    const rng = mulberry32(5);
    for (let i = 0; i < 6; i += 1) resolveTurn(state, {}, rng, player.id);
    expect(player.unlockedTechs.size).toBe(0);
    expect(player.researchProjects ?? {}).toEqual({});
    expect(getResearchPool(player, 'capability')).toBeGreaterThan(100);
    expect(pendingResearchChoices(state, player.id)).toEqual(['capability']);
  });

  it('cancels bets and milestones, but not a fork option once it is chosen', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    chooseResearch(state, lab.id, 'cap_foundation_model');
    expect(cancelProject(state, lab.id, 'capability')).toEqual({ ok: true });
    expect(getCurrentProject(state, lab.id, 'capability')).toBeNull();
    expect(cancelProject(state, lab.id, 'capability').ok).toBe(false);

    lab.unlockedTechs.add('cap_foundation_model');
    chooseResearch(state, lab.id, 'ops_datacenter_engineering');
    expect(cancelProject(state, lab.id, 'capability').ok).toBe(true);
    chooseResearch(state, lab.id, 'cap_agents');
    const locked = cancelProject(state, lab.id, 'capability');
    expect(locked.ok).toBe(false);
    expect(getCurrentProject(state, lab.id, 'capability')?.betId).toBe('cap_agents');
    // While the fork project runs, no sibling can be started on its track.
    expect(chooseResearch(state, lab.id, 'cap_scale').ok).toBe(false);
  });
});

describe('forks lock through the engine', () => {
  it('takes one option, closes the others for the campaign, and the next milestone needs any one of them', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    drive(state, lab.id, ['cap_foundation_model']);
    expect(whyCannotStart(lab, 'cap_reliable_agent')).toMatch(/one of/);
    drive(state, lab.id, ['cap_reasoning']);
    for (const closed of ['cap_scale', 'cap_agents']) {
      expect(whyCannotStart(lab, closed), closed).toMatch(/Closed: you already chose Reasoning/);
      expect(chooseResearch(state, lab.id, closed).ok).toBe(false);
    }
    expect(getStartableBets(lab, 'capability').map((b) => b.id)).toContain('cap_reliable_agent');
    drive(state, lab.id, ['cap_reliable_agent']);
    expect(getResearchMilestone(lab).index).toBe(2);
    // The second fork is a different group and is open.
    expect(whyCannotStart(lab, 'cap_closed_loop')).toBeNull();
  });

  it('lets a government take only one way to govern', () => {
    const state = createInitialState();
    const gov = state.factions.cn_gov;
    drive(state, gov.id, ['gov_model_eval_authority', 'gov_hard_enforcement']);
    expect(chooseResearch(state, gov.id, 'gov_light_touch').ok).toBe(false);
    expect(whyCannotStart(gov, 'gov_incident_reporting_mandate')).toBeNull();
  });

  it('keeps bet lines in order and requires the first milestone', () => {
    const state = createInitialState();
    const lab = state.factions.cn_lab;
    drive(state, lab.id, ['cap_foundation_model']);
    expect(chooseResearch(state, lab.id, 'safe_interp_3').ok).toBe(false);
    drive(state, lab.id, ['safe_interp_1', 'safe_interp_2', 'safe_interp_3']);
    expect(chooseResearch(state, lab.id, 'safe_interp_1').ok).toBe(false); // already owned
  });
});

describe('full campaigns through different fork combinations', () => {
  const MILESTONES = ['cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher', 'cap_agi_breakthrough'];

  it('OpenBrain: Reasoning, Supervised automation, Verified build', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    drive(state, lab.id, ['cap_foundation_model', 'cap_reasoning', 'cap_reliable_agent', 'cap_supervised_automation', 'cap_ai_researcher', 'cap_verified_build', 'cap_agi_breakthrough']);
    expect(lab.canDeployAgi).toBe(true);
    expect(getResearchMilestone(lab).index).toBe(4);
    const perks = aggregatePerks(lab.unlockedTechs);
    expect(perks.researchMult).toBeCloseTo(1.12 * 1.15);
    expect(perks.finalRunDurationDelta).toBe(0);
    expect(perks.finalRunCapitalMult).toBeCloseTo(1.5);
    expect(['cap_scale', 'cap_agents', 'cap_closed_loop', 'cap_open_collaboration', 'cap_crash_program', 'cap_staged_release'].some((id) => lab.unlockedTechs.has(id))).toBe(false);
    expect(getPublicResearch(state, lab.id).map((c) => c.betId)).toEqual(['cap_reasoning', 'cap_supervised_automation', 'cap_verified_build']);
    // Every milestone was a generation: assurance decayed at each, and the bet-line decay deltas applied.
    expect(ensureCampaignState(state).factions[lab.id].assuranceGeneration).toBe(4);
  });

  it('Nexus: Agents, Closed loop, Crash program', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_b;
    drive(state, lab.id, ['cap_foundation_model', 'cap_agents', 'cap_reliable_agent', 'cap_closed_loop', 'cap_ai_researcher', 'cap_crash_program', 'cap_agi_breakthrough']);
    expect(lab.canDeployAgi).toBe(true);
    const perks = aggregatePerks(lab.unlockedTechs);
    expect(perks.researchMult).toBeCloseTo(1.1 * 1.22);
    expect(perks.launchRiskDelta).toBeCloseTo(0.16);
    expect(perks.assuranceDecayDelta).toBeCloseTo(0.1);
    expect(MILESTONES.every((id) => lab.unlockedTechs.has(id))).toBe(true);
  });

  it('DeepCent: Scale, Open collaboration, Staged release', () => {
    const state = createInitialState();
    const lab = state.factions.cn_lab;
    drive(state, lab.id, ['cap_foundation_model', 'cap_scale', 'cap_reliable_agent', 'cap_open_collaboration', 'cap_ai_researcher', 'cap_staged_release', 'cap_agi_breakthrough']);
    expect(lab.canDeployAgi).toBe(true);
    const perks = aggregatePerks(lab.unlockedTechs);
    expect(perks.stagedRelease).toBe(true);
    expect(perks.rivalSpilloverShare).toBeCloseTo(0.3);
    // Scale gives +6 capability at each milestone completed after it: reliable agent, AI researcher, breakthrough.
    expect(lab.capabilityScore).toBeGreaterThan(state.factions.us_lab_a.capabilityScore);
  });

  it('a government finishes its four milestones with a fork and bets in between', () => {
    const state = createInitialState();
    const gov = state.factions.us_gov;
    drive(state, gov.id, ['gov_model_eval_authority', 'gov_light_touch', 'gov_incident_reporting_mandate', 'gov_oversight_1', 'gov_diplomacy_1', 'gov_treaty_verification_protocols', 'gov_global_safety_backstop']);
    expect(getResearchMilestone(gov).index).toBe(4);
    expect(gov.safetyScore).toBeGreaterThan(35);
    const compute = gov.resources.compute;
    drive(state, gov.id, ['gov_program_1']);
    expect(gov.resources.compute).toBeGreaterThanOrEqual(compute + 6 - 1e-9);
  });
});

describe('research choices are public', () => {
  it('shows any observer which forks and irreversible bets a rival has taken, and nothing else', () => {
    const state = createInitialState();
    const rival = state.factions.cn_lab;
    drive(state, rival.id, ['cap_foundation_model', 'cap_scale', 'safe_align_1', 'pol_open_weights']);
    for (const observer of ['us_lab_a', 'us_gov', 'cn_lab']) {
      const seen = getObservedFaction(state, observer, rival.id).publicResearch;
      expect(seen.map((c) => c.betId), observer).toEqual(['cap_scale', 'pol_open_weights']);
    }
    expect(getPublicResearch(state, rival.id)[0]).toMatchObject({ name: 'Scale', forkLabel: 'How you build' });
    expect(getObservedFaction(state, 'us_lab_a', 'us_lab_b').publicResearch).toEqual([]);
    expect(state.log.some((l) => l.includes('committed to Scale'))).toBe(true);
  });
});

describe('persistence', () => {
  it('round-trips projects, public choices and owned bets', () => {
    const state = createInitialState();
    const lab = state.factions.us_lab_a;
    drive(state, lab.id, ['cap_foundation_model', 'cap_reasoning']);
    setResearchPool(lab, 'capability', 3);
    chooseResearch(state, lab.id, 'ops_security_1');
    chooseResearch(state, lab.id, 'safe_interp_1');
    const loaded = deserializeState(JSON.parse(JSON.stringify(serializeState(state))));
    const again = loaded.factions.us_lab_a;
    expect(again.researchProjects).toEqual(lab.researchProjects);
    expect(again.researchTargets).toEqual({ capability: 'ops_security_1', safety: 'safe_interp_1' });
    expect([...again.unlockedTechs].sort()).toEqual([...lab.unlockedTechs].sort());
    expect(getPublicResearch(loaded, lab.id)).toEqual(getPublicResearch(state, lab.id));
    expect(getCurrentProject(loaded, lab.id, 'capability')).toEqual(getCurrentProject(state, lab.id, 'capability'));
    // The fork stays locked after a reload.
    expect(chooseResearch(loaded, lab.id, 'cap_scale').ok).toBe(false);
  });

  it('keeps old owned ids as inert history, carries the milestones, drops old goals and starts bets from there', () => {
    const state = createInitialState();
    const json = JSON.parse(JSON.stringify(serializeState(state)));
    const lab = json.factions.us_lab_a;
    lab.unlockedTechs = ['cap_foundation_model', 'cap_tool_use', 'cap_reliable_agent', 'safe_evals_framework', 'safe_sandboxing'];
    lab.researchTargets = { capability: 'cap_agi_breakthrough', safety: 'safe_automated_research' };
    lab.researchTarget = 'cap_agi_breakthrough';
    delete lab.researchProjects;
    json.factions.us_gov.unlockedTechs = ['gov_model_eval_authority', 'gov_frontier_audit_labs'];
    const loaded = deserializeState(json);
    const old = loaded.factions.us_lab_a;
    expect(old.unlockedTechs.has('cap_tool_use')).toBe(true); // history, kept
    expect(getResearchMilestone(old).index).toBe(2);
    expect(aggregatePerks(old.unlockedTechs)).toEqual(aggregatePerks([]));
    expect(old.researchTargets).toEqual({});
    expect(old.researchTarget).toBeUndefined();
    expect(pendingResearchChoices(loaded, old.id)).toEqual(['capability', 'safety']);
    expect(chooseResearch(loaded, old.id, 'cap_closed_loop').ok).toBe(true); // reliable agent owned: the automation fork is open
    expect(getResearchMilestone(loaded.factions.us_gov).index).toBe(1);
    expect(chooseResearch(loaded, 'us_gov', 'gov_light_touch').ok).toBe(true);
    expect(ensureCampaignState(loaded).factions.us_lab_a.publicResearch).toEqual([]);
  });
});

describe('scripted research choices', () => {
  // Personas are tested without the seeded second-choice deviation, which has its own test below.
  const deviation = BALANCE.bets.ai.deviation;
  beforeEach(() => { BALANCE.bets.ai.deviation = 0; });
  afterEach(() => { BALANCE.bets.ai.deviation = deviation; });
  const OPS = ['ops_datacenter_engineering', 'ops_security_1', 'ops_security_2', 'ops_efficient_inference', 'ops_offensive_cyber'];
  /** Let a faction pick for itself, with unlimited pools, until it stops choosing; returns the order picked. */
  const play = (state: GameState, id: string, seed: number, rounds = 40): string[] => {
    const rng = mulberry32(seed);
    const picked: string[] = [];
    for (let i = 0; i < rounds; i += 1) {
      rich(state, id);
      const started = chooseAiResearch(state, id, rng);
      const running = state.campaign?.factions[id]?.trainingRun != null;
      if (started.length === 0 && pendingResearchChoices(state, id).length === 0 && !running) break;
      picked.push(...started);
      resolveTurn(state, {}, rng);
      if (state.gameOver) break;
    }
    return picked;
  };
  const forkPicks = (picked: string[]): string[] => picked.filter((id) => ['cap_scale', 'cap_agents', 'cap_reasoning', 'cap_closed_loop', 'cap_supervised_automation', 'cap_open_collaboration', 'cap_crash_program', 'cap_verified_build', 'cap_staged_release', 'gov_light_touch', 'gov_hard_enforcement'].includes(id));

  it('OpenBrain takes Reasoning, Supervised automation and Verified build, and goes deep on Alignment and Interpretability', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const state = createInitialState();
      const picked = play(state, 'us_lab_a', seed);
      expect(forkPicks(picked), `seed ${seed}`).toEqual(['cap_reasoning', 'cap_supervised_automation', 'cap_verified_build']);
      for (const id of ['safe_align_3', 'safe_interp_3']) expect(picked, `seed ${seed}`).toContain(id);
      expect(state.factions.us_lab_a.canDeployAgi).toBe(true);
    }
  });

  it('Nexus takes Agents, Closed loop, Crash program and Efficient inference, and stays thin on safety', () => {
    const state = createInitialState();
    const picked = play(state, 'us_lab_b', 3);
    expect(forkPicks(picked)).toEqual(['cap_agents', 'cap_closed_loop', 'cap_crash_program']);
    expect(picked).toContain('ops_efficient_inference');
    const levels = (ids: string[]): number => ids.filter((id) => /^safe_(interp|align|control|evals)_/.test(id)).length;
    const openBrain = play(createInitialState(), 'us_lab_a', 3);
    expect(levels(openBrain)).toBe(12);
    expect(levels(picked)).toBeLessThan(levels(openBrain) - 3);
    expect(picked).not.toContain('safe_interp_3');
    expect(picked).not.toContain('safe_align_3');
    expect(picked).not.toContain('pol_open_weights');
  });

  it('DeepCent takes Scale, Datacenter engineering and Security, and Closed loop unless it holds an agreement', () => {
    const state = createInitialState();
    const picked = play(state, 'cn_lab', 4);
    expect(forkPicks(picked)[0]).toBe('cap_scale');
    expect(picked).toEqual(expect.arrayContaining(['ops_datacenter_engineering', 'ops_security_1', 'ops_security_2']));

    // Without an agreement, Closed loop.
    const alone = createInitialState();
    for (const id of ['cap_foundation_model', 'cap_scale', 'cap_reliable_agent', ...OPS]) alone.factions.cn_lab.unlockedTechs.add(id);
    expect(chooseAiResearch(alone, 'cn_lab', mulberry32(1))).toContain('cap_closed_loop');

    // With an active agreement, Open collaboration is the better automation bet.
    const partnered = createInitialState();
    partnered.factions.cn_lab.unlockedTechs.add('safe_evals_1');
    const offer = proposeAgreement(partnered, 'cn_gov', 'cn_lab', 'joint_evaluation')!;
    respondToAgreement(partnered, offer.id, 'cn_lab', true);
    for (const id of ['cap_foundation_model', 'cap_scale', 'cap_reliable_agent', ...OPS]) partnered.factions.cn_lab.unlockedTechs.add(id);
    expect(chooseAiResearch(partnered, 'cn_lab', mulberry32(1))).toContain('cap_open_collaboration');
  });

  it('governments follow their defaults', () => {
    const us = createInitialState();
    const usPicked = play(us, 'us_gov', 1);
    expect(forkPicks(usPicked)).toEqual(['gov_light_touch']);
    expect(usPicked).toEqual(expect.arrayContaining(['gov_oversight_3', 'gov_global_safety_backstop']));
    const cn = createInitialState();
    const cnPicked = play(cn, 'cn_gov', 1);
    expect(forkPicks(cnPicked)).toEqual(['gov_hard_enforcement']);
    expect(cnPicked).toEqual(expect.arrayContaining(['gov_program_3']));
  });

  it('sometimes takes its second choice of a fork, by a seeded roll that is the same all game', () => {
    BALANCE.bets.ai.deviation = 1;
    const state = createInitialState();
    const picked = play(state, 'us_lab_a', 3);
    expect(forkPicks(picked)).not.toEqual(['cap_reasoning', 'cap_supervised_automation', 'cap_verified_build']);
    expect(forkPicks(picked)).toHaveLength(3);
    BALANCE.bets.ai.deviation = 0.2;
    // Over many seeds the persona's first choice still dominates.
    let first = 0;
    for (let seed = 1; seed <= 30; seed += 1) {
      if (forkPicks(play(createInitialState(), 'us_lab_b', seed))[0] === 'cap_agents') first += 1;
    }
    expect(first).toBeGreaterThan(15);
    expect(first).toBeLessThan(30);
  });

  it('varies between games by seed but is consistent within one', () => {
    const orders = new Set<string>();
    for (let seed = 1; seed <= 12; seed += 1) {
      const state = createInitialState();
      const first = play(state, 'us_lab_b', seed).join(',');
      orders.add(first);
      const again = createInitialState();
      expect(play(again, 'us_lab_b', seed).join(',')).toBe(first);
    }
    expect(orders.size).toBeGreaterThan(1);
  });

  it('decideActionsHeuristic starts projects for a scripted faction, and the passive policy picks nothing', async () => {
    const state = createInitialState();
    decideActionsHeuristic(state, 'us_lab_a', mulberry32(1));
    expect(getCurrentProject(state, 'us_lab_a', 'capability')?.betId).toBe('cap_foundation_model');

    const passive = createInitialState();
    for (const id of Object.keys(passive.factions)) await POLICIES.passive(passive, id, mulberry32(1));
    for (const f of Object.values(passive.factions)) expect(f.researchProjects ?? {}, f.id).toEqual({});

    const rush = createInitialState();
    await POLICIES.rush(rush, 'us_lab_a', mulberry32(1));
    expect(getCurrentProject(rush, 'us_lab_a', 'capability')?.betId).toBe('cap_foundation_model');
    const random = createInitialState();
    await POLICIES.randomLegal(random, 'us_lab_a', mulberry32(1));
    expect(getCurrentProject(random, 'us_lab_a', 'capability')).not.toBeNull();
  });

  it('the harness styles pick differently: rush skips safety bets, safetyFirst takes them', async () => {
    const take = async (policy: 'rush' | 'safetyFirst' | 'balanced'): Promise<string[]> => {
      const state = createInitialState();
      const picked: string[] = [];
      const rng = mulberry32(2);
      for (let i = 0; i < 12; i += 1) {
        rich(state, 'us_lab_a');
        await POLICIES[policy](state, 'us_lab_a', rng);
        for (const track of ['capability', 'safety'] as const) {
          const p = getCurrentProject(state, 'us_lab_a', track);
          if (p) picked.push(p.betId);
        }
        resolveTurn(state, {}, rng);
      }
      return [...new Set(picked)];
    };
    const rush = await take('rush');
    const safe = await take('safetyFirst');
    expect(rush.some((id) => id.startsWith('safe_'))).toBe(false);
    expect(safe.some((id) => id.startsWith('safe_'))).toBe(true);
    expect(rush).toContain('cap_agents');
    expect(safe).toContain('cap_reasoning');
  });
});
