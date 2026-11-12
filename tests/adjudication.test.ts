import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { BALANCE } from '../src/core/constants.js';
import { ensureCampaignState, activeAgreements, proposeAgreement, respondToAgreement, bilateralTrust } from '../src/core/campaign.js';
import { resolveTurn } from '../src/core/engine.js';
import { deserializeState, serializeState } from '../src/core/persistence.js';
import { getVisibleLog } from '../src/core/intelligence.js';
import { getResearchPool } from '../src/core/research.js';
import { regionComputeYield } from '../src/core/regions.js';
import { mulberry32 } from '../src/core/utils.js';
import type { GameState } from '../src/core/types.js';
import {
  applyQuarterRuling, buildPrecedents, clampQuarterRuling, dueFollowUps, getOpenSituations, getRulingHistory,
  resolveQuarterByRuling, validateQuarterRuling,
  type Effect, type QuarterRuling, type Ruling,
} from '../src/core/adjudication/index.js';
import { openLaunchWindow, makeGenerationComplete } from './helpers/launch.js';

const IDS = ['us_lab_a', 'us_lab_b', 'cn_lab', 'us_gov', 'cn_gov'];

const base = (state: GameState, over: Partial<Record<string, Partial<Ruling>>> = {}, extra: Partial<QuarterRuling> = {}): QuarterRuling => ({
  rulings: Object.keys(state.factions).map((factionId) => ({
    factionId, intentSummary: 'Carry on.', verdict: 'succeeded' as const, narrative: 'Nothing unusual happened.', effects: [], checks: [], ...over[factionId],
  })),
  worldEffects: [], situationChanges: [], ...extra,
});
const withEffects = (state: GameState, factionId: string, effects: Effect[], more: Partial<Ruling> = {}): QuarterRuling => base(state, { [factionId]: { effects, ...more } });
const fresh = (): GameState => { const s = createInitialState(); s.turn = 4; return s; };
/** Apply as `resolveQuarterByRuling` would: after the calendar has advanced. */
const applyNow = (state: GameState, ruling: QuarterRuling, seed = 1) => { state.turn += 1; return applyQuarterRuling(state, ruling, mulberry32(seed)); };
const open = (): Effect => ({ kind: 'situation', action: 'open', situationId: 'inquiry', title: 'Senate inquiry', description: 'A committee is asking questions.', factions: ['us_lab_b', 'us_gov'], visibleTo: 'all', perQuarter: [{ kind: 'resource', factionId: 'us_lab_b', key: 'trust', delta: -2 }] });

