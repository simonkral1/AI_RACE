/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { ensureCampaignState } from '../../src/core/campaign.js';
import { mulberry32 } from '../../src/core/utils.js';
import { resolveQuarterByRuling, type Intent, type QuarterRuling } from '../../src/core/adjudication/index.js';
import { buildRulingPrompt } from '../../src/ai/rulingPrompts.js';
import {
  appendRegionMessage,
  buildRegionOpenPrompt,
  buildRegionTalkPrompt,
  chooseRegionVoice,
  clearRegionThreads,
  regionRecentEvent,
  regionStance,
  regionTalkSection,
  REGION_TALK_CAP,
} from '../../src/ai/regionTalk.js';
import { REGION_PROFILES } from '../../src/data/regionProfiles.js';
import { REGION_PERSONAS } from '../../server/regionPersonas.js';
import { buildGamemasterRulingPrompt } from '../../server/rulingPrompts.js';
import { ENDPOINT_TIERS } from '../../server/tiers.js';

const intents = (state: ReturnType<typeof createInitialState>): Intent[] => Object.keys(state.factions).map((factionId) => ({ factionId, text: `${factionId} intends something.`, turn: state.turn }));

const ruled = (state: ReturnType<typeof createInitialState>) => {
  const quarter: QuarterRuling = {
    rulings: Object.keys(state.factions).map((factionId) => ({
      factionId,
      intentSummary: 'Carry on.',
      verdict: 'succeeded' as const,
      narrative: factionId === 'cn_lab' ? 'SECRETNARRATIVE: your agents bought the Gulf fund board.' : 'Nothing unusual happened.',
      ...(factionId === 'us_lab_a' ? { publicNarrative: 'OpenBrain executives toured the Gulf.' } : {}),
      effects: factionId === 'cn_lab'
        ? [{ kind: 'region' as const, assetId: 'gulf_compute', bloc: 'prc' as const, delta: 6 }]
        : factionId === 'us_lab_a' ? [{ kind: 'region' as const, assetId: 'gulf_compute', bloc: 'us' as const, delta: 4 }] : [],
      checks: [],
    })),
    worldEffects: [],
    situationChanges: [{
      kind: 'situation', action: 'open', situationId: 'gulf-talks', title: 'Gulf hosting talks', description: 'Several suitors are courting Gulf data-centre hosts.',
      factions: ['us_lab_a', 'cn_lab'], visibleTo: 'all', perQuarter: [{ kind: 'region', assetId: 'gulf_compute', bloc: 'us', delta: 0.5 }], endsTurn: 8,
    }, {
      kind: 'situation', action: 'open', situationId: 'secret-op', title: 'SECRETSITUATION', description: 'A covert matter.',
      factions: ['cn_lab'], visibleTo: ['cn_lab'], perQuarter: [], endsTurn: 8,
    }],
  };
  return resolveQuarterByRuling(state, quarter, mulberry32(3), { playerFactionId: 'us_lab_a', intents: intents(state), choices: {}, diplomacy: { agentsDecide: true } });
};

beforeEach(() => clearRegionThreads());
afterEach(() => clearRegionThreads());

describe('a region representative may only know public things', () => {
  it('the prompt carries no hidden risk, no opsec of other parties, no secret narrative and no private situation', () => {
    const state = createInitialState();
    for (const id of ['us_lab_a', 'us_lab_b', 'cn_lab']) ensureCampaignState(state).factions[id].riskBias = 0.8123456;
    state.factions.cn_lab.opsec = 37.7123;
    state.factions.cn_lab.exposure = 61.4321;
    ruled(state);
    for (const profile of REGION_PROFILES) {
      const prompts = [
        buildRegionTalkPrompt(state, 'us_lab_a', profile.assetId, 'What would it take?', []),
        buildRegionOpenPrompt(state, 'us_lab_a', profile.assetId, 'Your alignment moved.', []),
      ];
      for (const prompt of prompts) {
        for (const secret of ['riskBias', '0.8123456', 'launchRisk', 'opsec', '37.7123', '61.4321', 'exposure', 'SECRETNARRATIVE', 'SECRETSITUATION', 'launchRiskBandItSees', 'whatTheLeaderSaid']) {
          expect(prompt).not.toContain(secret);
        }
      }
    }
    // What it may know is there: its stance, the public account of a ruling, the public situation, the launch-window facts.
    const gulf = buildRegionTalkPrompt(state, 'us_lab_a', 'gulf_compute', 'Hello', []);
    expect(gulf).toContain('yourAlignment');
    expect(gulf).toContain('OpenBrain executives toured the Gulf.');
    expect(gulf).toContain('Gulf hosting talks');
    expect(gulf).toContain('generationReached');
    expect(gulf).toContain('whoCourtedOrPressuredYouLately');
  });

  it('who courted it lately includes the player\'s own moves and public ones, never a secret one', () => {
    const state = createInitialState();
    ruled(state);
    const prompt = buildRegionTalkPrompt(state, 'us_lab_a', 'gulf_compute', 'Hello', []);
    expect(prompt).toContain('Gulf +4');
    expect(prompt).not.toContain('Gulf +6');
    const latest = regionRecentEvent(state, 'us_lab_a', 'gulf_compute');
    expect(latest).toBeTruthy();
    // Taiwan saw nothing happen.
    expect(regionRecentEvent(state, 'us_lab_a', 'taiwan_fabs')).toBeNull();
  });

  it('the persona says nothing is settled until it happens and holds no secrets', () => {
    expect(Object.keys(REGION_PERSONAS).sort()).toEqual(REGION_PROFILES.map((p) => p.contactId).sort());
    for (const persona of Object.values(REGION_PERSONAS)) {
      expect(persona).toMatch(/nothing is settled/i);
      expect(persona).not.toContain('riskBias');
      expect(persona).not.toMatch(/[!]/);
    }
    for (const profile of REGION_PROFILES) {
      expect(REGION_PERSONAS[profile.contactId]).toContain(profile.wants);
    }
    expect(ENDPOINT_TIERS['/api/agents/region-talk']).toBe('operational');
    expect(ENDPOINT_TIERS['/api/agents/region-open']).toBe('operational');
  });
});

