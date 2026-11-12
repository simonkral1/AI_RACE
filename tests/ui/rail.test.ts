/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { ensureCampaignState, proposeAgreement } from '../../src/core/campaign.js';
import { openLaunchWindow } from '../helpers/launch.js';
import { orderSuggestions, talkOpeners } from '../../src/ui/rail/suggestions.js';
import { buildBrief, briefNarrativeText, factualLine } from '../../src/ui/rail/briefModel.js';
import { ADVISOR_ID, quarterLabel, rail, resetRailState } from '../../src/ui/rail/railState.js';
import type { ActionReviewItem } from '../../src/ui/components/ActionReviewModal.js';

const reviewItem = (overrides: Partial<ActionReviewItem>): ActionReviewItem => ({
  id: 't0-x-0',
  actorName: 'OpenBrain',
  actionName: 'Lease Compute',
  openness: 'open',
  visibility: 'public',
  source: 'deterministic',
  evaluation: 'This turn: OpenBrain publicly executed Lease Compute.\nWhy it matters: +12 compute\nNext turn: Keep going.',
  effects: ['+12 compute', '-4 capital'],
  intel: 'Your executed order.',
  ...overrides,
});

describe('rail suggestions', () => {
  it('offers only legal orders and never more than four chips', () => {
    const state = createInitialState();
    const chips = orderSuggestions(state, 'us_lab_a');
    expect(chips.length).toBeGreaterThan(0);
    expect(chips.length).toBeLessThanOrEqual(4);
    expect(new Set(chips.map((chip) => chip.id)).size).toBe(chips.length);
    for (const chip of chips) expect(chip.text.length).toBeGreaterThan(8);
    // A lab cannot be told to issue an injunction.
    expect(chips.some((chip) => /injunction/i.test(chip.text))).toBe(false);
  });

  it('puts a rival launch window first: share safety work as a lab, an injunction as a government', () => {
    const state = createInitialState();
    openLaunchWindow(state, 'us_lab_b');
    const asLab = orderSuggestions(state, 'us_lab_a');
    expect(asLab[0].label).toContain('Share safety work with Nexus Labs');
    state.factions.us_gov.resources.influence = 90;
    const asGov = orderSuggestions(state, 'us_gov');
    expect(asGov[0].text).toContain("Nexus Labs");
    expect(asGov[0].text).toMatch(/injunction/i);
  });

  it('stops suggesting a joint evaluation once one is offered', () => {
    const state = createInitialState();
    const before = orderSuggestions(state, 'us_lab_a', 8);
    expect(before.some((chip) => /joint evaluation/.test(chip.label))).toBe(true);
    for (const lab of ['us_lab_b', 'cn_lab']) proposeAgreement(state, 'us_lab_a', lab, 'joint_evaluation');
    const after = orderSuggestions(state, 'us_lab_a', 8);
    expect(after.some((chip) => /joint evaluation/.test(chip.label))).toBe(false);
  });

  it('chooses openers from state: the advisor, and a rival with an open launch window', () => {
    const state = createInitialState();
    const advisor = talkOpeners(state, 'us_lab_a', ADVISOR_ID);
    expect(advisor[0].text).toBe('What should I worry about this quarter?');
    expect(talkOpeners(state, 'us_lab_a', 'us_lab_b').some((chip) => chip.label === 'Ask them to delay')).toBe(false);
    openLaunchWindow(state, 'us_lab_b');
    const rival = talkOpeners(state, 'us_lab_a', 'us_lab_b');
    expect(rival[0].label).toBe('Ask them to delay');
    expect(rival.some((chip) => /deployment pause/.test(chip.text))).toBe(true);
  });
});