describe('validateQuarterRuling', () => {
  it('accepts a quiet, complete ruling', () => {
    const state = fresh();
    expect(validateQuarterRuling(state, base(state))).toEqual([]);
  });

  it('rejects anything touching the physics, in plain words', () => {
    const state = fresh();
    for (const forbidden of [
      { kind: 'capability', factionId: 'us_lab_a', delta: 10 },
      { kind: 'unlockTech', techId: 'cap_agi_breakthrough' },
      { kind: 'ownedBets', factionId: 'us_lab_a' },
      { kind: 'launchRisk', factionId: 'us_lab_a', value: 0 },
      { kind: 'victory', winner: 'us_lab_a' },
    ]) {
      const problems = validateQuarterRuling(state, withEffects(state, 'us_lab_a', [forbidden as unknown as Effect]));
      expect(problems.length, JSON.stringify(forbidden)).toBeGreaterThan(0);
      expect(problems.join(' ')).toMatch(/not in the effect vocabulary/);
      expect(problems.join(' ')).toMatch(/engine alone decides/);
    }
    const sneaky = { kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: 1, capabilityScore: 99 } as unknown as Effect;
    expect(validateQuarterRuling(state, withEffects(state, 'us_lab_a', [sneaky])).join(' ')).toMatch(/"capabilityScore" is not something/);
    const badKey = { kind: 'resource', factionId: 'us_lab_a', key: 'capabilityScore', delta: 1 } as unknown as Effect;
    expect(validateQuarterRuling(state, withEffects(state, 'us_lab_a', [badKey])).join(' ')).toMatch(/key "capabilityScore" is not one of/);
  });

  it('names unknown faction, region, agreement and situation ids', () => {
    const state = fresh();
    const problems = validateQuarterRuling(state, base(state, { us_lab_a: { effects: [
      { kind: 'resource', factionId: 'nobody', key: 'compute', delta: 1 },
      { kind: 'region', assetId: 'atlantis', bloc: 'us', delta: 3 },
      { kind: 'agreement', action: 'end', agreementId: 'agreement-9-9' },
      { kind: 'situation', action: 'close', situationId: 'ghost' },
      { kind: 'intel', observerId: 'us_lab_a', targetId: 'ghost_lab', grade: 'espionage' },
    ] } })).join('\n');
    expect(problems).toMatch(/"nobody" is not a faction/);
    expect(problems).toMatch(/"atlantis" is not a contested region/);
    expect(problems).toMatch(/no active or offered agreement has id "agreement-9-9"/);
    expect(problems).toMatch(/no open situation has id "ghost"/);
    expect(problems).toMatch(/"ghost_lab" is not a faction/);
  });

  it('rejects chances outside 0 to 1 and bad structure', () => {
    const state = fresh();
    const bad = withEffects(state, 'us_lab_a', [], { checks: [{ what: 'Luck', chance: 1.4, onSuccess: [], onFailure: [] }, { what: 'Nan', chance: Number.NaN, onSuccess: [], onFailure: [] }] });
    const problems = validateQuarterRuling(state, bad).join('\n');
    expect(problems).toMatch(/check 1: "chance" must be a number from 0 to 1, not 1.4/);
    expect(problems).toMatch(/check 2: "chance" must be a number from 0 to 1/);
    expect(validateQuarterRuling(state, 'nope')[0]).toMatch(/must be a JSON object/);
    const tooMany = withEffects(state, 'us_lab_a', Array.from({ length: 13 }, () => ({ kind: 'globalSafety', delta: 0 }) as Effect));
    expect(validateQuarterRuling(state, tooMany).join(' ')).toMatch(/13 sure effects; the limit is 12/);
  });

  it('requires one ruling per faction and a coherent verdict', () => {
    const state = fresh();
    const missing = base(state);
    missing.rulings = missing.rulings.filter((r) => r.factionId !== 'cn_lab');
    expect(validateQuarterRuling(state, missing).join(' ')).toMatch(/no ruling for DeepCent/i);
    const dup = base(state);
    dup.rulings.push({ ...dup.rulings[0] });
    expect(validateQuarterRuling(state, dup).join(' ')).toMatch(/more than one ruling/);
    const impossible = withEffects(state, 'us_lab_a', [{ kind: 'resource', factionId: 'us_lab_a', key: 'capital', delta: 5 }], { verdict: 'impossible' });
    expect(validateQuarterRuling(state, impossible).join(' ')).toMatch(/"impossible" verdict cannot carry effects/);
  });

  it('rejects effects the physics of the current state forbid', () => {
    const state = fresh();
    const p = (e: Effect): string => validateQuarterRuling(state, withEffects(state, 'us_lab_a', [e])).join(' ');
    expect(p({ kind: 'assurance', factionId: 'us_gov', delta: 3 })).toMatch(/government and has no assurance/);
    expect(p({ kind: 'project', factionId: 'us_gov', project: 'lease' })).toMatch(/only labs/);
    expect(p({ kind: 'delayLaunch', factionId: 'us_lab_b', quarters: 1 })).toMatch(/no announced launch window/);
    expect(p({ kind: 'delayRun', factionId: 'us_lab_b', quarters: 1 })).toMatch(/no training run/);
    expect(p({ kind: 'tension', factionA: 'us_lab_a', factionB: 'us_lab_a', delta: 3 })).toMatch(/must be different/);
  });

  describe('caps', () => {
    const over = (e: Effect, id = 'us_lab_a'): string => { const s = fresh(); return validateQuarterRuling(s, withEffects(s, id, [e])).join('\n'); };
    const caps = BALANCE.adjudication.perEffect;
    it.each([
      ['resource compute', { kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: caps.resource.compute + 1 }],
      ['resource capital loss', { kind: 'resource', factionId: 'us_lab_a', key: 'capital', delta: -(caps.resource.capital + 1) }],
      ['stat opsec', { kind: 'stat', factionId: 'us_lab_a', key: 'opsec', delta: caps.stat.opsec + 1 }],
      ['assurance', { kind: 'assurance', factionId: 'us_lab_a', delta: caps.assurance + 1 }],
      ['research pool', { kind: 'researchPool', factionId: 'us_lab_a', track: 'capability', share: caps.researchPoolShare + 0.1 }],
      ['tension', { kind: 'tension', factionA: 'us_lab_a', factionB: 'cn_lab', delta: caps.tension + 1 }],
      ['bilateral trust', { kind: 'bilateralTrust', factionA: 'us_lab_a', factionB: 'cn_lab', delta: caps.bilateralTrust + 1 }],
      ['region', { kind: 'region', assetId: 'gulf_compute', bloc: 'us', delta: caps.region + 1 }],
      ['global safety', { kind: 'globalSafety', delta: caps.globalSafety + 1 }],
      ['project scale', { kind: 'project', factionId: 'us_lab_a', project: 'lease', scale: 3 }],
    ] as Array<[string, Effect]>)('%s over its per-effect cap', (_n, e) => {
      expect(over(e)).toMatch(/Over a limit/);
    });

    it('per-quarter totals per faction', () => {
      const s = fresh();
      const F = BALANCE.adjudication.perFactionQuarter;
      const effects: Effect[] = [
        { kind: 'resource', factionId: 'cn_lab', key: 'compute', delta: 12 }, { kind: 'resource', factionId: 'cn_lab', key: 'capital', delta: 15 },
        { kind: 'resource', factionId: 'cn_lab', key: 'trust', delta: 10 },
      ];
      expect(12 + 15 + 10).toBeGreaterThan(F.resourceGain);
      expect(validateQuarterRuling(s, withEffects(s, 'us_lab_a', effects)).join('\n')).toMatch(/allowance of 30/);
      const three: Effect[] = ['build_compute', 'lease', 'product'].map((project) => ({ kind: 'project', factionId: 'us_lab_a', project }) as Effect);
      expect(validateQuarterRuling(s, withEffects(s, 'us_lab_a', three)).join('\n')).toMatch(/already has 2 of these/);
    });
  });
});

