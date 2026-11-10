import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { resolveTurn } from '../src/core/engine.js';
import { BALANCE } from '../src/core/constants.js';
import {
  ensureCampaignState, getEconomyBreakdown, marketAccess, proposeAgreement, respondToAgreement, tickEconomy,
} from '../src/core/campaign.js';
import { getEconomyForecast } from '../src/core/forecast.js';
import { getActionIssue, describeActionPlan, validateActionPlan } from '../src/core/actionRules.js';
import {
  REGION_ASSET_IDS, alignmentToward, chooseRegionMove, contestedAssets, getRegionEffects, noteRegionShock, regionComputeYield,
  regionControl, resolveRegionId, shiftAlignment, tickRegions, gulfLeaseDiscount, courtShift,
} from '../src/core/regions.js';
import { serializeState, deserializeState } from '../src/core/persistence.js';
import { EXPANDED_EVENTS } from '../src/data/eventsExpanded.js';
import { selectCampaignEvent, resolveCampaignEvent } from '../src/core/campaignEvents.js';
import { applyEventEffects } from '../src/core/eventEffects.js';
import { formatSingleEffect } from '../src/core/effectFormatter.js';
import { decideActionsHeuristic } from '../src/ai/decideActions.js';
import { summarizeBatch } from '../src/sim/metrics.js';
import { runGame } from '../src/sim/runGame.js';
import type { ActionChoice, GameState } from '../src/core/types.js';
import { neutralRegions } from './helpers/regions.js';

const R = BALANCE.regions;
const alignmentOf = (s: GameState, id: string): number => ensureCampaignState(s).assets.find((a) => a.id === id)!.alignment!;
const setAlignment = (s: GameState, id: string, value: number): void => { ensureCampaignState(s).assets.find((a) => a.id === id)!.alignment = value; };
const setStrength = (s: GameState, ids: string[], value: number): void => {
  for (const id of ids) { s.factions[id].resources.influence = value; s.factions[id].resources.trust = value; }
};
const US = ['us_lab_a', 'us_lab_b', 'us_gov'], PRC = ['cn_lab', 'cn_gov'];
const court = (target: string, extra: Partial<ActionChoice> = {}): ActionChoice => ({ actionId: 'court_region', openness: 'open', targetRegionId: target, ...extra });
const pressure = (target: string): ActionChoice => ({ actionId: 'pressure_region', openness: 'open', targetRegionId: target });

describe('contested assets', () => {
  it('ships the five regions with coordinates, a contested flag and a starting alignment', () => {
    const s = createInitialState();
    const assets = contestedAssets(s);
    expect(assets.map((a) => a.id).sort()).toEqual([...REGION_ASSET_IDS].sort());
    const by = Object.fromEntries(assets.map((a) => [a.id, a]));
    expect(by.taiwan_fabs).toMatchObject({ kind: 'fab', longitude: 121, latitude: 24, contested: true, alignment: 35 });
    expect(by.netherlands_litho).toMatchObject({ kind: 'lithography', longitude: 5, latitude: 52, alignment: 45 });
    expect(by.gulf_compute).toMatchObject({ kind: 'compute', longitude: 54, latitude: 24, alignment: 5 });
    expect(by.eu_market).toMatchObject({ kind: 'market', longitude: 10, latitude: 50, alignment: 25 });
    expect(by.india_market).toMatchObject({ kind: 'market', longitude: 78, latitude: 21, alignment: -5 });
    for (const a of assets) expect(a.description.length).toBeGreaterThan(20);
    // The original five assets are untouched.
    expect(ensureCampaignState(s).assets.filter((a) => !a.contested)).toHaveLength(5);
  });

  it('resolves asset ids, names and phrases to a region', () => {
    expect(resolveRegionId('taiwan_fabs')).toBe('taiwan_fabs');
    expect(resolveRegionId('Taiwan')).toBe('taiwan_fabs');
    expect(resolveRegionId('the Gulf states')).toBe('gulf_compute');
    expect(resolveRegionId('Europe')).toBe('eu_market');
    expect(resolveRegionId('Dutch lithography')).toBe('netherlands_litho');
    expect(resolveRegionId('Indian market')).toBe('india_market');
    expect(resolveRegionId('Narnia')).toBeNull();
    expect(resolveRegionId(undefined)).toBeNull();
  });
});