describe('the gamemaster hears the regions', () => {
  it('the ruling request carries what the player and each region said, verbatim, plus each stance in words', () => {
    const state = createInitialState();
    appendRegionMessage('region:gulf_compute', { role: 'user', content: 'We will put two data centres in Abu Dhabi if you keep the PRC out of them.' }, state.turn);
    appendRegionMessage('region:gulf_compute', { role: 'assistant', content: 'In principle, yes. Nothing is settled until the first rack is powered.' }, state.turn);
    appendRegionMessage('region:india_market', { role: 'user', content: 'An old promise from last quarter.' }, state.turn - 1);
    const prompt = buildRulingPrompt(state, intents(state));
    expect(prompt).toContain('"regionTalk"');
    expect(prompt).toContain('We will put two data centres in Abu Dhabi if you keep the PRC out of them.');
    expect(prompt).toContain('In principle, yes. Nothing is settled until the first rack is powered.');
    expect(prompt).not.toContain('An old promise from last quarter.');
    const section = regionTalkSection(state);
    expect(section.regions.map((r) => r.id)).toEqual(REGION_PROFILES.map((p) => p.assetId));
    expect(section.regions.find((r) => r.id === 'gulf_compute')!.stance).toBe(regionStance(5));
    expect(section.regions.find((r) => r.id === 'taiwan_fabs')!.stance).toMatch(/leaning clearly toward the US bloc/);
    expect(section.regions.find((r) => r.id === 'india_market')!.conversation).toEqual([]);
  });

  it('caps what goes to the gamemaster, keeping the newest', () => {
    const state = createInitialState();
    for (let i = 0; i < 30; i += 1) appendRegionMessage('region:eu_market', { role: 'user', content: `${'x'.repeat(480)} message ${i}` }, state.turn, 60);
    const said = regionTalkSection(state).regions.find((r) => r.id === 'eu_market')!.conversation;
    expect(said.reduce((n, m) => n + m.said.length, 0)).toBeLessThanOrEqual(REGION_TALK_CAP);
    expect(said[said.length - 1].said).toContain('message 29');
    expect(said.every((m) => m.said.length <= 500)).toBe(true);
  });

  it('the gamemaster\'s standing prompt has the paragraph on regions as actors', () => {
    const prompt = buildGamemasterRulingPrompt();
    expect(prompt).toContain('REGIONS ARE ACTORS');
    expect(prompt).toMatch(/promise the player made and then broke/);
  });
});

describe('a region writes first, at most one', () => {
  it('stays quiet for small moves and no situation', () => {
    const state = createInitialState();
    expect(chooseRegionVoice(state, 'us_lab_a', { gulf_compute: 4.9, eu_market: -3 })).toBeNull();
  });

  it('speaks for a move of 5 or more, the biggest first', () => {
    const state = createInitialState();
    const voice = chooseRegionVoice(state, 'us_lab_a', { gulf_compute: 6, eu_market: -9 })!;
    expect(voice.assetId).toBe('eu_market');
    expect(voice.reason).toMatch(/PRC bloc/);
  });

  it('speaks when a public situation opened there, not for one the player cannot see', () => {
    const state = createInitialState();
    ruled(state);
    const voice = chooseRegionVoice(state, 'us_lab_a', {})!;
    expect(voice.assetId).toBe('gulf_compute');
    expect(voice.reason).toContain('Gulf hosting talks');
    expect(voice.reason).not.toContain('SECRETSITUATION');
  });
});
