import { describe, expect, it } from 'vitest';
import { RESEARCH_BETS } from '../src/data/researchBets.js';
import {
  BASE_PERKS,
  aggregatePerks,
  availableChoices,
  betLines,
  betsFor,
  canStart,
  describePerks,
  forkGroups,
  getBet,
  isClosed,
  nextMilestone,
  pathTo,
  remainingCostTo,
} from '../src/core/researchBets.js';

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('research bets: data integrity', () => {
  it('has 47 nodes with unique ids (32 lab, 15 government)', () => {
    expect(RESEARCH_BETS).toHaveLength(47);
    expect(new Set(RESEARCH_BETS.map((b) => b.id)).size).toBe(47);
    expect(betsFor('lab')).toHaveLength(32);
    expect(betsFor('government')).toHaveLength(15);
  });

  it('every prerequisite and anyOf reference exists and is for the same faction type', () => {
    for (const b of RESEARCH_BETS) {
      for (const ref of [...b.prereqs, ...b.anyOf]) {
        const target = getBet(ref);
        expect(target, `${b.id} -> ${ref}`).toBeDefined();
        expect(target!.allowedFor).toEqual(b.allowedFor);
      }
    }
  });

  it('every node has a summary; every fork option has a tradeoff', () => {
    for (const b of RESEARCH_BETS) {
      expect(b.summary.length, b.id).toBeGreaterThan(10);
      expect(b.name.length, b.id).toBeGreaterThan(0);
      if (b.kind === 'fork') expect(b.tradeoff, b.id).toBeTruthy();
    }
  });

  it('keeps the eight milestone ids', () => {
    expect(ids(RESEARCH_BETS.filter((b) => b.kind === 'milestone')).sort()).toEqual(
      [
        'cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher', 'cap_agi_breakthrough',
        'gov_model_eval_authority', 'gov_incident_reporting_mandate',
        'gov_treaty_verification_protocols', 'gov_global_safety_backstop',
      ].sort(),
    );
  });

  it('lab forks have exactly three options, the government fork two', () => {
    const lab = forkGroups('lab');
    expect(lab.map((g) => g.id)).toEqual(['cap_build', 'cap_automate', 'cap_finish']);
    for (const g of lab) expect(g.options).toHaveLength(3);
    const gov = forkGroups('government');
    expect(gov).toHaveLength(1);
    expect(gov[0].options).toHaveLength(2);
    expect(gov[0].label).toBe('How you govern');
  });

  it('each lab milestone after the first requires one option of the preceding fork', () => {
    const lab = forkGroups('lab');
    expect(getBet('cap_reliable_agent')!.anyOf).toEqual(ids(lab[0].options));
    expect(getBet('cap_ai_researcher')!.anyOf).toEqual(ids(lab[1].options));
    expect(getBet('cap_agi_breakthrough')!.anyOf).toEqual(ids(lab[2].options));
    expect(getBet('gov_incident_reporting_mandate')!.anyOf).toEqual(ids(forkGroups('government')[0].options));
  });

  it('only cap_agi_breakthrough unlocks AGI', () => {
    const unlockers = RESEARCH_BETS.filter((b) => b.effects.some((e) => e.kind === 'unlockAgi'));
    expect(ids(unlockers)).toEqual(['cap_agi_breakthrough']);
  });

  it('bet lines have levels in order with the spec costs', () => {
    const lines = betLines('lab');
    expect(lines.map((l) => l.id)).toEqual([
      'safe_interp', 'safe_align', 'safe_control', 'safe_evals', 'ops_security',
    ]);
    for (const l of lines.filter((x) => x.id.startsWith('safe_'))) {
      expect(l.levels.map((b) => b.level)).toEqual([1, 2, 3]);
      expect(l.levels.map((b) => b.cost)).toEqual([40, 90, 160]);
      expect(l.levels.every((b) => b.track === 'safety')).toBe(true);
    }
    const sec = lines.find((l) => l.id === 'ops_security')!;
    expect(sec.levels.map((b) => b.cost)).toEqual([50, 110]);
    for (const l of betLines('government')) {
      expect(l.levels.map((b) => b.level)).toEqual([1, 2, 3]);
      expect(l.levels.map((b) => b.cost)).toEqual([40, 90, 160]);
    }
    expect(betLines('government').map((l) => [l.id, l.track])).toEqual([
      ['gov_oversight', 'safety'], ['gov_diplomacy', 'safety'], ['gov_program', 'capability'],
    ]);
  });

  it('costs, pools and flags match the spec tables', () => {
    const cost: Record<string, number> = {
      cap_foundation_model: 20, cap_scale: 60, cap_agents: 60, cap_reasoning: 60, cap_reliable_agent: 120,
      cap_closed_loop: 160, cap_supervised_automation: 160, cap_open_collaboration: 160, cap_ai_researcher: 260,
      cap_crash_program: 240, cap_verified_build: 240, cap_staged_release: 240, cap_agi_breakthrough: 500,
      ops_efficient_inference: 70, ops_datacenter_engineering: 80, ops_offensive_cyber: 90,
      pol_policy_shop: 50, pol_open_weights: 60,
      gov_model_eval_authority: 40, gov_incident_reporting_mandate: 90,
      gov_treaty_verification_protocols: 160, gov_global_safety_backstop: 260,
    };
    for (const [id, c] of Object.entries(cost)) expect(getBet(id)!.cost, id).toBe(c);
    for (const id of ['ops_security_1', 'ops_efficient_inference', 'ops_datacenter_engineering', 'ops_offensive_cyber']) {
      expect(getBet(id)!.track, id).toBe('capability');
    }
    for (const id of ['pol_policy_shop', 'pol_open_weights', 'safe_interp_1']) expect(getBet(id)!.track, id).toBe('safety');
    expect(getBet('pol_open_weights')!.irreversible).toBe(true);
    expect(RESEARCH_BETS.filter((b) => b.irreversible)).toHaveLength(1);
    expect(getBet('gov_model_eval_authority')!.track).toBe('safety');
  });

  it('milestone capability gains stay within the 0-100 score', () => {
    const gain = (id: string) =>
      getBet(id)!.effects.reduce((t, e) => t + (e.kind === 'capability' ? e.delta : 0), 0);
    const total = ['cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher', 'cap_agi_breakthrough']
      .map(gain).reduce((a, b) => a + b, 0);
    expect(total).toBe(76);
    expect(total + 3 * 6).toBeLessThanOrEqual(100);
  });
});