describe('quarterly drift', () => {
  it('moves a region toward the bloc with more influence and trust, and toward the other when that flips', () => {
    const s = createInitialState();
    setAlignment(s, 'india_market', 0);
    setStrength(s, US, 90); setStrength(s, PRC, 40);
    tickRegions(s);
    expect(alignmentOf(s, 'india_market')).toBeGreaterThan(0);
    setAlignment(s, 'india_market', 0);
    setStrength(s, US, 40); setStrength(s, PRC, 90);
    tickRegions(s);
    expect(alignmentOf(s, 'india_market')).toBeLessThan(0);
  });

  it('is bounded per quarter, so a region changes hands over several quarters, not one', () => {
    const s = createInitialState();
    setAlignment(s, 'gulf_compute', 40);
    setStrength(s, US, 0); setStrength(s, PRC, 100);
    for (const f of Object.values(s.factions)) if (f.type === 'lab' && f.id.startsWith('cn')) f.resources.trust = 100;
    tickRegions(s);
    const step = 40 - alignmentOf(s, 'gulf_compute');
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThanOrEqual(R.maxDriftPerQuarter);
    // Sustained pressure still takes several quarters to cross to the other bloc.
    let quarters = 1;
    while (alignmentOf(s, 'gulf_compute') > -R.lean && quarters < 40) { tickRegions(s); quarters += 1; }
    expect(quarters).toBeGreaterThanOrEqual(5);
    expect(alignmentOf(s, 'gulf_compute')).toBeLessThanOrEqual(-R.lean);
  });

  it('even with noise and every push at once never moves a region past the cap', () => {
    const s = createInitialState();
    setStrength(s, US, 100); setStrength(s, PRC, 0);
    noteRegionShock(s, 'cn_lab', 'exposure'); noteRegionShock(s, 'cn_lab', 'espionage'); noteRegionShock(s, 'cn_gov', 'incident');
    const before = alignmentOf(s, 'eu_market');
    tickRegions(s, () => 1);
    expect(alignmentOf(s, 'eu_market') - before).toBeLessThanOrEqual(R.maxDriftPerQuarter + 1e-9);
  });

  it('pushes a region away from the bloc of a faction that has an incident, an exposure or detected espionage', () => {
    for (const kind of ['incident', 'exposure', 'espionage'] as const) {
      const s = neutralRegions(createInitialState());
      setStrength(s, [...US, ...PRC], 60);
      noteRegionShock(s, 'us_lab_a', kind);
      tickRegions(s);
      expect(alignmentOf(s, 'india_market'), kind).toBeLessThan(0);
      const t = neutralRegions(createInitialState());
      setStrength(t, [...US, ...PRC], 60);
      noteRegionShock(t, 'cn_lab', kind);
      tickRegions(t);
      expect(alignmentOf(t, 'india_market'), kind).toBeGreaterThan(0);
    }
  });

  it('counts a safety incident recorded on the quarter as a shock without any extra hook', () => {
    const s = neutralRegions(createInitialState());
    setStrength(s, [...US, ...PRC], 60);
    s.turn = 7;
    ensureCampaignState(s).factions.us_lab_b.safety.lastIncidentTurn = 7;
    tickRegions(s);
    expect(alignmentOf(s, 'gulf_compute')).toBeCloseTo(-R.shock.incident, 5);
  });

  it('is pulled toward the bloc of a lab holding Open weights (regionDriftTowardBloc)', () => {
    const s = neutralRegions(createInitialState());
    setStrength(s, [...US, ...PRC], 60);
    s.factions.cn_lab.unlockedTechs.add('pol_open_weights');
    tickRegions(s);
    expect(alignmentOf(s, 'gulf_compute')).toBeLessThan(0);
    expect(alignmentOf(s, 'gulf_compute')).toBeCloseTo(-R.openWeightsPull, 5);
  });

  it('runs once per quarter inside the engine', () => {
    const s = createInitialState();
    const before = contestedAssets(s).map((a) => a.alignment);
    resolveTurn(s, {}, () => 0.5);
    expect(contestedAssets(s).map((a) => a.alignment)).not.toEqual(before);
  });
});