describe('brief model', () => {
  it('groups your moves and each rival separately, with the factual line only', () => {
    const state = createInitialState();
    state.turn = 1;
    const items = [
      reviewItem({}),
      reviewItem({ actorName: 'Nexus Labs', actionName: 'Safety Sprint', effects: ['Publicly reported action'], evaluation: 'This turn: Nexus Labs publicly executed Safety Sprint.\nWhy it matters: x\nNext turn: y' }),
      reviewItem({ actorName: 'Nexus Labs', actionName: 'Publish Research', effects: [], evaluation: 'This turn: Nexus Labs publicly executed Publish Research.' }),
      reviewItem({ id: 'f', actionName: 'Espionage → DeepCent', targetName: 'DeepCent', openness: 'secret', visibility: 'private', effects: ['Not executed: Insufficient capital: requires 8.'] }),
    ];
    const brief = buildBrief(state, 'us_lab_a', items);
    expect(brief.resolved).toBe('2026 Q1');
    expect(brief.moves).toHaveLength(2);
    expect(brief.moves[1]).toMatchObject({ failed: true, openness: 'secret', title: 'Espionage' });
    expect(brief.rivals).toHaveLength(1);
    expect(brief.rivals[0].name).toBe('Nexus Labs');
    expect(brief.rivals[0].lines).toEqual(['Publicly executed Safety Sprint.', 'Publicly executed Publish Research.']);
    expect(factualLine(items[0])).toBe('OpenBrain publicly executed Lease Compute.');
  });

  it('lists what needs a decision: offers, safety trouble, launch windows, idle research', () => {
    const state = createInitialState();
    const campaign = ensureCampaignState(state);
    expect(buildBrief(state, 'us_lab_a', []).decisions.filter((d) => d.kind !== 'research')).toEqual([]);

    const offer = proposeAgreement(state, 'us_lab_b', 'us_lab_a', 'joint_evaluation');
    expect(offer).not.toBeNull();
    campaign.factions.us_lab_a.safety = { debt: 30, stage: 'warning', since: 0, lastIncidentTurn: -10 };
    openLaunchWindow(state, 'cn_lab');
    const decisions = buildBrief(state, 'us_lab_a', [], ['safety']).decisions;
    expect(decisions.map((d) => d.kind)).toEqual(['offer', 'safety', 'window', 'research']);
    expect(decisions[0].go).toMatchObject({ to: 'talk', contactId: 'us_lab_b' });
    expect(decisions[1].go.to).toBe('orders');
    expect(decisions[2].go).toMatchObject({ to: 'talk', contactId: 'cn_lab' });
    expect(decisions[3].go.to).toBe('research');
  });

  it('keeps the agent narrative to a few sentences and never shows an error marker', () => {
    expect(briefNarrativeText('[AI Error] Analyst summary unavailable.')).toBe('');
    expect(briefNarrativeText('One. Two! Three? Four. Five.')).toBe('One. Two! Three?');
    expect(briefNarrativeText('  ')).toBe('');
  });

  it('labels quarters like the header', () => {
    expect(quarterLabel(0)).toBe('2026 Q1');
    expect(quarterLabel(5)).toBe('2027 Q2');
  });
});

describe('prepared posture from the chief of staff', () => {
  beforeEach(() => {
    resetRailState();
  });

  const answerWith = (output: unknown) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ output }) })));

  it('is kept when the reply carries a posture, and committed once when the quarter advances', async () => {
    const { app, hooks } = await import('../../src/ui/app/appState.js');
    const directives = await import('../../src/ui/app/directives.js');
    hooks.render = vi.fn();
    app.state = createInitialState();
    app.playerFactionId = 'us_lab_a';
    app.isAdvancing = false;
    app.lockedDirectives = [];
    answerWith({ plan: 'Shift ten points to safety.', expectation: 'It costs nothing up front; research on capability slows a little.', posture: { capability: 40, safety: 45, products: 15 } });

    directives.submitDirective('Do a safety sprint and shift ten points to safety.');
    await vi.waitFor(() => expect(app.directiveInterpretationPending).toBe(false));
    expect(app.directiveInterpretationSource).toBe('llm');
    expect(app.cosReplies[0]?.plan).toBe('Shift ten points to safety.');
    expect(rail.preparedPosture).toEqual({ capability: 40, safety: 45, products: 15 });
    expect(app.state.factions.us_lab_a.posture).toMatchObject({ capability: 55, safety: 30, products: 15 });

    directives.commitPreparedPosture(); // not advancing: nothing happens
    expect(app.state.factions.us_lab_a.posture.safety).toBe(30);
    app.isAdvancing = true;
    directives.commitPreparedPosture();
    expect(app.state.factions.us_lab_a.posture).toMatchObject({ capability: 40, safety: 45, products: 15 });
    expect(rail.preparedPosture).toBeNull();
    app.isAdvancing = false;
    vi.unstubAllGlobals();
  });

  it('a reply with a question is a prepared plan, and a failure never contains a raw error marker', async () => {
    const { app, hooks } = await import('../../src/ui/app/appState.js');
    const directives = await import('../../src/ui/app/directives.js');
    hooks.render = vi.fn();
    app.state = createInitialState();
    app.lockedDirectives = [];
    app.cosReplies = [];
    answerWith({ plan: 'Start talks with the Gulf.', expectation: 'Expect to spend some capital and some trust.', question: 'Do you want this kept quiet?' });
    directives.submitDirective('Start talks with the Gulf about hosting compute.');
    await vi.waitFor(() => expect(app.directiveInterpretationPending).toBe(false));
    expect(app.directiveInterpretationSource).toBe('llm');
    expect(app.preparedDirective).toBe('Start talks with the Gulf about hosting compute.');
    expect(app.cosReplies[0]?.question).toContain('quiet');

    app.lockedDirectives = [];
    app.cosReplies = [];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    directives.submitDirective('Do something.');
    await vi.waitFor(() => expect(app.directiveInterpretationPending).toBe(false));
    expect(app.directiveInterpretationSource).toBe('error');
    expect(app.directiveInterpretationNote).not.toContain('[AI Error]');
    expect(app.directiveInterpretationNote).toBe(directives.CHIEF_OF_STAFF_NOTE);
    vi.unstubAllGlobals();
  });
});