/** Buy the cheapest-legal way to each fork choice in turn and return the owned set and total cost. */
function playLab(build: string, automate: string, finish: string) {
  const owned = new Set<string>();
  let spent = 0;
  for (const id of [
    'cap_foundation_model', build, 'cap_reliable_agent', automate, 'cap_ai_researcher', finish, 'cap_agi_breakthrough',
  ]) {
    expect(canStart(owned, id, 'lab'), id).toBe(true);
    spent += getBet(id)!.cost;
    owned.add(id);
  }
  return { owned, spent };
}

describe('research bets: reaching AGI', () => {
  const builds = ['cap_scale', 'cap_agents', 'cap_reasoning'];
  const automates = ['cap_closed_loop', 'cap_supervised_automation', 'cap_open_collaboration'];
  const finishes = ['cap_crash_program', 'cap_verified_build', 'cap_staged_release'];

  it('a lab reaches cap_agi_breakthrough through all 27 fork combinations for 1360 each', () => {
    let n = 0;
    for (const b of builds) for (const a of automates) for (const f of finishes) {
      const { owned, spent } = playLab(b, a, f);
      expect(spent).toBe(1360);
      expect(owned.has('cap_agi_breakthrough')).toBe(true);
      n++;
    }
    expect(n).toBe(27);
  });

  it('cannot skip a milestone or a fork', () => {
    expect(canStart(new Set(), 'cap_reliable_agent', 'lab')).toBe(false);
    expect(canStart(new Set(['cap_foundation_model']), 'cap_reliable_agent', 'lab')).toBe(false);
    expect(canStart(new Set(['cap_foundation_model', 'cap_scale', 'cap_reliable_agent']), 'cap_agi_breakthrough', 'lab')).toBe(false);
  });

  it('a government finishes its lane for 610', () => {
    expect(remainingCostTo([], 'gov_global_safety_backstop', 'government')).toBe(40 + 60 + 90 + 160 + 260);
  });
});