describe('thresholds', () => {
  it('logs a public line when a region crosses to leaning, and again when it becomes firm or non-aligned', () => {
    const s = createInitialState();
    setAlignment(s, 'india_market', -5);
    shiftAlignment(s, 'india_market', -5);
    expect(s.log).not.toContain('India now leans toward the PRC bloc.');
    shiftAlignment(s, 'india_market', -8);
    expect(s.log).toContain('India now leans toward the PRC bloc.');
    shiftAlignment(s, 'india_market', -45);
    expect(s.log).toContain('India is now firmly aligned with the PRC bloc.');
    shiftAlignment(s, 'india_market', 70);
    expect(s.log).toContain('India is now non-aligned.');
    const count = s.log.length;
    shiftAlignment(s, 'india_market', 1);
    expect(s.log).toHaveLength(count);
    expect(s.logVisibility?.['India now leans toward the PRC bloc.']).toBeUndefined();
  });

  it('keeps the map owner in step with the lean', () => {
    const s = createInitialState();
    shiftAlignment(s, 'gulf_compute', -40);
    expect(ensureCampaignState(s).assets.find((a) => a.id === 'gulf_compute')!.ownerId).toBe('cn_gov');
    expect(regionControl(s).gulf_compute).toBe('prc');
  });
});

describe('effects', () => {
  it('scales compute build yield 0.7x to 1.2x with fab and lithography alignment, per bloc', () => {
    const s = createInitialState();
    for (const id of ['taiwan_fabs', 'netherlands_litho']) setAlignment(s, id, 100);
    expect(regionComputeYield(s, 'us_lab_a')).toBe(R.effects.yieldMax);
    expect(regionComputeYield(s, 'cn_lab')).toBe(R.effects.yieldMin);
    for (const id of ['taiwan_fabs', 'netherlands_litho']) setAlignment(s, id, -100);
    expect(regionComputeYield(s, 'us_lab_a')).toBe(R.effects.yieldMin);
    expect(regionComputeYield(s, 'cn_lab')).toBe(R.effects.yieldMax);
    neutralRegions(s);
    expect(regionComputeYield(s, 'us_lab_a')).toBe(1);
  });

  it('applies the yield to builds and to leases', () => {
    const s = createInitialState();
    for (const id of ['taiwan_fabs', 'netherlands_litho']) setAlignment(s, id, 100);
    const lab = s.factions.us_lab_a;
    lab.resources.compute = 40;
    ensureCampaignState(s).factions.us_lab_a.projects.push({ readyTurn: 0, compute: 12 });
    tickEconomy(s, lab);
    expect(lab.resources.compute).toBeCloseTo(40 + 12 * 1.2, 5);
    const rival = s.factions.cn_lab;
    rival.resources.compute = 40;
    ensureCampaignState(s).factions.cn_lab.projects.push({ readyTurn: 0, compute: 12 });
    tickEconomy(s, rival);
    expect(rival.resources.compute).toBeCloseTo(40 + 12 * 0.7, 5);
    const t = createInitialState();
    for (const id of ['taiwan_fabs', 'netherlands_litho']) setAlignment(t, id, -100);
    t.factions.us_lab_a.resources.compute = 40;
    resolveTurn(t, { us_lab_a: [{ actionId: 'hardware_partnership', openness: 'open' }] }, () => 0.5);
    expect(ensureCampaignState(t).factions.us_lab_a.leases[0].compute).toBeCloseTo(12 * 0.7, 1);
  });

  it('counts a contested market when aligned to the lab\'s bloc by 30, and not below that', () => {
    const s = neutralRegions(createInitialState());
    const base = marketAccess(s, 'us_lab_a');
    setAlignment(s, 'eu_market', R.effects.marketAlignment - 1);
    expect(marketAccess(s, 'us_lab_a')).toBe(base);
    setAlignment(s, 'eu_market', R.effects.marketAlignment);
    expect(marketAccess(s, 'us_lab_a')).toBe(base + 1);
    expect(marketAccess(s, 'cn_lab')).toBe(marketAccess(neutralRegions(createInitialState()), 'cn_lab'));
    setAlignment(s, 'india_market', -R.effects.marketAlignment);
    expect(marketAccess(s, 'cn_lab')).toBe(marketAccess(neutralRegions(createInitialState()), 'cn_lab') + 1);
    expect(marketAccess(s, 'us_lab_a')).toBe(base + 1);
  });

  it('opens a market that leans toward the bloc of a government licensing the lab', () => {
    const s = neutralRegions(createInitialState());
    s.factions.us_lab_a.unlockedTechs.add('safe_evals_1');
    const before = marketAccess(s, 'us_lab_a');
    setAlignment(s, 'eu_market', R.lean + 1);
    expect(marketAccess(s, 'us_lab_a')).toBe(before);
    const offer = proposeAgreement(s, 'us_gov', 'us_lab_a', 'license')!;
    expect(offer).toBeTruthy();
    respondToAgreement(s, offer.id, 'us_lab_a', true);
    expect(marketAccess(s, 'us_lab_a')).toBe(before + BALANCE.government.license.marketAccess + 1);
    // A market that leans the other way stays shut.
    setAlignment(s, 'india_market', -(R.lean + 5));
    expect(marketAccess(s, 'us_lab_a')).toBe(before + BALANCE.government.license.marketAccess + 1);
  });

  it('makes Gulf leases cost 2 less per quarter for the aligned bloc, and shows it in the breakdown', () => {
    const s = neutralRegions(createInitialState());
    ensureCampaignState(s).factions.us_lab_a.leases.push({ endTurn: s.turn + 3, compute: 12, upkeep: 3 }, { endTurn: s.turn + 3, compute: 12, upkeep: 3 });
    const lab = s.factions.us_lab_a;
    const base = getEconomyBreakdown(s, lab).upkeep;
    setAlignment(s, 'gulf_compute', R.effects.gulfLeaseAlignment - 1);
    expect(getEconomyBreakdown(s, lab).upkeep).toBe(base);
    setAlignment(s, 'gulf_compute', R.effects.gulfLeaseAlignment);
    expect(gulfLeaseDiscount(s, 'us_lab_a')).toBe(2);
    expect(getEconomyBreakdown(s, lab).upkeep).toBeCloseTo(base - 2 * 2, 5);
    expect(gulfLeaseDiscount(s, 'cn_lab')).toBe(0);
    setAlignment(s, 'gulf_compute', -50);
    expect(gulfLeaseDiscount(s, 'cn_lab')).toBe(2);
  });

  it('shows each effect in the economy forecast', () => {
    const s = neutralRegions(createInitialState());
    setAlignment(s, 'taiwan_fabs', 100); setAlignment(s, 'netherlands_litho', 100);
    setAlignment(s, 'gulf_compute', 60); setAlignment(s, 'eu_market', 40); setAlignment(s, 'india_market', -50);
    const us = getEconomyForecast(s, 'us_lab_a').regionEffects!;
    expect(us.computeYield).toBe(1.2);
    expect(us.gulfLeaseDiscount).toBe(2);
    expect(us.marketAccess).toBe(1);
    expect(us.markets.find((m) => m.assetId === 'eu_market')).toMatchObject({ counts: true });
    expect(us.markets.find((m) => m.assetId === 'india_market')).toMatchObject({ counts: false });
    expect(us.regions).toHaveLength(5);
    const cn = getEconomyForecast(s, 'cn_lab').regionEffects!;
    expect(cn.computeYield).toBe(0.7);
    expect(cn.marketAccess).toBe(1);
    expect(getRegionEffects(s, 'cn_lab').regions.find((r) => r.assetId === 'gulf_compute')!.towardYou).toBe(-60);
  });
});

