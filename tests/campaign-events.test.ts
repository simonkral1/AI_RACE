import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { getEligibleEvents, EXPANDED_EVENTS } from '../src/data/eventsExpanded.js';
import { selectCampaignEvent, resolveCampaignEvent } from '../src/core/campaignEvents.js';

describe('campaign events', () => {
  it('records selected events and keeps lab drama away from governments', () => {
    const state = createInitialState();
    const governmentId = Object.values(state.factions).find((faction) => faction.type === 'government')!.id;
    const eligible = getEligibleEvents(state, governmentId, []);

    expect(eligible.some((event) => event.category === 'lab_drama')).toBe(false);
    const selected = selectCampaignEvent(state, governmentId, () => 0);
    expect(selected).not.toBeNull();
    expect(state.eventState?.history).toContainEqual({
      eventId: selected!.id,
      turn: state.turn,
      factionId: governmentId,
    });
  });

  it('uses the latest occurrence when enforcing expanded cooldowns', () => {
    const state = createInitialState();
    state.turn = 9;
    const factionId = Object.values(state.factions).find((faction) => faction.type === 'lab')!.id;
    const event = EXPANDED_EVENTS.find((candidate) => candidate.id === 'breakthrough_paper')!;
    const history = [
      { eventId: event.id, turn: 0, factionId },
      { eventId: event.id, turn: 8, factionId },
    ];
    expect(getEligibleEvents(state, factionId, history)).not.toContainEqual(event);
  });

  it('runs the whistleblower chain across three turns and applies each stage once', () => {
    const state = createInitialState();
    const faction = Object.values(state.factions).find((candidate) => candidate.type === 'lab')!;
    faction.capabilityScore = 45;
    faction.safetyScore = 20;
    const initial = EXPANDED_EVENTS.find((event) => event.id === 'whistleblower')!;
    const initialEvent = {
      id: initial.id,
      title: initial.title,
      description: initial.description,
      weight: initial.weight,
      category: initial.category,
      cooldown: initial.cooldown,
      conditions: initial.conditions,
      choices: initial.choices,
    };

    resolveCampaignEvent(state, initialEvent, 'audit', faction.id);
    expect(state.eventState?.pendingChains).toHaveLength(1);
    const afterAudit = faction.safetyScore;

    state.turn = 1;
    const review = selectCampaignEvent(state, faction.id, () => 0.99)!;
    expect(review.id).toBe('whistleblower_audit_review');
    resolveCampaignEvent(state, review, 'publish_audit', faction.id);
    expect(faction.safetyScore).toBe(afterAudit + 8);
    const afterReview = faction.safetyScore;
    resolveCampaignEvent(state, review, 'publish_audit', faction.id);
    expect(faction.safetyScore).toBe(afterReview);

    state.turn = 2;
    const outcome = selectCampaignEvent(state, faction.id, () => 0.99)!;
    expect(outcome.id).toBe('whistleblower_audit_outcome');
    resolveCampaignEvent(state, outcome, 'institutionalize_review', faction.id);
    expect(faction.safetyCulture).toBeGreaterThan(80);
    expect(state.eventState?.pendingChains).toHaveLength(0);
  });
});