describe('research bets: fork exclusivity and gating', () => {
  const base = ['cap_foundation_model', 'cap_scale'];

  it('taking one option closes the others and does not close itself', () => {
    expect(isClosed(base, 'cap_agents')).toBe(true);
    expect(isClosed(base, 'cap_reasoning')).toBe(true);
    expect(isClosed(base, 'cap_scale')).toBe(false);
    expect(isClosed(base, 'cap_closed_loop')).toBe(false);
    expect(isClosed(base, 'cap_foundation_model')).toBe(false);
    expect(canStart(base, 'cap_agents', 'lab')).toBe(false);
    expect(canStart(['cap_foundation_model'], 'cap_agents', 'lab')).toBe(true);
  });

  it('cannot start an owned node, an unknown id or a node for the other faction type', () => {
    expect(canStart(base, 'cap_scale', 'lab')).toBe(false);
    expect(canStart([], 'nope', 'lab')).toBe(false);
    expect(canStart([], 'cap_foundation_model', 'government')).toBe(false);
    expect(canStart([], 'gov_model_eval_authority', 'lab')).toBe(false);
  });

  it('bet levels must be bought in order', () => {
    expect(canStart([], 'safe_interp_1', 'lab')).toBe(true);
    expect(canStart([], 'safe_interp_2', 'lab')).toBe(false);
    expect(canStart(['safe_interp_1'], 'safe_interp_2', 'lab')).toBe(true);
    expect(canStart(['safe_interp_1'], 'safe_interp_3', 'lab')).toBe(false);
    expect(canStart(['safe_interp_1', 'safe_interp_2', 'safe_interp_3'], 'safe_interp_3', 'lab')).toBe(false);
  });

  it('government fork closes the other option', () => {
    const owned = ['gov_model_eval_authority', 'gov_hard_enforcement'];
    expect(canStart(['gov_model_eval_authority'], 'gov_light_touch', 'government')).toBe(true);
    expect(canStart(owned, 'gov_light_touch', 'government')).toBe(false);
    expect(canStart([], 'gov_light_touch', 'government')).toBe(false);
  });
});

describe('research bets: availableChoices', () => {
  const nodeIds = (choices: ReturnType<typeof availableChoices>['capability']) =>
    choices.filter((c) => c.type === 'node').map((c) => (c as { bet: { id: string } }).bet.id);

  it('at campaign start: the first milestone, projects and level I bets', () => {
    const c = availableChoices([], 'lab');
    expect(nodeIds(c.capability)).toEqual([
      'cap_foundation_model', 'ops_security_1', 'ops_efficient_inference', 'ops_datacenter_engineering', 'ops_offensive_cyber',
    ]);
    expect(nodeIds(c.safety)).toEqual([
      'safe_interp_1', 'safe_align_1', 'safe_control_1', 'safe_evals_1', 'pol_policy_shop', 'pol_open_weights',
    ]);
    expect(c.capability.some((x) => x.type === 'fork')).toBe(false);
  });

  it('after the foundation model: the build fork appears as one group of three', () => {
    const c = availableChoices(['cap_foundation_model'], 'lab');
    const forks = c.capability.filter((x) => x.type === 'fork');
    expect(forks).toHaveLength(1);
    const f = forks[0] as Extract<(typeof forks)[number], { type: 'fork' }>;
    expect(f.fork).toBe('cap_build');
    expect(f.label).toBe('How you build');
    expect(ids(f.options)).toEqual(['cap_scale', 'cap_agents', 'cap_reasoning']);
    expect(nodeIds(c.capability)).not.toContain('cap_foundation_model');
  });

  it('after a fork choice: the milestone is next and the closed options are gone', () => {
    const c = availableChoices(['cap_foundation_model', 'cap_agents'], 'lab');
    expect(c.capability.some((x) => x.type === 'fork')).toBe(false);
    expect(nodeIds(c.capability)).toContain('cap_reliable_agent');
  });

  it('shows the next bet level only, and splits government lanes by track', () => {
    const c = availableChoices(['safe_interp_1', 'safe_interp_2'], 'lab');
    expect(nodeIds(c.safety)).toContain('safe_interp_3');
    expect(nodeIds(c.safety)).not.toContain('safe_interp_1');
    const g = availableChoices([], 'government');
    expect(nodeIds(g.safety)).toEqual(['gov_model_eval_authority', 'gov_oversight_1', 'gov_diplomacy_1']);
    expect(nodeIds(g.capability)).toEqual(['gov_program_1']);
  });

  it('is empty once everything is owned', () => {
    const all = betsFor('lab').map((b) => b.id);
    // Owning every id including closed fork options is not a legal state, but nothing is startable.
    const c = availableChoices(all, 'lab');
    expect(c.capability).toEqual([]);
    expect(c.safety).toEqual([]);
  });
});