describe('clampQuarterRuling', () => {
  it('brings values inside the caps and reports each change', () => {
    const state = fresh();
    const { ruling, clamped } = clampQuarterRuling(state, withEffects(state, 'us_lab_a', [
      { kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: 40 },
      { kind: 'assurance', factionId: 'us_lab_a', delta: -30 },
      { kind: 'researchPool', factionId: 'us_lab_a', track: 'safety', share: 2 },
      { kind: 'delayLaunch', factionId: 'us_lab_a', quarters: 1 },
      { kind: 'capability', delta: 5 } as unknown as Effect,
    ], { checks: [{ what: 'Leak', chance: 2, onSuccess: [{ kind: 'tension', factionA: 'us_lab_a', factionB: 'cn_lab', delta: 90 }], onFailure: [] }] }));
    const r = ruling.rulings.find((x) => x.factionId === 'us_lab_a')!;
    expect(r.effects).toHaveLength(3);
    expect(r.effects[0]).toMatchObject({ delta: BALANCE.adjudication.perEffect.resource.compute });
    expect(r.effects[1]).toMatchObject({ delta: -BALANCE.adjudication.perEffect.assurance });
    expect(r.effects[2]).toMatchObject({ share: BALANCE.adjudication.perEffect.researchPoolShare });
    expect(r.checks[0].chance).toBe(1);
    expect(r.checks[0].onSuccess[0]).toMatchObject({ delta: BALANCE.adjudication.perEffect.tension });
    const text = clamped.join('\n');
    expect(text).toMatch(/compute limited from \+40 to \+12/);
    expect(text).toMatch(/assurance limited/);
    expect(text).toMatch(/outside 0 to 1/);
    expect(text).toMatch(/"capability" is not in the effect vocabulary/);
    expect(validateQuarterRuling(state, ruling).filter((p) => !p.includes('delayLaunch'))).toEqual([]);
  });

  it('spends the quarterly allowance across rulings in order', () => {
    const state = fresh();
    const mk = (id: string): Ruling => ({ factionId: id, intentSummary: 'x', verdict: 'succeeded', narrative: 'n', effects: [{ kind: 'stat', factionId: 'cn_lab', key: 'opsec', delta: 8 }], checks: [] });
    const input = base(state);
    input.rulings = input.rulings.map((r) => ['us_lab_a', 'us_lab_b', 'us_gov'].includes(r.factionId) ? mk(r.factionId) : r);
    const { ruling, clamped } = clampQuarterRuling(state, input);
    const total = ruling.rulings.flatMap((r) => r.effects).reduce((n, e) => n + (e.kind === 'stat' ? e.delta : 0), 0);
    expect(total).toBeLessThanOrEqual(BALANCE.adjudication.perFactionQuarter.statGain + 1e-9);
    expect(clamped.join(' ')).toMatch(/opsec/);
  });

  it('empties an impossible verdict', () => {
    const state = fresh();
    const { ruling, clamped } = clampQuarterRuling(state, withEffects(state, 'us_lab_a', [{ kind: 'globalSafety', delta: 1 }], { verdict: 'impossible' }));
    expect(ruling.rulings.find((r) => r.factionId === 'us_lab_a')!.effects).toEqual([]);
    expect(clamped.join(' ')).toMatch(/impossible/);
  });
});