describe('court_region', () => {
  it('costs 6 capital or 6 influence and moves a region 8 points toward your bloc, more with high trust', () => {
    const s = createInitialState();
    const lab = s.factions.us_lab_a;
    lab.resources.trust = 20;
    expect(courtShift(lab)).toBe(R.court.shift);
    lab.resources.trust = R.court.midTrust;
    expect(courtShift(lab)).toBe(R.court.shift + R.court.midTrustBonus);
    lab.resources.trust = R.court.highTrust;
    expect(courtShift(lab)).toBe(R.court.shift + R.court.highTrustBonus);

    lab.resources.trust = 20; lab.resources.capital = 50; lab.resources.influence = 50;
    setAlignment(s, 'india_market', 0);
    resolveTurn(s, { us_lab_a: [court('india_market')] }, () => 0.5);
    expect(lab.resources.capital).toBeLessThan(50 + 20); // capital paid (income also arrives)
    const moved = alignmentOf(s, 'india_market');
    expect(moved).toBeGreaterThan(R.court.shift - 4); // 8 points of court plus a little drift
    expect(s.log.some((e) => e.includes('courted India in public'))).toBe(true);
  });

  it('is paid in capital by a lab, in influence by a government, and falls back to the other', () => {
    const s = createInitialState();
    const lab = s.factions.us_lab_a, gov = s.factions.us_gov;
    const choice = court('india_market');
    expect(validateActionPlan(s, 'us_lab_a', [choice])).toBeNull();
    lab.resources.capital = 3; lab.resources.influence = 10;
    expect(getActionIssue(s, 'us_lab_a', choice)).toBeNull();
    lab.resources.influence = 3;
    expect(getActionIssue(s, 'us_lab_a', choice)).toMatch(/Insufficient capital or influence/);
    gov.resources.influence = 3; gov.resources.capital = 20;
    expect(getActionIssue(s, 'us_gov', choice)).toBeNull();
    const plan = describeActionPlan(s, 'us_gov', choice);
    expect(plan.cost).toContain('capital');
    expect(plan.effect).toContain('toward your bloc');
  });

  it('is public, takes a region by id or name, and needs a region', () => {
    const s = createInitialState();
    expect(getActionIssue(s, 'us_lab_a', { actionId: 'court_region', openness: 'open' })).toMatch(/Choose a contested region/);
    expect(getActionIssue(s, 'us_lab_a', court('Taiwan'))).toBeNull();
    expect(getActionIssue(s, 'us_lab_a', { actionId: 'court_region', openness: 'open', targetFactionId: 'the Gulf' })).toBeNull();
    // A secret order is still carried out in public.
    const lab = s.factions.us_lab_a;
    lab.resources.capital = 60;
    resolveTurn(s, { us_lab_a: [court('gulf_compute', { openness: 'secret' })] }, () => 0.5);
    const entry = s.log.find((e) => e.includes('courted Gulf in public'))!;
    expect(entry).toBeTruthy();
    expect(s.logVisibility?.[entry]).toBeUndefined();
  });

  it('works for either bloc, moving the region toward the faction\'s own bloc', () => {
    const s = neutralRegions(createInitialState());
    setStrength(s, [...US, ...PRC], 60);
    s.factions.cn_lab.resources.capital = 60;
    resolveTurn(s, { cn_lab: [court('gulf_compute')] }, () => 0.5);
    expect(alignmentOf(s, 'gulf_compute')).toBeLessThan(-R.court.shift + 3);
  });

  it('cannot be repeated on the same region straight away, and not once a region is firmly in your bloc', () => {
    const s = createInitialState();
    s.factions.us_lab_a.resources.capital = 80;
    resolveTurn(s, { us_lab_a: [court('india_market')] }, () => 0.5);
    expect(getActionIssue(s, 'us_lab_a', court('india_market'), s.turn + 1)).toMatch(/available again on turn/);
    expect(getActionIssue(s, 'us_lab_a', court('india_market'), s.turn + R.court.cooldown)).toBeNull();
    expect(getActionIssue(s, 'us_lab_a', court('gulf_compute'), s.turn + 1)).toBeNull();
    setAlignment(s, 'gulf_compute', R.court.maxAlignment);
    expect(getActionIssue(s, 'us_lab_a', court('gulf_compute'), s.turn + 1)).toMatch(/firmly in your bloc/);
  });
});