describe('research bets: aggregatePerks', () => {
  it('returns the neutral base for nothing, and ignores unknown ids', () => {
    expect(aggregatePerks([])).toEqual(BASE_PERKS);
    expect(aggregatePerks(['cap_foundation_model', 'unknown'])).toEqual(BASE_PERKS);
  });

  it('Agents + Closed loop + Interpretability II', () => {
    const p = aggregatePerks(['cap_agents', 'cap_closed_loop', 'safe_interp_1', 'safe_interp_2']);
    expect(p.researchMult).toBeCloseTo(1.1 * 1.22, 9);
    expect(p.productIncomePerProduct).toBe(1);
    expect(p.safetyDeficitDelta).toBe(8);
    expect(p.incidentChanceMult).toBeCloseTo(1.2, 9);
    expect(p.assuranceDecayDelta).toBeCloseTo(0.1, 9);
    expect(p.bandHalfWidthDelta).toBeCloseTo(-0.06, 9);
    expect(p.revealsBandHalf).toBe(false);
    expect(p.runThresholdDelta).toBe(0);
  });

  it('Scale + Supervised automation + Verified build + Interpretability III', () => {
    const p = aggregatePerks([
      'cap_scale', 'cap_supervised_automation', 'cap_verified_build', 'safe_interp_1', 'safe_interp_2', 'safe_interp_3',
    ]);
    expect(p.capabilityPerLaterMilestone).toBe(6);
    expect(p.computeResearchBonus).toBeCloseTo(0.15, 9);
    expect(p.runThresholdDelta).toBe(15);
    expect(p.runCapitalMult).toBeCloseTo(1.3, 9);
    expect(p.researchMult).toBeCloseTo(1.15, 9);
    expect(p.assuranceDecayDelta).toBeCloseTo(-0.1, 9);
    expect(p.bandHalfWidthDelta).toBeCloseTo(-0.03 - 0.04 - 0.15, 9);
    expect(p.finalRunAssurance).toBe(10);
    expect(p.finalRunDurationDelta).toBe(0);
    expect(p.finalRunCapitalMult).toBeCloseTo(1.5, 9);
    expect(p.revealsBandHalf).toBe(true);
  });

  it('multiplies stacking multipliers and sums stacking levels', () => {
    const p = aggregatePerks(['cap_reasoning', 'ops_efficient_inference', 'safe_evals_1', 'safe_evals_2', 'safe_evals_3', 'safe_align_3', 'safe_align_1', 'safe_align_2']);
    expect(p.productIncomeMult).toBeCloseTo(0.8 * 1.4, 9);
    expect(p.upkeepPerQuarter).toBe(2);
    expect(p.runThresholdDelta).toBe(-10);
    expect(p.validationSpeedMult).toBeCloseTo(1.15 ** 3 * 1.25, 9);
    expect(p.jointEvalMult).toBe(2);
    expect(p.shareSafetyBonus).toBe(6);
    expect(p.licenceEligible).toBe(true);
    expect(p.foreignMarketEligible).toBe(true);
    expect(p.assuranceDecayDelta).toBeCloseTo(-0.21, 9);
  });

  it('control line and security line', () => {
    const p = aggregatePerks(['safe_control_1', 'safe_control_2', 'safe_control_3', 'ops_security_1', 'ops_security_2']);
    expect(p.containedShare).toBeCloseTo(0.6, 9);
    expect(p.incidentDamageMult).toBeCloseTo(0.512, 9);
    expect(p.relaunchCooldownDelta).toBe(-2);
    expect(p.espionageDefenceMult).toBeCloseTo(0.36, 9);
    expect(p.upkeepPerQuarter).toBe(2);
  });

  it('open weights and government perks', () => {
    const ow = aggregatePerks(['pol_open_weights']);
    expect(ow.rivalCapabilityGrant).toBe(40);
    expect(ow.secretResearchBonusLost).toBe(true);
    expect(ow.regionDriftTowardBloc).toBe(true);
    const g = aggregatePerks(['gov_hard_enforcement', 'gov_oversight_1', 'gov_oversight_2', 'gov_diplomacy_3', 'gov_program_3'].flatMap((id) =>
      id === 'gov_oversight_2' ? ['gov_oversight_1', id] : id === 'gov_diplomacy_3' ? ['gov_diplomacy_1', 'gov_diplomacy_2', id] : id === 'gov_program_3' ? ['gov_program_1', 'gov_program_2', id] : [id]));
    expect(g.injunctionDelayDelta).toBe(1);
    expect(g.exportControlDurationDelta).toBe(2);
    expect(g.allLabTrustDelta).toBe(-10);
    expect(g.licenceFloorDelta).toBe(10);
    expect(g.licensedBandNarrowing).toBeCloseTo(0.06, 9);
    expect(g.inspectionIntelOnLicensed).toBe(true);
    expect(g.influencePerQuarter).toBe(6);
    expect(g.foreignAgreementUpkeepDelta).toBe(-1);
    expect(g.allianceWeightMult).toBe(2);
    expect(g.computeGrant).toBe(18);
    expect(g.hardPowerGrant).toBe(15);
    expect(g.hostsLabTrainingCompute).toBe(true);
  });
});