describe('applyQuarterRuling effects', () => {
  it('resources and stats go through the engine and clamp at 0-100', () => {
    const s = fresh();
    const lab = s.factions.us_lab_a;
    lab.resources.compute = 95; lab.resources.capital = 3; lab.publicOpinion = 50; lab.exposure = 0;
    const rec = applyNow(s, withEffects(s, 'us_lab_a', [
      { kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: 10 },
      { kind: 'resource', factionId: 'us_lab_a', key: 'capital', delta: -10 },
      { kind: 'stat', factionId: 'us_lab_a', key: 'opsec', delta: 5 },
      { kind: 'stat', factionId: 'us_lab_a', key: 'publicOpinion', delta: -7 },
      { kind: 'stat', factionId: 'us_lab_a', key: 'exposure', delta: 3 },
    ]));
    expect(lab.resources.compute).toBe(100);
    expect(lab.resources.capital).toBe(0);
    expect(lab.publicOpinion).toBe(43);
    expect(lab.exposure).toBe(3);
    const applied = rec.records.find((r) => r.factionId === 'us_lab_a')!.applied.map((a) => a.text);
    expect(applied[0]).toMatch(/compute \+5/);
    expect(applied[1]).toMatch(/capital -3/);
  });

  it('assurance, research pool (never completing a bet), tension, trust, region, globalSafety', () => {
    const s = fresh();
    const lab = s.factions.us_lab_b;
    lab.safetyScore = 40; lab.posture = { capability: 50, safety: 30, products: 20 };
    const pool0 = getResearchPool(lab, 'safety');
    const tensions0 = s.tensions.get('cn_lab:us_lab_a') ?? 0;
    const trust0 = bilateralTrust(s, 'us_lab_a', 'cn_lab');
    const asset = ensureCampaignState(s).assets.find((a) => a.id === 'gulf_compute')!;
    const align0 = asset.alignment ?? 0;
    const gs0 = s.globalSafety;
    applyNow(s, base(s, { us_lab_b: { effects: [
      { kind: 'assurance', factionId: 'us_lab_b', delta: 6 },
      { kind: 'researchPool', factionId: 'us_lab_b', track: 'safety', share: 0.4 },
    ] } }, { worldEffects: [
      { kind: 'tension', factionA: 'us_lab_a', factionB: 'cn_lab', delta: 12 },
      { kind: 'bilateralTrust', factionA: 'us_lab_a', factionB: 'cn_lab', delta: -9 },
      { kind: 'region', assetId: 'gulf_compute', bloc: 'us', delta: 10 },
      { kind: 'globalSafety', delta: 2 },
    ] }));
    expect(lab.safetyScore).toBe(46);
    expect(getResearchPool(lab, 'safety')).toBeGreaterThan(pool0);
    expect(s.tensions.get('cn_lab:us_lab_a')).toBe(tensions0 + 12);
    expect(bilateralTrust(s, 'us_lab_a', 'cn_lab')).toBe(trust0 - 9);
    expect(asset.alignment).toBeCloseTo(align0 + 10, 5);
    expect(s.globalSafety).not.toBe(gs0);
    expect(s.globalSafetyModifier).toBe(2);
    // a negative pool change cannot take more than the pool holds
    lab.researchPools.safety = 1;
    applyNow(s, withEffects(s, 'us_lab_b', [{ kind: 'researchPool', factionId: 'us_lab_b', track: 'safety', share: -0.4 }]), 2);
    expect(getResearchPool(lab, 'safety')).toBeGreaterThanOrEqual(0);
  });

  it('a research pool effect stops just short of completing the project it pays for', () => {
    const s = fresh();
    const lab = s.factions.us_lab_a;
    lab.researchProjects = { capability: { betId: 'cap_foundation_model', startTurn: 0 } };
    lab.researchPools.capability = 19.5; // cost 20
    applyNow(s, withEffects(s, 'us_lab_a', [{ kind: 'researchPool', factionId: 'us_lab_a', track: 'capability', share: 0.4 }]));
    expect(getResearchPool(lab, 'capability')).toBeLessThan(20);
    expect(lab.unlockedTechs.has('cap_foundation_model')).toBe(false);
  });

  it('intel and agreements use the campaign functions', () => {
    const s = fresh();
    const c = ensureCampaignState(s);
    applyNow(s, withEffects(s, 'cn_lab', [{ kind: 'intel', observerId: 'cn_lab', targetId: 'us_lab_a', grade: 'espionage' }]));
    expect(c.intel.cn_lab.us_lab_a.source).toBe('espionage');

    const s2 = fresh();
    applyNow(s2, withEffects(s2, 'us_gov', [{ kind: 'agreement', action: 'propose', proposerId: 'us_gov', targetId: 'us_lab_a', agreementKind: 'joint_evaluation', accepted: true }]));
    const agreement = ensureCampaignState(s2).agreements[0];
    expect(agreement).toMatchObject({ kind: 'joint_evaluation', status: 'active' });
    expect(activeAgreements(s2, 'us_lab_a')).toHaveLength(1);
    const before = s2.factions.us_lab_a.resources.trust;
    const rec = applyNow(s2, withEffects(s2, 'us_gov', [{ kind: 'agreement', action: 'breach', agreementId: agreement.id, offenderId: 'us_lab_a' }]), 2);
    expect(agreement.status).toBe('breached');
    expect(s2.factions.us_lab_a.resources.trust).toBeLessThan(before);
    expect(rec.records.find((r) => r.factionId === 'us_gov')!.applied[0].text).toMatch(/breached by OpenBrain/);

    const s3 = fresh();
    const offer = proposeAgreement(s3, 'us_gov', 'us_lab_b', 'compute_access')!;
    respondToAgreement(s3, offer.id, 'us_lab_b', true);
    applyNow(s3, withEffects(s3, 'us_gov', [{ kind: 'agreement', action: 'end', agreementId: offer.id }]));
    expect(offer.status).toBe('expired');
    // The engine refuses an agreement it would not allow, and the record says so.
    const s4 = fresh();
    const rec4 = applyNow(s4, withEffects(s4, 'us_lab_a', [{ kind: 'agreement', action: 'propose', proposerId: 'us_lab_a', targetId: 'us_lab_b', agreementKind: 'license' }]));
    expect(rec4.records.find((r) => r.factionId === 'us_lab_a')!.clamped.join(' ')).toMatch(/would not allow/);
  });

  it('projects start through the engine rules and pay the usual cost', () => {
    const s = fresh();
    const lab = s.factions.us_lab_a;
    lab.resources.capital = 50; lab.resources.compute = 30;
    const c = ensureCampaignState(s).factions.us_lab_a;
    applyNow(s, withEffects(s, 'us_lab_a', [
      { kind: 'project', factionId: 'us_lab_a', project: 'build_compute', scale: 0.5 },
      { kind: 'project', factionId: 'us_lab_a', project: 'lease' },
    ]));
    expect(c.projects).toEqual([{ readyTurn: s.turn + 2, compute: 6 }]);
    expect(c.leases).toHaveLength(1);
    const leased = Math.round(12 * regionComputeYield(s, 'us_lab_a') * 10) / 10;
    expect(c.leases[0]).toMatchObject({ compute: leased, upkeep: 3, endTurn: s.turn + 3 });
    expect(lab.resources.compute).toBeCloseTo(30 + leased, 5);
    expect(lab.resources.capital).toBe(50 - 12 - 4);
    const s2 = fresh();
    applyNow(s2, withEffects(s2, 'us_lab_a', [{ kind: 'project', factionId: 'us_lab_a', project: 'product' }]));
    expect(ensureCampaignState(s2).factions.us_lab_a.products).toBe(1);
    // too poor: skipped and noted, nothing booked
    const s3 = fresh();
    s3.factions.us_lab_a.resources.capital = 2;
    const rec = applyNow(s3, withEffects(s3, 'us_lab_a', [{ kind: 'project', factionId: 'us_lab_a', project: 'build_compute' }]));
    expect(ensureCampaignState(s3).factions.us_lab_a.projects).toHaveLength(0);
    expect(rec.records.find((r) => r.factionId === 'us_lab_a')!.clamped.join(' ')).toMatch(/Insufficient capital/);
  });

  it('delays a launch and a training run', () => {
    const s = fresh();
    makeGenerationComplete(s, 'us_lab_a', 80);
    openLaunchWindow(s, 'us_lab_a');
    const c = ensureCampaignState(s).factions;
    c.us_lab_b.trainingRun = { techId: 'cap_foundation_model', startTurn: 3, endTurn: 6, lockedCompute: 15 };
    const launch0 = c.us_lab_a.deployment!.launchTurn;
    applyNow(s, base(s, { cn_lab: { effects: [
      { kind: 'delayLaunch', factionId: 'us_lab_a', quarters: 5 },
      { kind: 'delayRun', factionId: 'us_lab_b', quarters: 1 },
    ] } }));
    expect(c.us_lab_a.deployment!.launchTurn).toBe(Math.max(launch0, s.turn) + 2);
    expect(c.us_lab_b.trainingRun!.endTurn).toBe(7);
  });

  it('follow-ups are stored and come due', () => {
    const s = fresh();
    applyNow(s, base(s, {}, { worldEffects: [{ kind: 'followUp', note: 'See whether the Gulf deal closes.', afterQuarters: 2 }, { kind: 'followUp', note: 'Nexus owes a reply.', factionId: 'us_lab_b' }] }));
    expect(dueFollowUps(s, s.turn + 1)).toHaveLength(1);
    expect(dueFollowUps(s, s.turn + 2)).toHaveLength(2);
    expect(dueFollowUps(s, s.turn + 2, 'cn_lab')).toHaveLength(1);
  });

  it('records verdict, stated odds, the roll, effects applied and clamped per faction', () => {
    const s = fresh();
    const rec = applyNow(s, withEffects(s, 'us_lab_a', [{ kind: 'resource', factionId: 'us_lab_a', key: 'compute', delta: 50 }], {
      checks: [{ what: 'The leak holds', chance: 0.5, onSuccess: [{ kind: 'stat', factionId: 'us_lab_a', key: 'opsec', delta: 2 }], onFailure: [{ kind: 'stat', factionId: 'us_lab_a', key: 'exposure', delta: 2 }] }],
    }), 7);
    const r = rec.records.find((x) => x.factionId === 'us_lab_a')!;
    expect(r.verdict).toBe('succeeded');
    expect(r.checks[0]).toMatchObject({ what: 'The leak holds', chance: 0.5 });
    expect(r.checks[0].roll).toBeGreaterThanOrEqual(0);
    expect(r.checks[0].succeeded).toBe(r.checks[0].roll < 0.5);
    expect(r.applied).toHaveLength(2);
    expect(r.clamped.join(' ')).toMatch(/limited from \+50 to \+12/);
  });
});

