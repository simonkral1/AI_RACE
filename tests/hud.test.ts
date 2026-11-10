import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { ensureCampaignState, recordIntelligence } from '../src/core/campaign.js';
import { getPublicGeneration } from '../src/core/intelligence.js';
import { deltaTone, formatDelta, formatIncome } from '../src/ui/hud/format.js';
import { knowledgeFromIntel, placePip, summarizeRace, trackPercent, trackPosition } from '../src/ui/hud/track.js';
import { segmentProgress } from '../src/ui/hud/progress.js';
import { advanceSnapshot, buildRaceModel, buildResourceModel, emptySnapshot, type HudMetrics } from '../src/ui/hud/adapter.js';
import { raceStripHtml } from '../src/ui/components/RaceStrip.js';

const metrics = (capital: number): HudMetrics => ({ capital, computeFree: 1, trust: 1, influence: 1, capabilityPct: 0, assurance: 1, riskMid: null });

describe('track positions', () => {
  it('places by generation plus progress and clamps', () => {
    expect(trackPosition(0, 0)).toBe(0);
    expect(trackPosition(2, 0.5)).toBe(2.5);
    expect(trackPosition(4, 0.7)).toBe(4);
    expect(trackPercent(2)).toBe(50);
  });

  it('exact knowledge has no whisker', () => {
    expect(placePip(1, 0.4, 'exact')).toEqual({ pos: 1.4, whisker: null });
  });

  it('no intel draws the whole segment and never leaks progress', () => {
    const a = placePip(1, 0.1, 'none');
    const b = placePip(1, 0.9, 'none');
    expect(a).toEqual(b);
    expect(a.whisker).toEqual({ low: 1, high: 2 });
  });

  it('publication intel narrows to a quarter of the segment', () => {
    const p = placePip(2, 0.6, 'band');
    expect(p.whisker).toEqual({ low: 2.5, high: 2.75 });
    expect(p.pos).toBeCloseTo(2.625);
  });

  it('completed generation is a point at the end', () => {
    expect(placePip(4, 0, 'none')).toEqual({ pos: 4, whisker: null });
  });
});

describe('knowledge from intel', () => {
  it('own faction is exact; inspection and espionage are exact; publication is a band; expired is none', () => {
    expect(knowledgeFromIntel(true, undefined, 5)).toBe('exact');
    expect(knowledgeFromIntel(false, { source: 'inspection', expires: 6 }, 5)).toBe('exact');
    expect(knowledgeFromIntel(false, { source: 'espionage', expires: 5 }, 5)).toBe('exact');
    expect(knowledgeFromIntel(false, { source: 'publication', expires: 6 }, 5)).toBe('band');
    expect(knowledgeFromIntel(false, { source: 'inspection', expires: 4 }, 5)).toBe('none');
    expect(knowledgeFromIntel(false, undefined, 5)).toBe('none');
  });
});

describe('race summary', () => {
  it('reports a clear lead, a deficit, and a call too close', () => {
    const rival = (pos: number, whisker: { low: number; high: number } | null) => ({ id: 'r', name: 'Rival', pos, whisker });
    const me = { id: 'me', name: 'Me', pos: 2.4, whisker: null };
    expect(summarizeRace([me, rival(1, null)], 'me')).toMatchObject({ tone: 'ahead', headline: 'You lead by 1.4' });
    expect(summarizeRace([me, rival(3.5, null)], 'me')).toMatchObject({ tone: 'behind', headline: 'Rival leads by 1.1' });
    const unsure = summarizeRace([me, rival(2.5, { low: 2, high: 3 })], 'me');
    expect(unsure.tone).toBe('close');
    expect(unsure.estimated).toBe(true);
  });
});

describe('delta formatting', () => {
  it('formats sign, rounding and flat values', () => {
    expect(formatDelta(3.2)).toEqual({ text: '+3', direction: 'up' });
    expect(formatDelta(-2.6)).toEqual({ text: '−3', direction: 'down' });
    expect(formatDelta(0.2)).toEqual({ text: '0', direction: 'flat' });
    expect(formatDelta(1.25, 1, '%')).toEqual({ text: '+1.3%', direction: 'up' });
    expect(formatDelta(null)).toBeNull();
  });

  it('tones invert for risk', () => {
    expect(deltaTone('up', true)).toBe('good');
    expect(deltaTone('up', false)).toBe('bad');
    expect(deltaTone('flat', false)).toBe('flat');
    expect(formatIncome(-2.44)).toBe('−2.4/q');
  });
});

describe('quarter snapshot', () => {
  it('keeps last quarter as baseline only when the turn advances', () => {
    let s = advanceSnapshot(emptySnapshot(), 0, 'a', metrics(10));
    expect(s.previous).toBeNull();
    s = advanceSnapshot(s, 0, 'a', metrics(12));
    expect(s.previous).toBeNull();
    s = advanceSnapshot(s, 1, 'a', metrics(20));
    expect(s.previous?.capital).toBe(12);
    s = advanceSnapshot(s, 1, 'a', metrics(25));
    expect(s.previous?.capital).toBe(12);
    s = advanceSnapshot(s, 0, 'a', metrics(5));
    expect(s.previous).toBeNull();
  });
});

describe('segment progress and models', () => {
  it('starts at generation 0 with no progress and grows with owned techs', () => {
    expect(segmentProgress('lab', new Set())).toEqual({ generation: 0, progress: 0 });
    const some = segmentProgress('lab', new Set(['cap_foundation_model']));
    expect(some.generation).toBe(1);
    expect(some.progress).toBeGreaterThanOrEqual(0);
  });

  it('race model hides rival progress without intel and reveals it with inspection', () => {
    const state = createInitialState();
    state.factions.us_lab_b.unlockedTechs.add('cap_foundation_model');
    expect(getPublicGeneration(state, 'us_lab_b')).toBe(1);
    let race = buildRaceModel(state, 'us_lab_a');
    const rival = () => race.labs.find((l) => l.id === 'us_lab_b')!;
    expect(rival().knowledge).toBe('none');
    expect(rival().whisker).toEqual({ low: 1, high: 2 });
    expect(race.labs.find((l) => l.isPlayer)!.knowledge).toBe('exact');
    expect(race.governments).toHaveLength(2);

    ensureCampaignState(state);
    recordIntelligence(state, 'us_lab_a', 'us_lab_b', 'inspection');
    race = buildRaceModel(state, 'us_lab_a');
    expect(rival().knowledge).toBe('exact');
    expect(rival().whisker).toBeNull();
    expect(rival().risk).not.toBeNull();
  });

  it('resource model gives labs their own band and governments a rival band or none', () => {
    const state = createInitialState();
    const lab = buildResourceModel(state, 'us_lab_a');
    expect(lab.risk.kind).toBe('own');
    expect(lab.risk.band).not.toBeNull();
    const gov = buildResourceModel(state, 'us_gov');
    expect(gov.risk.kind).toBe('none');
    recordIntelligence(state, 'us_gov', 'cn_lab', 'espionage');
    expect(buildResourceModel(state, 'us_gov').risk.kind).toBe('rival');
  });

  it('strip markup contains a clickable pip per lab and chip per government', () => {
    const html = raceStripHtml(buildRaceModel(createInitialState(), 'us_lab_a'));
    for (const id of ['us_lab_a', 'us_lab_b', 'cn_lab', 'us_gov', 'cn_gov']) expect(html).toContain(`data-faction-id="${id}"`);
  });
});