describe('research bets: nextMilestone and remainingCostTo', () => {
  it('nextMilestone walks the generations', () => {
    expect(nextMilestone([], 'lab')!.id).toBe('cap_foundation_model');
    expect(nextMilestone(['cap_foundation_model'], 'lab')!.id).toBe('cap_reliable_agent');
    expect(nextMilestone(['cap_foundation_model', 'cap_reliable_agent', 'cap_ai_researcher', 'cap_agi_breakthrough'], 'lab')).toBeNull();
    expect(nextMilestone([], 'government')!.id).toBe('gov_model_eval_authority');
  });

  it('cost to the final milestone from scratch, partway and with an owned fork option', () => {
    expect(remainingCostTo([], 'cap_agi_breakthrough', 'lab')).toBe(1360);
    expect(remainingCostTo(['cap_foundation_model'], 'cap_agi_breakthrough', 'lab')).toBe(1340);
    expect(remainingCostTo(['cap_foundation_model', 'cap_agents'], 'cap_reliable_agent', 'lab')).toBe(120);
    expect(remainingCostTo(['cap_foundation_model', 'cap_agents', 'cap_reliable_agent'], 'cap_agi_breakthrough', 'lab')).toBe(160 + 260 + 240 + 500);
    expect(remainingCostTo(['cap_agi_breakthrough'], 'cap_agi_breakthrough', 'lab')).toBe(0);
  });

  it('counts bet levels not yet owned and a fork option plus its prerequisites', () => {
    expect(remainingCostTo([], 'safe_interp_3', 'lab')).toBe(40 + 90 + 160);
    expect(remainingCostTo(['safe_interp_1'], 'safe_interp_3', 'lab')).toBe(90 + 160);
    expect(remainingCostTo([], 'cap_closed_loop', 'lab')).toBe(20 + 60 + 120 + 160);
  });

  it('is Infinity for a closed option, another faction type or an unknown id', () => {
    expect(remainingCostTo(['cap_foundation_model', 'cap_scale'], 'cap_agents', 'lab')).toBe(Infinity);
    expect(remainingCostTo([], 'gov_light_touch', 'lab')).toBe(Infinity);
    expect(remainingCostTo([], 'nope', 'lab')).toBe(Infinity);
  });

  it('pathTo lists purchases in an order that can be followed', () => {
    const path = pathTo([], 'cap_agi_breakthrough', 'lab')!;
    expect(path).toHaveLength(7);
    const owned = new Set<string>();
    for (const b of path) {
      expect(canStart(owned, b.id, 'lab'), b.id).toBe(true);
      owned.add(b.id);
    }
    expect(pathTo(['cap_agi_breakthrough'], 'cap_agi_breakthrough', 'lab')).toEqual([]);
  });
});

describe('research bets: describePerks', () => {
  it('lists nothing for neutral perks', () => {
    expect(describePerks({})).toEqual([]);
    expect(describePerks(BASE_PERKS)).toEqual([]);
  });

  it('describes non-neutral fields only', () => {
    const lines = describePerks(aggregatePerks(['cap_agents']));
    expect(lines).toContain('Research output +10%');
    expect(lines).toContain('Capital per product +1');
    expect(lines).toContain('Safety deficit +8');
    expect(lines).toContain('Incident chance +20%');
    expect(lines).toHaveLength(4);
    expect(describePerks(aggregatePerks(['cap_reasoning']))).toContain('Product income -20%');
  });

  it('every node with perks produces at least one line', () => {
    for (const b of RESEARCH_BETS) {
      if (Object.keys(b.perks).length === 0) continue;
      expect(describePerks(b.perks).length, b.id).toBeGreaterThan(0);
    }
  });
});