describe('pressure_region', () => {
  it('is a government move: 12 points, 8 influence, +10 tension with the other bloc\'s government', () => {
    const s = neutralRegions(createInitialState());
    setStrength(s, [...US, ...PRC], 60);
    const choice = pressure('gulf_compute');
    expect(getActionIssue(s, 'us_lab_a', choice)).not.toBeNull();
    expect(getActionIssue(s, 'us_gov', choice)).toBeNull();
    s.factions.us_gov.resources.influence = 90;
    resolveTurn(s, { us_gov: [choice] }, () => 0.5);
    expect(alignmentOf(s, 'gulf_compute')).toBeGreaterThan(R.pressure.shift - 4);
    expect(s.factions.us_gov.resources.influence).toBeLessThan(90 - R.pressure.influenceCost + 5);
    expect(s.tensions.get('cn_gov:us_gov') ?? 0).toBeGreaterThanOrEqual(R.pressure.tension * 0.92 - 1);
    expect(s.log.some((e) => e.includes('pressured Gulf'))).toBe(true);
    // The PRC Executive pushes the other way.
    const t = neutralRegions(createInitialState());
    t.factions.cn_gov.resources.influence = 90;
    resolveTurn(t, { cn_gov: [pressure('gulf_compute')] }, () => 0.5);
    expect(alignmentOf(t, 'gulf_compute')).toBeLessThan(0);
    expect(t.tensions.get('cn_gov:us_gov') ?? 0).toBeGreaterThan(0);
  });

  it('needs influence', () => {
    const s = createInitialState();
    s.factions.us_gov.resources.influence = R.pressure.influenceCost - 1;
    expect(getActionIssue(s, 'us_gov', pressure('india_market'))).toMatch(/Insufficient influence/);
  });
});