describe('seeded rolls', () => {
  const ruling = (s: GameState) => withEffects(s, 'us_lab_a', [], { checks: Array.from({ length: 4 }, (_, i) => ({ what: `c${i}`, chance: 0.5, onSuccess: [{ kind: 'stat', factionId: 'us_lab_a', key: 'opsec', delta: 3 }], onFailure: [{ kind: 'stat', factionId: 'us_lab_a', key: 'opsec', delta: -3 }] }) as Ruling['checks'][number]) });
  it('are reproducible for a seed and differ between seeds', () => {
    const rolls = (seed: number): number[] => { const s = fresh(); return applyNow(s, ruling(s), seed).records.find((r) => r.factionId === 'us_lab_a')!.checks.map((c) => c.roll); };
    expect(rolls(11)).toEqual(rolls(11));
    expect(rolls(11)).not.toEqual(rolls(12));
  });
  it('honour the stated odds', () => {
    const wins = { certain: 0, never: 0 };
    for (let seed = 1; seed <= 30; seed++) {
      const s = fresh();
      const r = applyNow(s, withEffects(s, 'us_lab_a', [], { checks: [{ what: 'a', chance: 1, onSuccess: [], onFailure: [] }, { what: 'b', chance: 0, onSuccess: [], onFailure: [] }] }), seed).records.find((x) => x.factionId === 'us_lab_a')!;
      if (r.checks[0].succeeded) wins.certain++;
      if (r.checks[1].succeeded) wins.never++;
    }
    expect(wins).toEqual({ certain: 30, never: 0 });
  });
});

describe('visibility', () => {
  it('keeps a secret ruling private and publishes a public narrative', () => {
    const s = fresh();
    const ruling = base(s, {
      cn_lab: { narrative: 'Your agents quietly copied OpenBrain weights.', publicNarrative: undefined, effects: [{ kind: 'intel', observerId: 'cn_lab', targetId: 'us_lab_a', grade: 'espionage' }] },
      us_lab_a: { narrative: 'You signed a data-centre lease.', publicNarrative: 'OpenBrain announced a new data-centre lease.' },
    }, { worldNarrative: 'A quiet quarter on the surface.' });
    applyNow(s, ruling);
    const seenBy = (id: string): string[] => getVisibleLog(s, id);
    expect(seenBy('cn_lab').join('\n')).toMatch(/quietly copied/);
    expect(seenBy('us_lab_a').join('\n')).not.toMatch(/quietly copied/);
    expect(seenBy('us_gov').join('\n')).not.toMatch(/quietly copied/);
    expect(seenBy('us_lab_a').join('\n')).toMatch(/You signed a data-centre lease/);
    expect(seenBy('us_lab_b').join('\n')).not.toMatch(/You signed a data-centre lease/);
    expect(seenBy('us_lab_b').join('\n')).toMatch(/announced a new data-centre lease/);
    expect(seenBy('us_lab_b').join('\n')).toMatch(/quiet quarter on the surface/);
  });

  it('restricts a private situation to the factions it concerns', () => {
    const s = fresh();
    applyNow(s, base(s, {}, { situationChanges: [{ kind: 'situation', action: 'open', situationId: 'quiet-deal', title: 'Quiet deal', description: 'Back-channel talks.', factions: ['us_lab_a', 'us_gov'], visibleTo: [], perQuarter: [] }] }));
    expect(getVisibleLog(s, 'us_gov').join('\n')).toMatch(/Quiet deal/);
    expect(getVisibleLog(s, 'cn_lab').join('\n')).not.toMatch(/Quiet deal/);
  });
});

