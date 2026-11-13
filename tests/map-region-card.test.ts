import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import { ensureCampaignState } from '../src/core/campaign.js';
import { assetCard, regionCard } from '../src/ui/map/intel.js';
import { REGION_PROFILES } from '../src/data/regionProfiles.js';
import { CONTESTED_REGIONS } from '../src/ui/map/geography.js';

describe('region card model', () => {
  it('has Talk and Give orders buttons, the wants line, the blocs and no fixed-move orders', () => {
    const state = createInitialState();
    for (const region of CONTESTED_REGIONS) {
      const card = regionCard(state, 'us_lab_a', region.id)!;
      const profile = REGION_PROFILES.find((p) => p.assetId === region.assetIds[0])!;
      expect(card.orders).toEqual([]);
      expect(card.region).not.toBeNull();
      expect(card.region!.talk.label).toBe(`Talk to ${profile.representative}`);
      expect(card.region!.talk.contactId).toBe(profile.contactId);
      expect(card.region!.orders.label).toMatch(/^Give orders about /);
      expect(card.region!.orders.seed).toBe(profile.orderSeed);
      expect(card.region!.orders.seed.endsWith(': ')).toBe(true);
      expect(card.region!.wants).toBe(profile.wants);
      expect(card.region!.wants.split('. ').length).toBe(1);
      expect(card.region!.blocs).toEqual({ low: 'PRC bloc', high: 'US bloc' });
      // What it gives the player right now is the existing effect note.
      expect(card.note).toMatch(/Now \d+ toward/);
    }
    expect(regionCard(state, 'us_lab_a', 'gulf')!.region!.orders.seed).toBe('In the Gulf: ');
    expect(regionCard(state, 'us_lab_a', 'gulf')!.region!.orders.label).toBe('Give orders about the Gulf');
  });

  it('the contested asset inside a region gets the same two buttons and the other assets keep their suggested orders', () => {
    const state = createInitialState();
    const assets = ensureCampaignState(state).assets;
    const gulf = assetCard(state, 'us_lab_a', assets.find((a) => a.id === 'gulf_compute') as never);
    expect(gulf.region?.talk.contactId).toBe('region:gulf_compute');
    expect(gulf.orders).toEqual([]);
    const shanghai = assetCard(state, 'us_lab_a', assets.find((a) => a.id === 'shanghai_compute') as never);
    expect(shanghai.region).toBeNull();
    expect(shanghai.orders.length).toBeGreaterThan(0);
  });

  it('shows the latest thing there only when something happened', () => {
    const state = createInitialState();
    expect(regionCard(state, 'us_lab_a', 'gulf')!.region!.recent).toBeNull();
  });
});