describe('scripted use', () => {
  it('is bounded: a faction acts at most every few quarters and never on a region it holds firmly', () => {
    const s = createInitialState();
    for (const f of Object.values(s.factions)) { f.resources.capital = 80; f.resources.influence = 80; }
    let moves = 0;
    const turns = 24;
    for (let t = 0; t < turns; t += 1) {
      s.turn = t;
      for (const id of Object.keys(s.factions)) {
        const choice = chooseRegionMove(s, id);
        if (choice) {
          moves += 1;
          expect(getActionIssue(s, id, choice, s.turn + 1)).toBeNull();
          if (s.factions[id].type === 'lab') expect(choice.actionId).toBe('court_region');
        }
      }
    }
    // 2 governments every 4 quarters and each bloc's labs sharing a turn, from turn 3 onward.
    expect(moves).toBeGreaterThan(0);
    expect(moves).toBeLessThanOrEqual(Math.ceil(turns / R.ai.governmentEvery) * 2 + Math.ceil(turns / R.ai.labEvery) * 2 + 2);
    s.turn = 1;
    for (const id of Object.keys(s.factions)) expect(chooseRegionMove(s, id)).toBeNull();
    for (const a of contestedAssets(s)) a.alignment = R.ai.maxAlignment + 5;
    for (let t = 3; t < 12; t += 1) { s.turn = t; expect(chooseRegionMove(s, 'us_gov')).toBeNull(); expect(chooseRegionMove(s, 'us_lab_a')).toBeNull(); }
  });

  it('shows up in a scripted faction\'s plan', () => {
    const s = createInitialState();
    for (const f of Object.values(s.factions)) { f.resources.capital = 80; f.resources.influence = 80; }
    const seen = new Set<string>();
    for (let t = 2; t < 30; t += 1) {
      s.turn = t;
      for (const id of ['us_gov', 'cn_gov', 'us_lab_a', 'cn_lab']) {
        for (const c of decideActionsHeuristic(s, id, () => 0.5)) if (c.actionId.endsWith('_region')) seen.add(`${id}:${c.actionId}`);
      }
    }
    expect([...seen].some((x) => x.endsWith('pressure_region'))).toBe(true);
    expect([...seen].some((x) => x.endsWith('court_region'))).toBe(true);
  });
});