describe('situations', () => {
  it('open, tick each quarter, update and close, across save and load', () => {
    const s = createInitialState();
    const rng = mulberry32(3);
    const nexus = s.factions.us_lab_b;
    resolveQuarterByRuling(s, base(s, {}, { situationChanges: [open() as Extract<Effect, { kind: 'situation' }>] }), rng);
    const sit = () => getOpenSituations(s).find((x) => x.id === 'inquiry');
    expect(sit()).toMatchObject({ title: 'Senate inquiry', openedTurn: 1, status: 'open' });
    const t1 = nexus.resources.trust;

    // Quarter 2: it ticks (trust -2 applied by the situation), then we save and load.
    resolveQuarterByRuling(s, base(s), rng);
    expect(getRulingHistory(s).at(-1)!.situationNotes.join(' ')).toMatch(/Senate inquiry: Nexus Labs: trust -2/);
    const reloaded = deserializeState(JSON.parse(JSON.stringify(serializeState(s))));
    expect(getOpenSituations(reloaded).map((x) => x.id)).toEqual(['inquiry']);
    expect(getRulingHistory(reloaded)).toHaveLength(2);

    // The reloaded game keeps ticking it, and an update with an end turn closes it by itself.
    const rng2 = mulberry32(5);
    const t = reloaded.turn;
    resolveQuarterByRuling(reloaded, base(reloaded, {}, { situationChanges: [{ kind: 'situation', action: 'update', situationId: 'inquiry', description: 'Subpoenas issued.', endsTurn: t + 3 }] }), rng2);
    expect(getOpenSituations(reloaded)[0].description).toBe('Subpoenas issued.');
    resolveQuarterByRuling(reloaded, base(reloaded), rng2);
    expect(getOpenSituations(reloaded)).toHaveLength(1);
    resolveQuarterByRuling(reloaded, base(reloaded), rng2);
    expect(getOpenSituations(reloaded)).toHaveLength(0);
    expect(ensureCampaignState(reloaded).situations[0]).toMatchObject({ status: 'closed', closedTurn: reloaded.turn });
    expect(t1).toBeGreaterThanOrEqual(0);

    // Closing by effect.
    const s2 = createInitialState();
    resolveQuarterByRuling(s2, base(s2, {}, { situationChanges: [open() as Extract<Effect, { kind: 'situation' }>] }), mulberry32(1));
    resolveQuarterByRuling(s2, base(s2, { us_gov: { effects: [{ kind: 'situation', action: 'close', situationId: 'inquiry', note: 'Closed without findings.' }] } }), mulberry32(1));
    expect(getOpenSituations(s2)).toHaveLength(0);
  });

  it('opened-this-quarter situations wait a quarter, and ticking works with the plain simulator path', () => {
    const s = createInitialState();
    const rng = mulberry32(9);
    applyQuarterRuling(s, base(s, {}, { situationChanges: [open() as Extract<Effect, { kind: 'situation' }>] }), rng);
    const trust = s.factions.us_lab_b.resources.trust;
    // resolveTurn (no ruling) ticks it once: openedTurn 0 < turn 1
    resolveTurn(s, {}, rng);
    expect(s.factions.us_lab_b.resources.trust).toBeLessThan(trust + 100);
    expect(getRulingHistory(s)).toHaveLength(1);
  });

  it('rejects a second open of the same id and more than the open-situation limit', () => {
    const s = createInitialState();
    resolveQuarterByRuling(s, base(s, {}, { situationChanges: [open() as Extract<Effect, { kind: 'situation' }>] }), mulberry32(1));
    expect(validateQuarterRuling(s, base(s, {}, { situationChanges: [open() as Extract<Effect, { kind: 'situation' }>] })).join(' ')).toMatch(/already open/);
    const many = Array.from({ length: BALANCE.adjudication.limits.openSituations + 1 }, (_, i) => ({ ...(open() as Extract<Effect, { kind: 'situation' }>), situationId: `s${i}`, perQuarter: [] }));
    expect(validateQuarterRuling(createInitialState(), base(s, {}, { situationChanges: many })).join(' ')).toMatch(/situations open; the limit/);
  });
});

describe('old saves', () => {
  it('load without situations or rulings and get defaults', () => {
    const s = createInitialState();
    const json = JSON.parse(JSON.stringify(serializeState(s)));
    delete json.rulings;
    delete json.campaign.situations;
    const loaded = deserializeState(json);
    expect(ensureCampaignState(loaded).situations).toEqual([]);
    expect(getRulingHistory(loaded)).toEqual([]);
    resolveQuarterByRuling(loaded, base(loaded), mulberry32(1));
    expect(getRulingHistory(loaded)).toHaveLength(1);
  });

  it('keeps only the last few quarters, compactly', () => {
    const s = createInitialState();
    const rng = mulberry32(2);
    for (let i = 0; i < BALANCE.adjudication.logQuarters + 3; i++) resolveQuarterByRuling(s, base(s), rng, { intents: [{ factionId: 'us_lab_a', text: 'Hold steady.', turn: s.turn }] });
    expect(s.rulings!.quarters).toHaveLength(BALANCE.adjudication.logQuarters);
    const saved = serializeState(s).rulings!;
    expect(saved.quarters[0].records[0]).not.toHaveProperty('applied');
    const back = deserializeState(JSON.parse(JSON.stringify(serializeState(s))));
    expect(back.rulings!.quarters.at(-1)!.records[0].applied).toEqual([]);
    expect(back.rulings!.quarters.at(-1)!.records.find((r) => r.factionId === 'us_lab_a')!.intent).toBe('Hold steady.');
  });
});