describe('region events', () => {
  const regionEvents = EXPANDED_EVENTS.filter((e) => e.id.startsWith('region_'));

  it('has four events, each tagged with its asset id and offering real choices with region effects', () => {
    expect(regionEvents.map((e) => e.assetId).sort()).toEqual(['eu_market', 'gulf_compute', 'india_market', 'taiwan_fabs']);
    for (const e of regionEvents) {
      expect(e.choices.length).toBeGreaterThanOrEqual(3);
      for (const c of e.choices) expect(c.effects.some((x) => x.kind === 'region')).toBe(true);
      const deltas = e.choices.map((c) => (c.effects.find((x) => x.kind === 'region') as { delta: number }).delta);
      expect(new Set(deltas).size).toBeGreaterThan(1);
    }
    expect(regionEvents.find((e) => e.id === 'region_taiwan_strait')!.choices.every((c) => c.effects.some((x) => x.kind === 'resource' && x.target === 'all_labs' && x.key === 'compute' && x.delta < 0))).toBe(true);
  });

  it('is selected for the right factions and carries its tag into the campaign event', () => {
    const s = createInitialState();
    s.turn = 8;
    let picked = false;
    for (let seed = 0; seed < 400 && !picked; seed += 1) {
      const t = createInitialState();
      t.turn = 8;
      const roll = (() => { let n = seed + 1; return () => { n = (n * 16807) % 2147483647; return n / 2147483647; }; })();
      const event = selectCampaignEvent(t, 'us_gov', roll);
      if (event?.id === 'region_taiwan_strait') { expect((event as { assetId?: string }).assetId).toBe('taiwan_fabs'); picked = true; }
    }
    expect(picked).toBe(true);
    // Labs never see the government-only Taiwan brief.
    const lab = createInitialState(); lab.turn = 8;
    for (let seed = 0; seed < 200; seed += 1) {
      const t = createInitialState(); t.turn = 8;
      let n = seed + 1;
      const event = selectCampaignEvent(t, 'us_lab_a', () => { n = (n * 16807) % 2147483647; return n / 2147483647; });
      expect(event?.id).not.toBe('region_taiwan_strait');
    }
  });

  it('moves alignment toward the choosing faction\'s bloc and its stats', () => {
    const event = regionEvents.find((e) => e.id === 'region_gulf_compute_deal')!;
    const us = createInitialState(), cn = createInitialState();
    setAlignment(us, 'gulf_compute', 0); setAlignment(cn, 'gulf_compute', 0);
    const choice = event.choices.find((c) => c.id === 'exclusive_partnership')!;
    const capital = us.factions.us_lab_a.resources.capital;
    resolveCampaignEvent(us, event, choice, 'us_lab_a');
    resolveCampaignEvent(cn, event, choice, 'cn_lab');
    expect(alignmentOf(us, 'gulf_compute')).toBe(14);
    expect(alignmentOf(cn, 'gulf_compute')).toBe(-14);
    expect(us.factions.us_lab_a.resources.capital).toBe(capital - 10);
    const decline = event.choices.find((c) => c.id === 'decline_deal')!;
    const t = createInitialState(); setAlignment(t, 'gulf_compute', 0);
    resolveCampaignEvent(t, event, decline, 'us_lab_a');
    expect(alignmentOf(t, 'gulf_compute')).toBe(-8);
  });

  it('Taiwan Strait shocks every lab\'s compute whatever the choice', () => {
    const event = regionEvents.find((e) => e.id === 'region_taiwan_strait')!;
    const s = createInitialState();
    const before = Object.values(s.factions).filter((f) => f.type === 'lab').map((f) => f.resources.compute);
    applyEventEffects(event.choices[0].effects, 'us_gov', s);
    const after = Object.values(s.factions).filter((f) => f.type === 'lab').map((f) => f.resources.compute);
    expect(after.every((v, i) => v < before[i])).toBe(true);
    expect(alignmentOf(s, 'taiwan_fabs')).toBe(35 + 12);
  });

  it('EU AI Act enforcement makes EU access conditional on assurance, and withdrawing closes it', () => {
    const event = regionEvents.find((e) => e.id === 'region_eu_ai_act')!;
    const s = neutralRegions(createInitialState());
    const lab = s.factions.us_lab_a;
    setAlignment(s, 'eu_market', 20);
    const base = marketAccess(s, 'us_lab_a');
    resolveCampaignEvent(s, event, event.choices.find((c) => c.id === 'certify')!, 'us_lab_a');
    expect(alignmentOf(s, 'eu_market')).toBe(30);
    lab.safetyScore = 70;
    expect(marketAccess(s, 'us_lab_a')).toBe(base + 1);
    lab.safetyScore = 55;
    expect(marketAccess(s, 'us_lab_a')).toBe(base);
    s.turn += 7;
    expect(marketAccess(s, 'us_lab_a')).toBe(base + 1);
    const t = neutralRegions(createInitialState());
    setAlignment(t, 'eu_market', 60);
    const tbase = marketAccess(t, 'us_lab_a');
    resolveCampaignEvent(t, event, event.choices.find((c) => c.id === 'withdraw_from_eu')!, 'us_lab_a');
    expect(marketAccess(t, 'us_lab_a')).toBe(tbase - 1);
  });

  it('formats region effects for the event modal', () => {
    expect(formatSingleEffect({ kind: 'region', assetId: 'taiwan_fabs', delta: 12 })).toBe('Taiwan +12 toward your bloc');
    expect(formatSingleEffect({ kind: 'region', assetId: 'india_market', delta: -8, bias: 'us' })).toBe('India −8 toward US bloc');
    expect(formatSingleEffect({ kind: 'regionGate', assetId: 'eu_market', minAssurance: 60, quarters: 6 })).toContain('EU market needs 60 assurance');
  });
});