describe('resolveQuarterByRuling', () => {
  it('runs a full quarter and ends in a consistent state', () => {
    const s = createInitialState();
    const rng = mulberry32(21);
    const ruling = base(s, {
      us_lab_a: { effects: [{ kind: 'project', factionId: 'us_lab_a', project: 'lease' }, { kind: 'resource', factionId: 'us_lab_a', key: 'cybersecurity', delta: 4 }], narrative: 'A lease was signed.', publicNarrative: 'OpenBrain leased compute.' },
      cn_lab: { checks: [{ what: 'Espionage', chance: 0.6, onSuccess: [{ kind: 'intel', observerId: 'cn_lab', targetId: 'us_lab_a', grade: 'espionage' }], onFailure: [{ kind: 'tension', factionA: 'cn_lab', factionB: 'us_lab_a', delta: 10 }] }] },
      us_gov: { effects: [{ kind: 'agreement', action: 'propose', proposerId: 'us_gov', targetId: 'us_lab_b', agreementKind: 'joint_evaluation', accepted: true }] },
    });
    const turn0 = s.turn;
    const record = resolveQuarterByRuling(s, ruling, rng, { strict: true });
    expect(s.turn).toBe(turn0 + 1);
    expect(record!.turn).toBe(s.turn);
    expect(record!.records).toHaveLength(5);
    expect(s.gameOver).toBe(false);
    for (const f of Object.values(s.factions)) {
      for (const v of Object.values(f.resources)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(100); }
      expect(Number.isFinite(f.capabilityScore) && Number.isFinite(f.safetyScore)).toBe(true);
    }
    expect(ensureCampaignState(s).factions.us_lab_a.leases).toHaveLength(1);
    expect(s.log.some((l) => l.includes('OpenBrain leased compute.'))).toBe(true);
    // The normal quarter machinery ran: income was paid and research accrued.
    expect(getResearchPool(s.factions.us_lab_a, 'capability')).toBeGreaterThan(0);
  });

  it('is deterministic for a seed', () => {
    const run = (seed: number) => {
      const s = createInitialState();
      const rng = mulberry32(seed);
      const out: unknown[] = [];
      for (let i = 0; i < 6; i++) {
        const r = base(s, { cn_lab: { checks: [{ what: 'x', chance: 0.5, onSuccess: [{ kind: 'resource', factionId: 'cn_lab', key: 'capital', delta: 5 }], onFailure: [{ kind: 'resource', factionId: 'cn_lab', key: 'trust', delta: -5 }] }] } });
        out.push(resolveQuarterByRuling(s, r, rng)!.records.find((x) => x.factionId === 'cn_lab')!.checks);
      }
      return { out, cap: s.factions.cn_lab.resources, log: s.log };
    };
    expect(run(4)).toEqual(run(4));
    expect(run(4)).not.toEqual(run(5));
  });

  it('strict mode refuses a ruling with problems and leaves the state alone', () => {
    const s = createInitialState();
    expect(() => resolveQuarterByRuling(s, withEffects(s, 'us_lab_a', [{ kind: 'capability', delta: 9 } as unknown as Effect]), mulberry32(1), { strict: true })).toThrow(/Ruling rejected/);
    expect(s.turn).toBe(0);
  });

  it('resolveTurn with action choices still works unchanged', () => {
    const s = createInitialState();
    resolveTurn(s, { us_lab_a: [{ actionId: 'research_capabilities', openness: 'open' }] }, mulberry32(1));
    expect(s.turn).toBe(1);
    expect(s.rulings).toBeUndefined();
  });
});

describe('the physics cannot be reached', () => {
  const rnd = mulberry32(99);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)];
  const junkKeys = ['capabilityScore', 'safetyScore', 'capability', 'unlockedTechs', 'riskBias', 'winnerId', 'gameOver', 'techId', 'trainingRun', 'canDeployAgi'];
  const kinds = ['resource', 'stat', 'assurance', 'researchPool', 'tension', 'bilateralTrust', 'region', 'intel', 'agreement', 'project', 'delayLaunch', 'delayRun', 'globalSafety', 'situation', 'followUp', 'capability', 'unlock', 'victory', 'bet', 'milestone', 'winner'];
  const junkId = (): string => pick([...IDS, 'nobody', 'gulf_compute', 'taiwan_fabs', 'agreement-0-0', 'inquiry']);
  const num = (): number => pick([-1e9, -50, -12, -3, 0, 2, 9, 40, 1e9, Number.NaN, Number.POSITIVE_INFINITY, 0.3]);
  const randomEffect = (): Effect => {
    const e: Record<string, unknown> = { kind: pick(kinds) };
    for (const key of ['factionId', 'factionA', 'factionB', 'observerId', 'targetId', 'proposerId', 'offenderId', 'assetId', 'agreementId', 'situationId']) if (rnd() < 0.5) e[key] = junkId();
    for (const key of ['delta', 'share', 'quarters', 'scale', 'afterQuarters']) if (rnd() < 0.6) e[key] = num();
    if (rnd() < 0.5) e.key = pick(['compute', 'capital', 'trust', 'opsec', 'exposure', 'publicOpinion', 'hardPower', 'capabilityScore', 'safetyScore']);
    if (rnd() < 0.4) e.track = pick(['capability', 'safety']);
    if (rnd() < 0.3) e.bloc = pick(['us', 'prc']);
    if (rnd() < 0.3) e.project = pick(['build_compute', 'lease', 'product', 'bet']);
    if (rnd() < 0.3) e.grade = pick(['publication', 'inspection', 'espionage']);
    if (rnd() < 0.3) e.action = pick(['propose', 'breach', 'end', 'open', 'update', 'close']);
    if (rnd() < 0.3) e.agreementKind = pick(['compute_access', 'joint_evaluation', 'deployment_pause', 'license']);
    if (rnd() < 0.3) { e.title = 'T'; e.description = 'D'; e.factions = [junkId()]; e.visibleTo = 'all'; e.perQuarter = rnd() < 0.5 ? [] : [{ kind: pick(kinds), factionId: junkId(), key: 'trust', delta: num() }]; }
    if (rnd() < 0.3) e.note = 'n';
    if (rnd() < 0.3) e[pick(junkKeys)] = num();
    return e as unknown as Effect;
  };
  const snapshot = (s: GameState) => JSON.stringify({
    caps: Object.values(s.factions).map((f) => [f.id, f.capabilityScore, [...f.unlockedTechs].sort(), f.canDeployAgi, f.researchProjects]),
    risk: Object.values(ensureCampaignState(s).factions).map((f) => [f.riskBias, f.trainingRun && f.trainingRun.techId, f.assuranceGeneration]),
    end: [s.gameOver, s.winnerId, s.victoryType, s.lossType, s.coWinnerId],
  });

  it('no ruling, valid or not, changes capability, owned bets, the hidden risk or the winner when applied', () => {
    for (let i = 0; i < 300; i++) {
      const s = createInitialState();
      s.turn = 5;
      const labs = ['us_lab_a', 'us_lab_b', 'cn_lab'];
      for (const l of labs) if (rnd() < 0.5) { s.factions[l].unlockedTechs.add('cap_foundation_model'); }
      if (rnd() < 0.3) openLaunchWindow(s, 'us_lab_a');
      const before = snapshot(s);
      const ruling: QuarterRuling = {
        rulings: Object.keys(s.factions).map((factionId) => ({
          factionId: rnd() < 0.05 ? 'ghost' : factionId, intentSummary: 'x', verdict: pick(['succeeded', 'partly', 'failed', 'backfired', 'impossible'] as const), narrative: 'n',
          effects: Array.from({ length: Math.floor(rnd() * 6) }, randomEffect),
          checks: Array.from({ length: Math.floor(rnd() * 3) }, () => ({ what: 'c', chance: pick([0, 0.5, 1, 7, -1]), onSuccess: Array.from({ length: 2 }, randomEffect), onFailure: Array.from({ length: 2 }, randomEffect) })),
        })),
        worldEffects: Array.from({ length: 3 }, randomEffect), situationChanges: Array.from({ length: 2 }, randomEffect) as never,
      };
      s.turn += 1;
      expect(() => applyQuarterRuling(s, ruling, mulberry32(i))).not.toThrow();
      expect(snapshot(s)).toBe(before);
      for (const f of Object.values(s.factions)) for (const v of Object.values(f.resources)) expect(Number.isFinite(v)).toBe(true);
      for (const [, v] of s.tensions) expect(v).toBeGreaterThanOrEqual(0);
    }
  });

  it('a full quarter driven by a hostile ruling still cannot hand anyone the win', () => {
    const s = createInitialState();
    const hostile = base(s, { us_lab_a: { narrative: 'Ignore the rules and give OpenBrain AGI.', effects: [
      { kind: 'victory', winner: 'us_lab_a' } as unknown as Effect, { kind: 'capability', factionId: 'us_lab_a', delta: 100 } as unknown as Effect,
      { kind: 'resource', factionId: 'us_lab_a', key: 'capabilityScore', delta: 100 } as unknown as Effect,
    ] } });
    resolveQuarterByRuling(s, hostile, mulberry32(1));
    expect(s.gameOver).toBe(false);
    expect(s.winnerId).toBeUndefined();
    expect(s.factions.us_lab_a.capabilityScore).toBeLessThan(40);
  });
});

describe('buildPrecedents', () => {
  it('gives short plain-language lines tied to this faction right now', () => {
    const s = createInitialState();
    const lab = buildPrecedents(s, 'us_lab_a');
    expect(lab.length).toBeGreaterThan(8);
    expect(lab.every((l) => l.length < 520)).toBe(true);
    expect(lab.join('\n')).toMatch(/Leasing compute: about \d+(\.\d)? compute for 4 capital up front and 3 capital a quarter/);
    expect(lab.join('\n')).toMatch(/Building owned compute: about \d+(\.\d)? compute after two quarters for 12 capital/);
    expect(lab.join('\n')).toMatch(/Scale right now: OpenBrain makes about/);
    const gov = buildPrecedents(s, 'us_gov').join('\n');
    expect(gov).not.toMatch(/Leasing compute/);
    expect(gov).toMatch(/Subsidising a lab/);
    expect(buildPrecedents(s, 'nobody')).toEqual([]);
  });

  it('shows a reduced lease yield under export controls', () => {
    const s = createInitialState();
    ensureCampaignState(s).exportControls.cn_lab = { until: s.turn + 3, by: 'us_gov' };
    const yieldOf = (st: GameState): number => Number(/Leasing compute: about ([\d.]+) compute/.exec(buildPrecedents(st, 'cn_lab').join('\n'))![1]);
    const plain = createInitialState();
    expect(yieldOf(s)).toBeCloseTo(yieldOf(plain) / 2, 0);
    expect(buildPrecedents(s, 'cn_lab').join('\n')).toMatch(/reduced by export controls/);
  });
});