describe('persistence and metrics', () => {
  it('saves and restores alignment, lean state and cooldowns', () => {
    const s = createInitialState();
    s.factions.us_lab_a.resources.capital = 60;
    resolveTurn(s, { us_lab_a: [court('india_market')] }, () => 0.5);
    const restored = deserializeState(serializeState(s));
    expect(restored).not.toBeNull();
    const c = ensureCampaignState(restored!);
    expect(c.assets.find((a) => a.id === 'india_market')!.alignment).toBe(alignmentOf(s, 'india_market'));
    expect(c.regions.cooldowns).toEqual(ensureCampaignState(s).regions.cooldowns);
    expect(c.regions.lean).toEqual(ensureCampaignState(s).regions.lean);
  });

  it('gives a save written before the regions their assets at the starting alignments', () => {
    const s = createInitialState();
    const json = JSON.parse(JSON.stringify(serializeState(s)));
    const campaign = json.campaign;
    expect(campaign).toBeTruthy();
    campaign.assets = campaign.assets.filter((a: { id: string }) => !REGION_ASSET_IDS.includes(a.id));
    delete campaign.regions;
    const restored = deserializeState(json)!;
    const c = ensureCampaignState(restored);
    expect(c.assets.filter((a) => a.contested)).toHaveLength(5);
    expect(c.assets.find((a) => a.id === 'taiwan_fabs')!.alignment).toBe(R.start.taiwan_fabs);
    expect(c.regions).toEqual({ lean: {}, shocks: {}, cooldowns: {}, gates: {} });
    expect(alignmentToward(c.assets.find((a) => a.id === 'india_market'), 'prc')).toBe(5);
    // And the old state still plays a turn.
    resolveTurn(restored, {}, () => 0.5);
    expect(restored.turn).toBe(s.turn + 1);
  });

  it('counts region control at the end of a game and in batch metrics', async () => {
    const record = await runGame({ seed: 2, turns: 6, keepState: false });
    expect(Object.keys(record.finalRegions!).sort()).toEqual([...REGION_ASSET_IDS].sort());
    const other = { ...record, finalRegions: { ...record.finalRegions!, india_market: -60, taiwan_fabs: 70, gulf_compute: 3 } };
    const m = summarizeBatch([other, other]);
    expect(m.regionControl.india_market).toMatchObject({ prc: 2, us: 0, neutral: 0, meanAlignment: -60 });
    expect(m.regionControl.taiwan_fabs).toMatchObject({ us: 2 });
    expect(m.regionControl.gulf_compute).toMatchObject({ neutral: 2 });
  });
});
